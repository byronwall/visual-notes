import type { Prisma } from "@prisma/client";
import { prisma } from "~/server/db";

/** Rows per query: about 2 MB of bytes for 1,536-number vectors. */
const PAGE = 100;

type DocVector = { id: string; docId: string; vector: Float64Array };
type ByteRow = { id: string; docId: string; bytes: Uint8Array | null };

/**
 * Decodes what Postgres `array_send` gives for a `double precision[]`: a
 * 20-byte header with the length at byte 12, then a 4-byte size and 8 bytes
 * for each number. An empty array has no dimensions and a 12-byte header.
 */
function decodeFloat8Array(bytes: Uint8Array | null): Float64Array {
  if (!bytes || bytes.byteLength < 20) return new Float64Array(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float64Array(view.getInt32(12));
  let at = 20;
  for (let i = 0; i < out.length; i += 1) {
    const size = view.getInt32(at);
    at += 4;
    // A NULL element has size -1 and no bytes.
    out[i] = size === 8 ? view.getFloat64(at) : Number.NaN;
    if (size > 0) at += size;
  }
  return out;
}

/**
 * The vectors of `DocEmbedding` rows, a page at a time, in the order of
 * `rowIds`. Rows that no longer exist are left out.
 *
 * Every read of stored vectors goes through here. Prisma decodes a `Float[]`
 * column one number at a time into decimal objects and JSON text, which for
 * 7,000 notes takes 12 seconds and up to 2.6 GB of memory that the process
 * keeps. Here Postgres sends each vector as bytes.
 */
export async function* readDocVectors(
  rowIds: string[],
): AsyncGenerator<DocVector[]> {
  for (let i = 0; i < rowIds.length; i += PAGE) {
    const ids = rowIds.slice(i, i + PAGE);
    const rows = await prisma.$queryRaw<ByteRow[]>`
      SELECT "id", "docId", array_send("vector") AS bytes
      FROM "DocEmbedding"
      WHERE "id" = ANY(${ids})`;
    const byId = new Map(rows.map((row) => [row.id, row]));
    yield ids.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      return [{ id, docId: row.docId, vector: decodeFloat8Array(row.bytes) }];
    });
  }
}

/** Vectors as plain arrays for UMAP, oldest embedding first. */
export async function loadUmapVectors(
  where: Prisma.DocEmbeddingWhereInput,
): Promise<{ docId: string; vector: number[] }[]> {
  const ids = await prisma.docEmbedding.findMany({
    where,
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  const out: { docId: string; vector: number[] }[] = [];
  for await (const rows of readDocVectors(ids.map((row) => row.id))) {
    for (const row of rows) {
      out.push({ docId: row.docId, vector: Array.from(row.vector) });
    }
  }
  return out;
}
