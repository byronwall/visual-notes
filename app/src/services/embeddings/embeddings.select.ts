import { Prisma } from "@prisma/client";
import { prisma } from "~/server/db";
import type { SourceDoc } from "./embeddings.chunks";

type Mode = "missing" | "changed";

// Missing mode skips notes with no text: they give no chunks, never get a
// vector, and would hold a batch slot forever. `html` is never empty (an
// empty note is `<p></p>`), so it cannot tell. Changed mode keeps them, so
// a note whose text was cleared loses its old vectors.
const hasText = Prisma.sql`(
  COALESCE(TRIM(d."markdown"), '') <> ''
  OR COALESCE(TRIM(d."audioText"), '') <> ''
)`;

/** The next batch of docs to embed: oldest unembedded, or oldest edited. */
export async function selectDocs(
  runId: string,
  mode: Mode,
  limit: number,
): Promise<SourceDoc[]> {
  try {
    if (mode === "missing") {
      return await prisma.$queryRaw<SourceDoc[]>`
        SELECT d."id"::text AS id, d."markdown"::text AS markdown, d."html"::text AS html, d."content" AS content, d."audioText" AS "audioText"
        FROM "Doc" d
        LEFT JOIN "DocEmbedding" de
          ON de."docId" = d."id"
         AND de."runId" = ${runId}
        WHERE de."id" IS NULL
          AND ${hasText}
        ORDER BY d."createdAt" ASC
        LIMIT ${limit};
      `;
    }
    return await prisma.$queryRaw<SourceDoc[]>`
      SELECT d."id"::text AS id, d."markdown"::text AS markdown, d."html"::text AS html, d."content" AS content, d."audioText" AS "audioText"
      FROM "DocEmbedding" de
      JOIN "Doc" d ON d."id" = de."docId"
      WHERE de."runId" = ${runId}
        AND d."updatedAt" > de."createdAt"
      ORDER BY d."updatedAt" ASC
      LIMIT ${limit};
    `;
  } catch (err) {
    console.log(`[embeddings] failed to select ${mode} docs`, err);
    return [];
  }
}

/** How many docs the mode still has to embed after this batch. */
export async function countRemaining(
  runId: string,
  mode: Mode,
): Promise<number> {
  try {
    const rows =
      mode === "missing"
        ? await prisma.$queryRaw<{ c: number }[]>`
            SELECT COUNT(*)::int AS c
            FROM "Doc" d
            LEFT JOIN "DocEmbedding" de
              ON de."docId" = d."id"
             AND de."runId" = ${runId}
            WHERE de."id" IS NULL
              AND ${hasText};
          `
        : await prisma.$queryRaw<{ c: number }[]>`
            SELECT COUNT(*)::int AS c
            FROM "DocEmbedding" de
            JOIN "Doc" d ON d."id" = de."docId"
            WHERE de."runId" = ${runId}
              AND d."updatedAt" > de."createdAt";
          `;
    return Number(rows?.[0]?.c || 0);
  } catch {
    return 0;
  }
}
