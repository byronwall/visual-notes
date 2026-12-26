import { searchDocs } from "~/features/docs-index/data/docs.queries.search";
import { prisma } from "~/server/db";
import { toMarkdown } from "~/lib/note-content/markdown";
import type { NoteNode } from "~/lib/note-content/types";
import { resolveNoteReferences } from "~/server/notes/note-links";
import { readMeta } from "~/server/notes/note-meta";
import { readNoteContent } from "~/server/notes/note-store";
import {
  collectionViewIds,
  fileAttachmentNodes,
  taskRefIds,
} from "~/lib/note-content/note-markdown";
import { noteTasks } from "./note-write-tasks";
import {
  appLink,
  CHATGPT_SOURCE,
  parseSince,
  summarySelect,
  toSummary,
  type ConnectorContext,
  type CreatedBy,
  type NoteSummary,
} from "./shared";
import { recordingsByNote, type NoteRecording } from "./note-recordings";
import { buildPathTree, normalizeNotePath, type PathCount } from "./paths";
import { fuseRankings, type FusedHit } from "./rank-fusion";
import { semanticSearch, type SemanticResult } from "./semantic";
import {
  collectionTextForNotes,
  type CollectionText,
} from "~/services/collections/collection-text";

export const MAX_NOTES_PER_GET = 10;

export type SearchResult = NoteSummary & {
  snippet: string | null;
  match: FusedHit["match"];
};

export async function searchNotes(
  ctx: ConnectorContext,
  input: { query: string; path?: string; limit?: number },
): Promise<{
  notes: SearchResult[];
  semantic: SemanticResult["status"];
  truncated: boolean;
}> {
  const limit = clampLimit(input.limit, 10, 25);
  const path = normalizeNotePath(input.path);
  const [keywordHits, meaning] = await Promise.all([
    searchDocs({ q: input.query, pathPrefix: path ?? undefined, take: limit }),
    semanticSearch(input.query, limit * 3),
  ]);
  const semantic = meaning?.status ?? "off";
  const semanticHits = meaning?.hits ?? [];
  const snippetById = new Map(
    keywordHits.map((hit) => [hit.id, hit.snippet ?? null]),
  );
  const candidates = fuseRankings(
    keywordHits.map((hit) => hit.id),
    semanticHits.map((hit) => hit.id),
    limit * 3,
  );
  if (!candidates.length) return { notes: [], semantic, truncated: false };
  const rows = await prisma.doc.findMany({
    where: {
      id: { in: candidates.map((hit) => hit.id) },
      archivedAt: null,
      ...(path ? { OR: [{ path }, { path: { startsWith: `${path}.` } }] } : {}),
    },
    select: summarySelect,
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const notes = candidates.flatMap((hit) => {
    const row = rowById.get(hit.id);
    if (!row) return [];
    return [
      {
        ...toSummary(ctx, row),
        snippet: snippetById.get(hit.id) ?? null,
        match: hit.match,
      },
    ];
  });
  return {
    notes: notes.slice(0, limit),
    semantic,
    truncated: notes.length > limit,
  };
}

export async function listRecentNotes(
  ctx: ConnectorContext,
  input: {
    since?: string;
    path?: string;
    createdBy?: CreatedBy;
    limit?: number;
  },
): Promise<NoteSummary[]> {
  const since = parseSince(input.since, "since");
  const path = normalizeNotePath(input.path);
  const rows = await prisma.doc.findMany({
    where: {
      AND: [
        { archivedAt: null },
        since ? { updatedAt: { gte: since } } : {},
        path ? { OR: [{ path }, { path: { startsWith: `${path}.` } }] } : {},
        input.createdBy === "agent" ? { originalSource: CHATGPT_SOURCE } : {},
        input.createdBy === "user"
          ? {
              OR: [
                { originalSource: null },
                { originalSource: { not: CHATGPT_SOURCE } },
              ],
            }
          : {},
      ],
    },
    select: summarySelect,
    orderBy: { updatedAt: "desc" },
    take: clampLimit(input.limit, 20, 100),
  });
  return rows.map((row) => toSummary(ctx, row));
}

export async function listNotePaths(input: {
  prefix?: string;
}): Promise<PathCount[]> {
  const groups = await prisma.doc.groupBy({
    by: ["path"],
    where: { path: { not: null }, archivedAt: null },
    _count: { _all: true },
  });
  const rows = groups.flatMap((group) => {
    const path = normalizeNotePath(group.path);
    return path ? [{ path, count: group._count._all }] : [];
  });
  return buildPathTree(rows, input.prefix);
}

export type FullNote = NoteSummary & {
  markdown: string;
  createdAt: string;
  /** Free-form fields on the note (notes_set_meta changes them). */
  meta: Record<string, unknown>;
  /** Set when the note is a row in a collection: its typed properties as text. */
  collection?: CollectionText;
  /** Collection views embedded in the note as `{{collection-view:id}}` lines. */
  embeds?: EmbeddedView[];
  /** Files attached to the note (`[name](/api/doc-files/…)` lines). */
  attachments?: NoteAttachment[];
  /** Tasks in the note (`{{task:id}}` lines), with their current state. */
  tasks?: Awaited<ReturnType<typeof noteTasks>>;
  /** Audio recordings with their transcript analysis, oldest first. */
  recordings?: NoteRecording[];
};

export type NoteAttachment = {
  blockId: string;
  name: string;
  mime: string | null;
  bytes: number | null;
  /** Full web address that opens or downloads the file. */
  url: string;
};

function attachmentsField(ctx: ConnectorContext, content: NoteNode[]) {
  const attachments = fileAttachmentNodes(content).map((node) => ({
    blockId: String(node.attrs?.id ?? ""),
    name: String(node.attrs?.name ?? "file"),
    mime: (node.attrs?.mime as string | null) ?? null,
    bytes: (node.attrs?.size as number | null) ?? null,
    url: appLink(ctx, String(node.attrs?.src)),
  }));
  return attachments.length ? { attachments } : {};
}

export type EmbeddedView = {
  viewId: string;
  view: string;
  type: string;
  collectionId: string;
  collection: string;
};

async function embeddedViews(
  viewIds: string[],
): Promise<Map<string, EmbeddedView>> {
  if (!viewIds.length) return new Map();
  const views = await prisma.collectionView.findMany({
    where: { id: { in: viewIds }, collection: { deletedAt: null } },
    select: {
      id: true,
      name: true,
      type: true,
      collectionId: true,
      collection: { select: { name: true } },
    },
  });
  return new Map(
    views.map((v) => [
      v.id,
      {
        viewId: v.id,
        view: v.name,
        type: v.type,
        collectionId: v.collectionId,
        collection: v.collection.name,
      },
    ]),
  );
}

export async function getNotes(
  ctx: ConnectorContext,
  input: { ids: string[] },
): Promise<{ notes: FullNote[]; missing: string[] }> {
  const ids = Array.from(new Set(input.ids)).slice(0, MAX_NOTES_PER_GET);
  const rows = await prisma.doc.findMany({
    where: { id: { in: ids } },
    select: {
      ...summarySelect,
      createdAt: true,
      html: true,
      markdown: true,
      content: true,
      meta: true,
    },
  });
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const collectionText = await collectionTextForNotes(rows.map((r) => r.id));
  const contentById = new Map(
    rows.map((row) => [row.id, readNoteContent(row)]),
  );
  const viewIdsById = new Map(
    rows.map((row) => [
      row.id,
      collectionViewIds(contentById.get(row.id)?.content ?? []),
    ]),
  );
  const views = await embeddedViews([
    ...new Set([...viewIdsById.values()].flat()),
  ]);
  const recordings = await recordingsByNote(
    ctx,
    rows.map((r) => r.id),
  );
  const resolved = new Map(
    await Promise.all(
      rows.map(
        async (row) =>
          [row.id, await resolveNoteReferences(contentById.get(row.id)!)] as const,
      ),
    ),
  );
  const tasksById = new Map(
    await Promise.all(
      rows.map(async (row) => {
        const ids = taskRefIds(contentById.get(row.id)?.content ?? []);
        return [row.id, ids.length ? await noteTasks(ctx, ids) : []] as const;
      }),
    ),
  );
  const notes: FullNote[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const row = rowById.get(id);
    if (!row) {
      missing.push(id);
      continue;
    }
    notes.push({
      ...toSummary(ctx, row),
      markdown: toMarkdown(resolved.get(id)!, { withIds: true }),
      createdAt: row.createdAt.toISOString(),
      meta: readMeta(row.meta),
      ...(collectionText[id] ? { collection: collectionText[id] } : {}),
      ...embedsField(viewIdsById.get(id) ?? [], views),
      ...attachmentsField(ctx, contentById.get(id)!.content ?? []),
      ...(tasksById.get(id)?.length ? { tasks: tasksById.get(id) } : {}),
      ...(recordings.has(id) ? { recordings: recordings.get(id) } : {}),
    });
  }
  return { notes, missing };
}

function embedsField(viewIds: string[], views: Map<string, EmbeddedView>) {
  const embeds = viewIds.flatMap((id) => {
    const view = views.get(id);
    return view ? [view] : [];
  });
  return embeds.length ? { embeds } : {};
}

function clampLimit(
  value: number | undefined,
  fallback: number,
  max: number,
): number {
  if (!value || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}
