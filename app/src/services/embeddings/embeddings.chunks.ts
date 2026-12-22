import { prisma } from "~/server/db";
import { noteMarkdown } from "~/server/notes/note-store";
import {
  preprocessMarkdown,
  type PreprocessFlags,
} from "~/server/lib/embedding/preprocess";
import { makeChunks, type ChunkerConfig } from "~/server/lib/embedding/chunker";
import { sha256 } from "~/server/lib/embedding/hash";
import { meanPool } from "~/server/lib/embedding/pool";

export type SourceDoc = {
  id: string;
  content?: unknown;
  html?: string | null;
  markdown?: string | null;
  audioText?: string | null;
};

export type DocChunk = {
  docId: string;
  text: string;
  headingPath: string[];
  orderIndex: number;
  charCount: number;
  tokenCount?: number;
  contentHash: string;
};

// Blocks are canonical; their markdown view keeps headings for chunking.
// Recording transcripts (`audioText`) follow the body.
function sourceText(doc: SourceDoc): string {
  const body = noteMarkdown(doc);
  return doc.audioText ? `${body}\n\n${doc.audioText}` : body;
}

/**
 * Splits docs into chunks with the run's preprocess and chunker settings.
 * `emptyDocIds` names the docs that gave no chunks. A doc that fails to
 * chunk is logged and left out of both.
 */
export function chunkDocs(docs: SourceDoc[], params: unknown) {
  const chunks: DocChunk[] = [];
  const emptyDocIds = new Set<string>();
  for (const doc of docs) {
    const docId = String(doc.id);
    let parts;
    try {
      const sections = preprocessMarkdown(
        sourceText(doc),
        params as PreprocessFlags | undefined,
      );
      parts = makeChunks(sections, params as ChunkerConfig | undefined);
    } catch (err) {
      console.log(`[embeddings] Skipping doc during chunking ${docId}:`, err);
      continue;
    }
    if (!parts.length) emptyDocIds.add(docId);
    for (const c of parts) {
      chunks.push({
        docId,
        text: c.text,
        headingPath: (c.headingPath ?? []).filter(Boolean),
        orderIndex: c.orderIndex,
        charCount: c.charCount,
        tokenCount: c.tokenCount,
        contentHash: sha256(c.text),
      });
    }
  }
  return { chunks, emptyDocIds };
}

/**
 * Returns the DocSection id of each chunk, creating the missing rows. A
 * section is shared by every run that sees the same text in the same doc.
 */
export async function saveSections(chunks: DocChunk[]): Promise<string[]> {
  const ids: string[] = [];
  // Slices keep each query under Postgres's bind-parameter limit.
  for (let i = 0; i < chunks.length; i += SECTION_SLICE) {
    ids.push(...(await saveSlice(chunks.slice(i, i + SECTION_SLICE))));
  }
  return ids;
}

const SECTION_SLICE = 1000;

async function saveSlice(chunks: DocChunk[]): Promise<string[]> {
  const key = (docId: string, hash: string) => `${docId}:${hash}`;
  const where = {
    docId: { in: [...new Set(chunks.map((c) => c.docId))] },
    contentHash: { in: [...new Set(chunks.map((c) => c.contentHash))] },
  };
  const load = async () => {
    const rows = await prisma.docSection.findMany({
      where,
      select: { id: true, docId: true, contentHash: true },
    });
    return new Map(rows.map((r) => [key(r.docId, r.contentHash), r.id]));
  };

  let ids = await load();
  const missing = chunks.filter((c) => !ids.has(key(c.docId, c.contentHash)));
  if (missing.length) {
    await prisma.docSection.createMany({
      data: missing.map((c) => ({
        docId: c.docId,
        headingPath: c.headingPath,
        text: c.text,
        contentHash: c.contentHash,
        orderIndex: c.orderIndex,
        charCount: c.charCount,
        tokenCount: c.tokenCount ?? null,
      })),
      skipDuplicates: true,
    });
    ids = await load();
  }
  return chunks.map((c) => ids.get(key(c.docId, c.contentHash))!);
}

/**
 * Builds a run's rows from embedded chunks: one per section, and one per
 * doc whose vector is the mean of its section vectors.
 */
export function vectorRows(
  runId: string,
  chunks: DocChunk[],
  sectionIds: string[],
  vectors: number[][],
  readAt: Date,
) {
  // Stamp rows with the time the notes were read, not the time of this write.
  // Changed mode picks up a note whose `updatedAt` is later, so an edit made
  // while the model ran is embedded again.
  const createdAt = readAt;
  const sectionRows = chunks.map((c, i) => ({
    runId,
    docId: c.docId,
    sectionId: sectionIds[i],
    vector: vectors[i] || [],
    tokenCount: c.tokenCount ?? null,
    createdAt,
  }));

  const byDoc = new Map<string, number[]>();
  chunks.forEach((c, i) => {
    const list = byDoc.get(c.docId);
    if (list) list.push(i);
    else byDoc.set(c.docId, [i]);
  });
  const docRows = [...byDoc].map(([docId, indexes]) => ({
    runId,
    docId,
    vector: meanPool(indexes.map((i) => sectionRows[i].vector)),
    contentHash: sha256(indexes.map((i) => chunks[i].text).join("\n\n")),
    sectionCount: indexes.length,
    tokenCount: indexes.reduce(
      (sum, i) => sum + (chunks[i].tokenCount || 0),
      0,
    ),
    createdAt,
  }));
  return { sectionRows, docRows };
}
