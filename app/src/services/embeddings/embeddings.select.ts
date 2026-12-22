import { prisma } from "~/server/db";
import { chunkDocs, type SourceDoc } from "./embeddings.chunks";

type Mode = "missing" | "changed";
type Run = { id: string; params?: unknown };

// Candidates are read in pages of this size while looking for a full batch.
const PAGE = 200;

/**
 * The run's unembedded docs that give at least one chunk under its settings,
 * oldest first, one page at a time. A doc with no chunks never gets a vector,
 * so it must not hold a batch slot or count as remaining. The chunker itself
 * decides.
 */
async function* missingPages(run: Run): AsyncGenerator<SourceDoc[]> {
  for (let offset = 0; ; offset += PAGE) {
    const page = await prisma.$queryRaw<SourceDoc[]>`
      SELECT d."id"::text AS id, d."markdown"::text AS markdown, d."html"::text AS html, d."content" AS content, d."audioText" AS "audioText", d."updatedAt" AS "updatedAt"
      FROM "Doc" d
      LEFT JOIN "DocEmbedding" de
        ON de."docId" = d."id"
       AND de."runId" = ${run.id}
      WHERE de."id" IS NULL
      ORDER BY d."createdAt" ASC, d."id" ASC
      LIMIT ${PAGE} OFFSET ${offset};
    `;
    const { chunks } = chunkDocs(page, run.params ?? undefined);
    const chunked = new Set(chunks.map((c) => c.docId));
    yield page.filter((d) => chunked.has(String(d.id)));
    if (page.length < PAGE) return;
  }
}

async function missingDocs(run: Run, limit: number): Promise<SourceDoc[]> {
  const found: SourceDoc[] = [];
  for await (const page of missingPages(run)) {
    found.push(...page);
    if (found.length >= limit) break;
  }
  return found.slice(0, limit);
}

/** Counts page by page, so a large backlog is never all in memory. */
async function countMissing(run: Run): Promise<number> {
  let count = 0;
  for await (const page of missingPages(run)) count += page.length;
  return count;
}

/** The next batch of docs to embed: oldest unembedded, or oldest edited. */
export async function selectDocs(
  run: Run,
  mode: Mode,
  limit: number,
): Promise<SourceDoc[]> {
  try {
    if (mode === "missing") return await missingDocs(run, limit);
    return await prisma.$queryRaw<SourceDoc[]>`
      SELECT d."id"::text AS id, d."markdown"::text AS markdown, d."html"::text AS html, d."content" AS content, d."audioText" AS "audioText", d."updatedAt" AS "updatedAt"
      FROM "DocEmbedding" de
      JOIN "Doc" d ON d."id" = de."docId"
      WHERE de."runId" = ${run.id}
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
export async function countRemaining(run: Run, mode: Mode): Promise<number> {
  try {
    if (mode === "missing") return await countMissing(run);
    const rows = await prisma.$queryRaw<{ c: number }[]>`
      SELECT COUNT(*)::int AS c
      FROM "DocEmbedding" de
      JOIN "Doc" d ON d."id" = de."docId"
      WHERE de."runId" = ${run.id}
        AND d."updatedAt" > de."createdAt";
    `;
    return Number(rows?.[0]?.c || 0);
  } catch {
    return 0;
  }
}
