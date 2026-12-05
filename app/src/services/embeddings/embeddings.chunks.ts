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
 * Finds or creates the DocSection row of each chunk. A section is shared by
 * every run that sees the same text in the same doc. A chunk whose row
 * cannot be saved is logged and dropped.
 */
export async function saveSections(chunks: DocChunk[]) {
  const saved: DocChunk[] = [];
  const sectionIds: string[] = [];
  for (const c of chunks) {
    try {
      const existing = await prisma.docSection
        .findUnique({
          where: {
            docId_contentHash: { docId: c.docId, contentHash: c.contentHash },
          },
          select: { id: true },
        })
        .catch(() => null);
      const section =
        existing ??
        (await prisma.docSection.create({
          data: {
            docId: c.docId,
            headingPath: c.headingPath,
            text: c.text,
            contentHash: c.contentHash,
            orderIndex: c.orderIndex,
            charCount: c.charCount,
            tokenCount: c.tokenCount ?? null,
          },
          select: { id: true },
        }));
      saved.push(c);
      sectionIds.push(section.id);
    } catch (err) {
      console.log(
        `[embeddings] Skipping section ${c.docId} ${c.contentHash}:`,
        err,
      );
    }
  }
  return { saved, sectionIds };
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
) {
  const createdAt = new Date();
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
