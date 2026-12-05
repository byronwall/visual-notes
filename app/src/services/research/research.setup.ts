import { randomUUID } from "node:crypto";
import type { Prisma, ResearchStream, ResearchTopic } from "@prisma/client";
import { z } from "zod";
import { prisma } from "~/server/db";
import { publishAppChange } from "~/server/note-events";
import type { EditEffects, StreamEdit } from "./research.edits";
import {
  lintWrite,
  ResearchIngestError,
  type IngestResult,
} from "./research.ingest";
import { kindsSchema, parseKinds } from "./research.kinds";
import { formatPayloadError } from "./research.payload";
import { MAX_STREAMS } from "./research.types";

// A topic's frame: its streams, declared kinds, and current answer. Changing
// the frame is a batch like any card write, so it shows in history and undo.

const streamKey = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "use lowercase letters, digits, - or _");

export const streamInputSchema = z.object({
  key: streamKey,
  title: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().max(600).optional(),
  answer: z.string().max(20_000).optional(),
  /** Column position; new streams go after existing ones by default. */
  order: z.number().int().min(0).max(1000).optional(),
});

export const topicSetupSchema = z.object({
  batchKey: z.string().trim().min(1).max(200),
  agent: z.string().trim().min(1).max(100),
  /** Upserted by key; streams you leave out stay as they are. */
  streams: z.array(streamInputSchema).max(MAX_STREAMS).optional(),
  removeStreams: z.array(streamKey).max(MAX_STREAMS).optional(),
  /** Replaces the whole kind list. */
  kinds: kindsSchema.optional(),
  answer: z.string().max(20_000).optional(),
});

export type TopicSetupInput = z.input<typeof topicSetupSchema>;

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

type SetupInput = z.output<typeof topicSetupSchema>;
type StreamEntry = z.output<typeof streamInputSchema>;
type TopicAfter = { answer?: string; kinds?: unknown };

const isOpen = (stream: ResearchStream | undefined) =>
  !stream || !!stream.hiddenAt;

/** Problems with the stream changes, checked against the stored streams. */
const streamIssues = (
  input: SetupInput,
  byKey: Map<string, ResearchStream>,
  visible: ResearchStream[],
  added: StreamEntry[],
): string[] => {
  const issues: string[] = [];
  const removing = new Set(input.removeStreams ?? []);
  const seenKeys = new Set<string>();
  for (const entry of input.streams ?? []) {
    if (seenKeys.has(entry.key))
      issues.push(`streams: "${entry.key}" is listed twice`);
    if (removing.has(entry.key))
      issues.push(
        `"${entry.key}" is in both streams and removeStreams; pick one`,
      );
    seenKeys.add(entry.key);
  }
  for (const key of removing)
    if (isOpen(byKey.get(key)))
      issues.push(`removeStreams: no stream "${key}"`);
  const remaining = visible.filter(
    (stream) => !removing.has(stream.key),
  ).length;
  if (remaining + added.length > MAX_STREAMS) {
    issues.push(
      `a topic holds at most ${MAX_STREAMS} streams (would have ${remaining + added.length})`,
    );
  }
  // A removed stream coming back keeps its old title; only brand-new keys need one.
  for (const entry of added)
    if (!entry.title && !byKey.has(entry.key))
      issues.push(`streams: new stream "${entry.key}" needs a title`);
  return issues;
};

/** Kinds the new list drops while visible cards still use them. */
const kindIssues = async (
  tx: Prisma.TransactionClient,
  topicId: string,
  current: Prisma.JsonValue,
  kinds: SetupInput["kinds"],
): Promise<string[]> => {
  if (!kinds) return [];
  const keep = new Set(kinds.map((kind) => kind.key));
  const dropped = parseKinds(current).filter((kind) => !keep.has(kind.key));
  if (!dropped.length) return [];
  const inUse = await tx.researchCard.findMany({
    where: {
      topicId,
      hiddenAt: null,
      kind: { in: dropped.map((kind) => kind.key) },
    },
    select: { id: true, kind: true },
    take: 5,
  });
  return inUse.map(
    (card) =>
      `kinds: "${card.kind}" is still used by card "${card.id}"; change that card first`,
  );
};

/** The fields an entry changes on an existing stream, or null for none. */
const streamEdit = (
  stream: ResearchStream,
  entry: StreamEntry,
): StreamEdit | null => {
  const after = {
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.goal === undefined ? {} : { goal: entry.goal }),
    ...(entry.answer === undefined ? {} : { answer: entry.answer }),
    ...(entry.order === undefined ? {} : { sortOrder: entry.order }),
  };
  const current = stream as unknown as Record<string, unknown>;
  const changed = Object.entries(after).filter(
    ([key, value]) => current[key] !== value,
  );
  if (!changed.length) return null;
  return {
    id: stream.id,
    before: Object.fromEntries(changed.map(([key]) => [key, current[key]])),
    after: Object.fromEntries(changed),
  };
};

/**
 * Creates new streams, edits existing ones, and un-hides removed ones that
 * come back. Records the edits and restores in `effects`.
 */
const writeStreams = async (
  tx: Prisma.TransactionClient,
  topicId: string,
  batchId: string,
  entries: StreamEntry[],
  byKey: Map<string, ResearchStream>,
  visible: ResearchStream[],
  effects: EditEffects,
): Promise<StreamEdit[]> => {
  let nextOrder = visible.reduce(
    (max, stream) => Math.max(max, stream.sortOrder + 1),
    0,
  );
  const streamEdits: StreamEdit[] = [];
  for (const entry of entries) {
    const stream = byKey.get(entry.key);
    if (!stream) {
      await tx.researchStream.create({
        data: {
          topicId,
          batchId,
          key: entry.key,
          title: entry.title!,
          goal: entry.goal ?? "",
          answer: entry.answer ?? "",
          sortOrder: entry.order ?? nextOrder++,
        },
      });
      continue;
    }
    // A stream removed earlier comes back as an edit plus an un-hide.
    const edit = streamEdit(stream, entry);
    if (edit) {
      streamEdits.push(edit);
      await tx.researchStream.update({
        where: { id: stream.id },
        data: edit.after,
      });
    }
    if (stream.hiddenAt) {
      await tx.researchStream.update({
        where: { id: stream.id },
        data: { hiddenAt: null },
      });
      effects.restoredStreamIds = [
        ...(effects.restoredStreamIds ?? []),
        stream.id,
      ];
    }
  }
  return streamEdits;
};

/** The topic answer and kinds the setup changes. */
const topicChanges = (input: SetupInput, topic: ResearchTopic): TopicAfter => {
  const after: TopicAfter = {};
  if (input.answer !== undefined && input.answer !== topic.answer)
    after.answer = input.answer;
  if (
    input.kinds &&
    JSON.stringify(input.kinds) !== JSON.stringify(topic.kinds)
  )
    after.kinds = input.kinds;
  return after;
};

/** "Added 2 streams, updated the topic answer", or "No changes". */
const setupSummary = (
  added: number,
  streamEdits: StreamEdit[],
  removed: number | null,
  topicAfter: TopicAfter,
) => {
  const parts: string[] = [];
  if (added) parts.push(`added ${plural(added, "stream")}`);
  if (streamEdits.length) {
    const answered = streamEdits.filter(
      (edit) => "answer" in edit.after,
    ).length;
    parts.push(
      answered
        ? `updated ${plural(answered, "stream answer")}`
        : `edited ${plural(streamEdits.length, "stream")}`,
    );
  }
  if (removed !== null) parts.push(`removed ${plural(removed, "stream")}`);
  if (topicAfter.answer !== undefined) parts.push("updated the topic answer");
  if (topicAfter.kinds)
    parts.push(`set ${plural((topicAfter.kinds as unknown[]).length, "kind")}`);
  return parts.length
    ? `${parts[0][0].toUpperCase()}${parts.join(", ").slice(1)}`
    : "No changes";
};

export const setupTopic = async (
  topicId: string,
  raw: TopicSetupInput,
): Promise<IngestResult> => {
  const parsed = topicSetupSchema.safeParse(raw);
  if (!parsed.success)
    throw new ResearchIngestError(formatPayloadError(parsed.error));
  const input = parsed.data;
  if (
    !input.streams?.length &&
    !input.removeStreams?.length &&
    !input.kinds &&
    input.answer === undefined
  ) {
    throw new ResearchIngestError([
      "pass streams, removeStreams, kinds, or answer",
    ]);
  }
  const existing = await prisma.researchBatch.findUnique({
    where: { topicId_batchKey: { topicId, batchKey: input.batchKey } },
  });
  const counts = { refs: {}, cardCount: 0, linkCount: 0, summaryCount: 0 };
  if (existing)
    return {
      batchId: existing.id,
      batchKey: input.batchKey,
      replayed: true,
      ...counts,
    };

  const result = await prisma.$transaction(async (tx) => {
    const topic = await tx.researchTopic.findUnique({ where: { id: topicId } });
    if (!topic) throw new ResearchIngestError([`topic "${topicId}" not found`]);
    const streams = await tx.researchStream.findMany({ where: { topicId } });
    const visible = streams.filter((stream) => !stream.hiddenAt);
    const byKey = new Map(streams.map((stream) => [stream.key, stream]));
    const added = (input.streams ?? []).filter((entry) =>
      isOpen(byKey.get(entry.key)),
    );
    const issues = [
      ...streamIssues(input, byKey, visible, added),
      ...(await kindIssues(tx, topicId, topic.kinds, input.kinds)),
    ];
    if (issues.length) throw new ResearchIngestError(issues);

    const batchId = randomUUID();
    const effects: EditEffects = { topicId };
    await tx.researchBatch.create({
      data: {
        id: batchId,
        topicId,
        batchKey: input.batchKey,
        agent: input.agent,
        summary: "",
      },
    });

    const streamEdits = await writeStreams(
      tx,
      topicId,
      batchId,
      input.streams ?? [],
      byKey,
      visible,
      effects,
    );
    if (streamEdits.length) effects.streamEdits = streamEdits;
    let removed: number | null = null;
    if (input.removeStreams?.length) {
      const removing = new Set(input.removeStreams);
      const ids = visible
        .filter((stream) => removing.has(stream.key))
        .map((stream) => stream.id);
      await tx.researchStream.updateMany({
        where: { id: { in: ids } },
        data: { hiddenAt: new Date() },
      });
      effects.removedStreamIds = ids;
      removed = ids.length;
    }

    const topicAfter = topicChanges(input, topic);
    if (Object.keys(topicAfter).length) {
      effects.topicEdit = {
        before: Object.fromEntries(
          Object.keys(topicAfter).map((key) => [
            key,
            topic[key as "answer" | "kinds"],
          ]),
        ),
        after: topicAfter,
      };
    }
    await tx.researchTopic.update({
      where: { id: topicId },
      data: {
        updatedAt: new Date(),
        ...(topicAfter.answer === undefined
          ? {}
          : { answer: topicAfter.answer }),
        ...(topicAfter.kinds
          ? { kinds: topicAfter.kinds as Prisma.InputJsonValue }
          : {}),
      },
    });
    await tx.researchBatch.update({
      where: { id: batchId },
      data: {
        summary: setupSummary(added.length, streamEdits, removed, topicAfter),
        result: { ...counts, ...effects } as unknown as Prisma.InputJsonValue,
      },
    });
    return { batchId, batchKey: input.batchKey, replayed: false, ...counts };
  });
  publishAppChange("research", [topicId]);
  // A new frame re-judges every card (e.g. which ones are now in no stream).
  return { ...result, warnings: await lintWrite(topicId, null) };
};
