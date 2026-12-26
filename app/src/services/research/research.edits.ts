import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "~/server/db";
import { publishAppChange } from "~/server/note-events";
import {
  lintWrite,
  ResearchIngestError,
  type IngestResult,
} from "./research.ingest";
import { parseKinds } from "./research.kinds";
import { normalizeFields } from "./research.plan";
import type { ResearchKind } from "./research.types";

// Card edits and removals as undoable batches, for agents and the canvas
// alike. A batch's `result` keeps the before/after values, so undo can put
// them back and redo can apply them again.

type Tx = Prisma.TransactionClient;

const EDITABLE_CARD_FIELDS = [
  "title",
  "gist",
  "body",
  "url",
  "snippet",
  "imageUrl",
] as const;
export type CardFields = {
  title?: string;
  gist?: string;
  body?: string;
  url?: string | null;
  snippet?: string | null;
  imageUrl?: string | null;
  kind?: string | null;
  fields?: Record<string, string> | null;
  streamId?: string | null;
  parentId?: string | null;
  sortOrder?: number;
};

/** What callers may send: a stream by key and fields as loose values. */
export type CardEditInput = Omit<
  CardFields,
  "streamId" | "fields" | "sortOrder"
> & {
  id: string;
  stream?: string | null;
  fields?: Record<string, string | number | boolean | null> | null;
};

export type CardEdit = { id: string; before: CardFields; after: CardFields };

type StreamFields = {
  title?: string;
  goal?: string;
  answer?: string;
  sortOrder?: number;
};
export type StreamEdit = {
  id: string;
  before: StreamFields;
  after: StreamFields;
};
type TopicFields = { answer?: string; kinds?: unknown };
export type TopicEdit = { before: TopicFields; after: TopicFields };

/** What an edit, removal, or topic-setup batch stores in `ResearchBatch.result`. */
export type EditEffects = {
  cardEdits?: CardEdit[];
  removedIds?: string[];
  streamEdits?: StreamEdit[];
  removedStreamIds?: string[];
  /** Streams a setup brought back from removal. */
  restoredStreamIds?: string[];
  topicEdit?: TopicEdit;
  /** Set with topicEdit, so undo can find the topic without a card. */
  topicId?: string;
};

type BatchInput = { batchKey: string; agent: string };

const emptyCounts = { refs: {}, cardCount: 0, linkCount: 0, summaryCount: 0 };

// JSON columns compare by value; key order is stable because we write it.
const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const sameFields = (
  current: Record<string, unknown>,
  fields: Record<string, unknown>,
) =>
  Object.entries(fields).every(([key, value]) =>
    sameValue(current[key], value),
  );

/** Prisma wants DbNull, not null, to clear a JSON column. */
const cardData = (
  fields: CardFields,
): Prisma.ResearchCardUncheckedUpdateInput => {
  const { fields: values, ...rest } = fields;
  return "fields" in fields
    ? { ...rest, fields: values ?? Prisma.DbNull }
    : rest;
};

const cleanFields = (
  input: Record<string, string | null | undefined>,
): CardFields => {
  const out: CardFields = {};
  for (const field of EDITABLE_CARD_FIELDS) {
    if (!(field in input) || input[field] === undefined) continue;
    const value = input[field];
    if (field === "title") {
      const title = String(value ?? "").trim();
      if (title) out.title = title.slice(0, 300);
    } else if (field === "body") {
      out.body = String(value ?? "").slice(0, 20_000);
    } else if (field === "gist") {
      out.gist = String(value ?? "")
        .trim()
        .slice(0, 600);
    } else {
      out[field] =
        value === null || String(value).trim() === ""
          ? null
          : String(value).trim();
    }
  }
  return out;
};

async function existingBatch(
  topicId: string,
  batchKey: string,
): Promise<IngestResult | null> {
  const batch = await prisma.researchBatch.findUnique({
    where: { topicId_batchKey: { topicId, batchKey } },
  });
  return batch
    ? { batchId: batch.id, batchKey, replayed: true, ...emptyCounts }
    : null;
}

async function createBatch(
  tx: Tx,
  topicId: string,
  input: BatchInput,
  summary: string,
  effects: EditEffects,
): Promise<IngestResult> {
  const batchId = randomUUID();
  await tx.researchBatch.create({
    data: {
      id: batchId,
      topicId,
      batchKey: input.batchKey,
      agent: input.agent,
      summary,
      result: {
        ...emptyCounts,
        ...effects,
      } as unknown as Prisma.InputJsonValue,
    },
  });
  await tx.researchTopic.update({
    where: { id: topicId },
    data: { updatedAt: new Date() },
  });
  return { batchId, batchKey: input.batchKey, replayed: false, ...emptyCounts };
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

type EditContext = {
  /** Every visible card in the topic, as stored. */
  cards: { id: string; parentId: string | null; sortOrder: number }[];
  /** Card id → parent id, including moves accepted earlier in this batch. */
  parentOf: Map<string, string | null>;
  streamByKey: Map<string, string>;
  kinds: Map<string, ResearchKind>;
  /** Parent id ("" for root) → cards this batch already moved there. */
  movedTo: Map<string, number>;
};

/** Why a card cannot move under `parentId`, or null when it can. */
const moveIssue = (
  id: string,
  parentId: string | null,
  parentOf: Map<string, string | null>,
): string | null => {
  if (parentId === id)
    return `edit for "${id}": a card cannot come from itself`;
  if (parentId && !parentOf.has(parentId))
    return `edit for "${id}": no card "${parentId}" to move under`;
  // Moving under one of its own descendants would make a loop.
  let cursor = parentId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor) && cursor !== id) {
    seen.add(cursor);
    cursor = parentOf.get(cursor) ?? null;
  }
  return cursor === id
    ? `edit for "${id}": "${parentId}" is below it; move that card first`
    : null;
};

/**
 * A moved card goes after its new siblings, so nothing already there
 * reorders. Several cards moved under one parent in one batch keep their order.
 */
const movedOrder = (id: string, parentId: string | null, ctx: EditContext) => {
  const lastOrder = ctx.cards.reduce(
    (max, other) =>
      other.parentId === parentId && other.id !== id
        ? Math.max(max, other.sortOrder)
        : max,
    -1,
  );
  const queued = ctx.movedTo.get(parentId ?? "") ?? 0;
  ctx.movedTo.set(parentId ?? "", queued + 1);
  return lastOrder + 1 + queued;
};

/**
 * One edit's new values. Problems go to `issues`; a move updates `ctx` only
 * when the whole edit is valid.
 */
const planCardEdit = (
  { id, stream, fields, kind, parentId, ...text }: CardEditInput,
  type: string,
  ctx: EditContext,
  issues: string[],
): CardFields => {
  const issueCount = issues.length;
  const after = cleanFields(text);
  if (kind !== undefined) {
    const declared = kind ? ctx.kinds.get(kind) : null;
    if (kind && !declared)
      issues.push(
        `edit for "${id}": unknown kind "${kind}" (declared: ${[...ctx.kinds.keys()].join(", ") || "none"})`,
      );
    else if (declared && declared.role !== type)
      issues.push(
        `edit for "${id}": kind "${kind}" is a ${declared.role}, not a ${type}`,
      );
    else after.kind = kind || null;
  }
  if (stream !== undefined) {
    const streamId = stream ? ctx.streamByKey.get(stream) : null;
    if (stream && !streamId)
      issues.push(
        `edit for "${id}": unknown stream "${stream}" (declared: ${[...ctx.streamByKey.keys()].join(", ") || "none"})`,
      );
    else after.streamId = streamId ?? null;
  }
  if (fields !== undefined) after.fields = normalizeFields(fields ?? undefined);
  if (parentId === undefined) return after;
  const issue = moveIssue(id, parentId, ctx.parentOf);
  if (issue) issues.push(issue);
  if (issues.length > issueCount) return after;
  after.parentId = parentId;
  // Later moves in this batch check for loops against this one.
  ctx.parentOf.set(id, parentId);
  after.sortOrder = movedOrder(id, parentId, ctx);
  return after;
};

/** Change card text, kind, fields, stream, or parent as one undoable batch. */
export const editCards = async (
  topicId: string,
  input: BatchInput & { edits: CardEditInput[] },
): Promise<IngestResult> => {
  const replayed = await existingBatch(topicId, input.batchKey);
  if (replayed) return replayed;
  const result = await prisma.$transaction(async (tx) => {
    const [cards, allCards, streams, topic] = await Promise.all([
      tx.researchCard.findMany({
        where: {
          topicId,
          hiddenAt: null,
          id: { in: input.edits.map((edit) => edit.id) },
        },
      }),
      tx.researchCard.findMany({
        where: { topicId, hiddenAt: null },
        select: { id: true, parentId: true, sortOrder: true },
      }),
      tx.researchStream.findMany({
        where: { topicId, hiddenAt: null },
        select: { id: true, key: true },
      }),
      tx.researchTopic.findUniqueOrThrow({
        where: { id: topicId },
        select: { kinds: true },
      }),
    ]);
    const byId = new Map(cards.map((card) => [card.id, card]));
    const ctx: EditContext = {
      cards: allCards,
      parentOf: new Map(allCards.map((card) => [card.id, card.parentId])),
      streamByKey: new Map(streams.map((stream) => [stream.key, stream.id])),
      kinds: new Map(parseKinds(topic.kinds).map((kind) => [kind.key, kind])),
      movedTo: new Map(),
    };
    const issues: string[] = [];
    // One before/after pair per card; a later edit to the same card merges in.
    const staged = new Map<string, CardEdit>();
    for (const edit of input.edits) {
      const { id } = edit;
      const card = byId.get(id);
      if (!card) {
        issues.push(`no card "${id}" in this topic`);
        continue;
      }
      const issueCount = issues.length;
      const after = planCardEdit(edit, card.type, ctx, issues);
      if (issues.length > issueCount) continue;
      if (!Object.keys(after).length) {
        issues.push(`edit for "${id}" changes nothing (title cannot be empty)`);
        continue;
      }
      const current = card as unknown as Record<string, unknown>;
      const prior = staged.get(id)?.after;
      if (sameFields({ ...current, ...prior }, after)) continue;
      const merged = { ...prior, ...after };
      const before = Object.fromEntries(
        Object.keys(merged).map((key) => [key, current[key] ?? null]),
      ) as CardFields;
      staged.set(id, { id, before, after: merged });
    }
    if (issues.length) throw new ResearchIngestError(issues);
    // Edits that put a card back as it was write nothing.
    const edits = [...staged.values()].filter(
      ({ before, after }) => !sameFields(before, after),
    );
    if (!edits.length)
      throw new ResearchIngestError(["every edit matches the card already"]);
    for (const edit of edits) {
      await tx.researchCard.update({
        where: { id: edit.id },
        data: cardData(edit.after),
      });
    }
    const only = edits.length === 1 ? byId.get(edits[0].id) : null;
    const summary = only
      ? `Edited “${edits[0].after.title ?? only.title}”`
      : `Edited ${plural(edits.length, "card")}`;
    return createBatch(tx, topicId, input, summary, { cardEdits: edits });
  });
  publishAppChange("research", [topicId]);
  return {
    ...result,
    warnings: await lintWrite(
      topicId,
      input.edits.map((edit) => edit.id),
    ),
  };
};

/**
 * Hide cards as one undoable batch. A card with visible children can only go
 * with them, so nothing is left hanging from a removed card.
 */
export const removeCards = async (
  topicId: string,
  input: BatchInput & { ids: string[] },
): Promise<IngestResult> => {
  const replayed = await existingBatch(topicId, input.batchKey);
  if (replayed) return replayed;
  const ids = [...new Set(input.ids)];
  const result = await prisma.$transaction(async (tx) => {
    const cards = await tx.researchCard.findMany({
      where: { topicId, hiddenAt: null, id: { in: ids } },
      select: { id: true, title: true },
    });
    const found = new Set(cards.map((card) => card.id));
    const issues = ids
      .filter((id) => !found.has(id))
      .map((id) => `no card "${id}" in this topic`);
    const children = await tx.researchCard.findMany({
      where: { parentId: { in: ids }, hiddenAt: null, id: { notIn: ids } },
      select: { id: true, parentId: true },
    });
    for (const child of children) {
      issues.push(
        `card "${child.parentId}" still has child "${child.id}"; remove it too or move on`,
      );
    }
    if (issues.length) throw new ResearchIngestError(issues);
    await tx.researchCard.updateMany({
      where: { id: { in: ids } },
      data: { hiddenAt: new Date() },
    });
    const summary =
      cards.length === 1
        ? `Removed “${cards[0].title}”`
        : `Removed ${plural(cards.length, "card")}`;
    return createBatch(tx, topicId, input, summary, { removedIds: ids });
  });
  publishAppChange("research", [topicId]);
  return result;
};

/**
 * A replay applies only to the state the other direction left: undo needs every
 * edited row to match `after`, redo needs `before`. Returns a reason otherwise.
 * Check before writing: a refusal does not roll the transaction back.
 */
export async function changedSince(
  tx: Tx,
  effects: EditEffects,
  side: "before" | "after",
): Promise<string | null> {
  const matches = (
    rows: { id: string }[],
    edits: (CardEdit | StreamEdit)[],
  ) => {
    const byId = new Map(
      rows.map((row) => [row.id, row as unknown as Record<string, unknown>]),
    );
    return edits.every(
      (edit) => byId.has(edit.id) && sameFields(byId.get(edit.id)!, edit[side]),
    );
  };
  const edits = effects.cardEdits ?? [];
  if (edits.length) {
    const cards = await tx.researchCard.findMany({
      where: { id: { in: edits.map((e) => e.id) } },
    });
    if (!matches(cards, edits))
      return "A card in this batch was edited again later; undo that edit first.";
  }
  const streamEdits = effects.streamEdits ?? [];
  if (streamEdits.length) {
    const streams = await tx.researchStream.findMany({
      where: { id: { in: streamEdits.map((e) => e.id) } },
    });
    if (!matches(streams, streamEdits))
      return "A stream in this batch was changed again later; undo that change first.";
  }
  if (effects.topicEdit && effects.topicId) {
    const topic = (await tx.researchTopic.findUnique({
      where: { id: effects.topicId },
    })) as unknown as Record<string, unknown> | null;
    if (!topic || !sameFields(topic, effects.topicEdit[side]))
      return "The topic answer or kinds changed again later; undo that change first.";
  }
  return null;
}

/**
 * Reverts a batch's edits and removals inside undo. Returns a reason when a
 * card changed after this batch, so the older undo would clobber it.
 */
export async function revertEffects(
  tx: Tx,
  effects: EditEffects,
): Promise<string | null> {
  if (await replayMakesLoop(tx, effects, "before"))
    return "A later move would make a loop with this one; undo that move first.";
  const refused = await changedSince(tx, effects, "after");
  if (refused) return refused;
  for (const edit of effects.cardEdits ?? []) {
    await tx.researchCard.update({
      where: { id: edit.id },
      data: cardData(edit.before),
    });
  }
  for (const edit of effects.streamEdits ?? []) {
    await tx.researchStream.update({
      where: { id: edit.id },
      data: edit.before,
    });
  }
  if (effects.topicEdit && effects.topicId) {
    await tx.researchTopic.update({
      where: { id: effects.topicId },
      data: topicData(effects.topicEdit.before),
    });
  }
  if (effects.removedStreamIds?.length) {
    await tx.researchStream.updateMany({
      where: { id: { in: effects.removedStreamIds } },
      data: { hiddenAt: null },
    });
  }
  if (effects.restoredStreamIds?.length) {
    await tx.researchStream.updateMany({
      where: { id: { in: effects.restoredStreamIds } },
      data: { hiddenAt: new Date() },
    });
  }
  if (effects.removedIds?.length) {
    // Bring back only cards whose own batch still stands.
    await tx.researchCard.updateMany({
      where: {
        id: { in: effects.removedIds },
        OR: [{ batchId: null }, { batch: { undoneAt: null } }],
      },
      data: { hiddenAt: null },
    });
  }
  return null;
}

/**
 * Whether putting back the batch's `before` or `after` parents would put a card
 * under itself, because other cards moved since.
 */
export async function replayMakesLoop(
  tx: Tx,
  effects: EditEffects,
  side: "before" | "after",
): Promise<boolean> {
  const moves = (effects.cardEdits ?? []).filter(
    (edit) => edit[side].parentId !== undefined,
  );
  if (!moves.length) return false;
  const moved = await tx.researchCard.findMany({
    where: { id: { in: moves.map((edit) => edit.id) } },
    select: { topicId: true },
  });
  const cards = await tx.researchCard.findMany({
    where: { topicId: { in: moved.map((card) => card.topicId) } },
    select: { id: true, parentId: true },
  });
  const parentOf = new Map(cards.map((card) => [card.id, card.parentId]));
  for (const edit of moves) parentOf.set(edit.id, edit[side].parentId ?? null);
  return moves.some(({ id }) => {
    const seen = new Set<string>();
    let cursor = parentOf.get(id);
    while (cursor && !seen.has(cursor)) {
      if (cursor === id) return true;
      seen.add(cursor);
      cursor = parentOf.get(cursor);
    }
    return false;
  });
}

/** Applies a batch's edits and removals again inside redo, after `changedSince`. */
export async function reapplyEffects(
  tx: Tx,
  effects: EditEffects,
): Promise<void> {
  for (const edit of effects.cardEdits ?? []) {
    await tx.researchCard.update({
      where: { id: edit.id },
      data: cardData(edit.after),
    });
  }
  for (const edit of effects.streamEdits ?? []) {
    await tx.researchStream.update({
      where: { id: edit.id },
      data: edit.after,
    });
  }
  if (effects.topicEdit) {
    const topicId = effects.topicId;
    if (topicId)
      await tx.researchTopic.update({
        where: { id: topicId },
        data: topicData(effects.topicEdit.after),
      });
  }
  if (effects.removedStreamIds?.length) {
    await tx.researchStream.updateMany({
      where: { id: { in: effects.removedStreamIds } },
      data: { hiddenAt: new Date() },
    });
  }
  if (effects.restoredStreamIds?.length) {
    await tx.researchStream.updateMany({
      where: { id: { in: effects.restoredStreamIds } },
      data: { hiddenAt: null },
    });
  }
  if (effects.removedIds?.length) {
    await tx.researchCard.updateMany({
      where: { id: { in: effects.removedIds } },
      data: { hiddenAt: new Date() },
    });
  }
}

const topicData = (
  fields: TopicFields,
): Prisma.ResearchTopicUncheckedUpdateInput => ({
  ...(fields.answer === undefined ? {} : { answer: fields.answer }),
  ...("kinds" in fields
    ? { kinds: (fields.kinds ?? []) as Prisma.InputJsonValue }
    : {}),
});

/** Rename and/or archive a topic. */
export const updateTopic = async (
  topicId: string,
  input: { title?: string; archived?: boolean },
): Promise<{
  id: string;
  slug: string;
  title: string;
  archivedAt: string | null;
}> => {
  const title = input.title?.trim();
  if (input.title !== undefined && !title)
    throw new ResearchIngestError(["title cannot be empty"]);
  if (title === undefined && input.archived === undefined) {
    throw new ResearchIngestError(["pass title and/or archived"]);
  }
  const topic = await prisma.researchTopic.update({
    where: { id: topicId },
    data: {
      ...(title ? { title: title.slice(0, 200) } : {}),
      ...(input.archived === undefined
        ? {}
        : { archivedAt: input.archived ? new Date() : null }),
    },
    select: { id: true, slug: true, title: true, archivedAt: true },
  });
  publishAppChange("research", [topicId]);
  return { ...topic, archivedAt: topic.archivedAt?.toISOString() ?? null };
};
