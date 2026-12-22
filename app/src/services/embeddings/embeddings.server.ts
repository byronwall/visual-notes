import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "~/server/db";
import { serverEnv } from "~/env/server";
import { embedBatched } from "~/services/embeddings/embeddings.utils";
import { projectVectorsIntoUmapRun } from "~/services/umap/umap.projection";
import {
  chunkDocs,
  saveSections,
  vectorRows,
  type DocChunk,
  type SourceDoc,
} from "./embeddings.chunks";
import { countRemaining, selectDocs } from "./embeddings.select";

const createSchema = z.object({
  model: z.string().optional(),
  dims: z.number().int().positive().optional(),
  params: z.record(z.any()).optional(),
});

const updateSchema = z.object({
  id: z.string().min(1),
  model: z.string().optional(),
  dims: z.number().int().positive().optional(),
  params: z.record(z.any()).optional(),
});

const deleteSchema = z.object({
  id: z.string().min(1),
});

const processSchema = z.object({
  id: z.string().min(1),
  limit: z.number().int().positive().max(500).optional(),
  model: z.string().optional(),
  mode: z.enum(["missing", "changed"]).optional(),
});

type Rows = ReturnType<typeof vectorRows>;

/** Saves the chunks' sections, embeds them, and builds the run's rows. */
async function embedChunks(runId: string, chunks: DocChunk[], model: string) {
  const sectionIds = await saveSections(chunks);
  console.log(
    `[embeddings] Creating section embeddings for`,
    chunks.length,
    `chunks`,
  );
  const vectors = chunks.length
    ? await embedBatched(
        chunks.map((c) => c.text),
        model,
      )
    : [];
  return vectorRows(runId, chunks, sectionIds, vectors);
}

/**
 * The docs whose `updatedAt` moved since they were read. The row lock waits for
 * a write that is still committing, and holds off later ones until the vectors
 * are saved.
 */
async function editedSince(
  tx: Prisma.TransactionClient,
  docs: SourceDoc[],
): Promise<Set<string>> {
  if (!docs.length) return new Set();
  const ids = docs.map((d) => d.id);
  const now = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
    SELECT "id", "updatedAt" FROM "Doc"
    WHERE "id" IN (${Prisma.join(ids)}) FOR SHARE
  `;
  const current = new Map(now.map((d) => [d.id, d.updatedAt.getTime()]));
  return new Set(
    docs
      .filter((d) => current.get(d.id) !== d.updatedAt?.getTime())
      .map((d) => d.id),
  );
}

/**
 * Writes a run's rows in one transaction. The old rows of `replaceDocIds`
 * go first, so a re-embedded doc never keeps stale vectors. A doc edited or
 * deleted since it was read is left as it was, for a later pass. Returns the
 * rows written.
 */
async function writeRows(
  runId: string,
  docs: SourceDoc[],
  rows: Rows,
  replaceDocIds: string[],
): Promise<Rows> {
  if (!rows.docRows.length && !replaceDocIds.length) return rows;
  // Vector batches can exceed Prisma's five-second transaction default.
  return await prisma.$transaction(
    async (tx) => {
      const edited = await editedSince(tx, docs);
      const sectionRows = rows.sectionRows.filter((r) => !edited.has(r.docId));
      const docRows = rows.docRows.filter((r) => !edited.has(r.docId));
      replaceDocIds = replaceDocIds.filter((id) => !edited.has(id));
      if (replaceDocIds.length) {
        const where = { runId, docId: { in: replaceDocIds } };
        await tx.docSectionEmbedding.deleteMany({ where });
        await tx.docEmbedding.deleteMany({ where });
      }
      if (sectionRows.length) {
        await tx.docSectionEmbedding.createMany({
          data: sectionRows,
          skipDuplicates: true,
        });
      }
      if (docRows.length) {
        await tx.docEmbedding.createMany({
          data: docRows,
          skipDuplicates: true,
        });
      }
      return { sectionRows, docRows };
    },
    { timeout: 60_000 },
  );
}

export async function createEmbeddingRun(
  payload: z.infer<typeof createSchema>,
) {
  if (!serverEnv.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY not configured");
  }
  const { model, dims, params } = createSchema.parse(payload);
  const useModel =
    model || serverEnv.EMBEDDING_MODEL || "text-embedding-3-small";
  console.info("[embeddings.action] createEmbeddingRun:start", {
    model: useModel,
    dims: dims ?? null,
  });

  const docs = await prisma.doc.findMany({
    select: {
      id: true,
      content: true,
      html: true,
      markdown: true,
      audioText: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const { chunks } = chunkDocs(docs, params);

  const run = await prisma.embeddingRun.create({
    data: { model: useModel, dims: dims || 1536, params: params ?? {} },
    select: { id: true },
  });
  const rows = await embedChunks(run.id, chunks, useModel);
  const inferredDims = rows.sectionRows[0]?.vector.length;
  if (!dims && inferredDims) {
    await prisma.embeddingRun.update({
      where: { id: run.id },
      data: { dims: inferredDims },
    });
  }
  const written = await writeRows(run.id, docs, rows, []);

  const result = {
    runId: run.id,
    docCount: written.docRows.length,
    sectionCount: written.sectionRows.length,
  };
  console.info("[embeddings.action] createEmbeddingRun:done", result);
  return result;
}

export async function updateEmbeddingRun(
  payload: z.infer<typeof updateSchema>,
) {
  const input = updateSchema.parse(payload);
  const updated = await prisma.embeddingRun
    .update({
      where: { id: input.id },
      data: {
        model: input.model,
        dims: input.dims,
        params: input.params,
      },
      select: {
        id: true,
        model: true,
        dims: true,
        params: true,
        createdAt: true,
      },
    })
    .catch(() => null);
  if (!updated) throw new Error("Not found");
  return {
    id: updated.id,
    model: updated.model,
    dims: updated.dims,
    params: updated.params as Record<string, unknown> | null,
    createdAt: updated.createdAt.toISOString(),
  };
}

export async function deleteEmbeddingRun(
  payload: z.infer<typeof deleteSchema>,
) {
  const input = deleteSchema.parse(payload);
  await prisma.docEmbedding.deleteMany({
    where: { runId: input.id },
  });
  const deleted = await prisma.embeddingRun
    .delete({ where: { id: input.id }, select: { id: true } })
    .catch(() => null);
  if (!deleted) throw new Error("Not found");
  return { ok: true, id: deleted.id };
}

type ProcessEmbeddingRunResult = {
  addedDocs: number;
  addedSections: number;
  remaining: number;
  /** Set when new document vectors were projected into trained UMAP runs. */
  umapProjection?: {
    runsUpdated: number;
    pointsProjected: number;
    failedRuns: number;
  };
};

/** Places new doc vectors into every trained UMAP map of the run. */
async function projectIntoUmapRuns(runId: string, docRows: Rows["docRows"]) {
  if (!docRows.length) return undefined;
  const trainedRuns = await prisma.umapRun.findMany({
    where: { embeddingRunId: runId, artifactPath: { not: null } },
    select: { id: true },
  });
  if (!trainedRuns.length) return undefined;

  const rows = docRows.map(({ docId, vector }) => ({ docId, vector }));
  const summary = { runsUpdated: 0, pointsProjected: 0, failedRuns: 0 };
  // One map at a time: each projection loads that map's model into memory.
  for (const umapRun of trainedRuns) {
    try {
      const { projected } = await projectVectorsIntoUmapRun({
        umapRunId: umapRun.id,
        rows,
        mode: "all",
      });
      if (projected > 0) {
        summary.runsUpdated += 1;
        summary.pointsProjected += projected;
      }
    } catch (error) {
      summary.failedRuns += 1;
      console.warn(
        `[embeddings] failed UMAP projection run=${umapRun.id}`,
        error,
      );
    }
  }
  return summary;
}

export async function processEmbeddingRun(
  payload: z.infer<typeof processSchema>,
): Promise<ProcessEmbeddingRunResult> {
  if (!serverEnv.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY not configured");
  }
  const input = processSchema.parse(payload);
  const batchSize = Math.min(500, Math.max(1, input.limit ?? 100));
  const mode = input.mode || "missing";
  console.info("[embeddings.action] processEmbeddingRun:start", {
    id: input.id,
    mode,
    batchSize,
  });

  const run = await prisma.embeddingRun.findUnique({
    where: { id: input.id },
    select: { id: true, model: true, params: true },
  });
  if (!run) throw new Error("Not found");

  const finish = async (
    rows: Rows,
    umapProjection?: ProcessEmbeddingRunResult["umapProjection"],
  ): Promise<ProcessEmbeddingRunResult> => {
    const result = {
      addedDocs: rows.docRows.length,
      addedSections: rows.sectionRows.length,
      remaining: await countRemaining(run, mode),
      umapProjection,
    };
    console.info("[embeddings.action] processEmbeddingRun:done", {
      id: run.id,
      mode,
      addedDocs: result.addedDocs,
      addedSections: result.addedSections,
      remaining: result.remaining,
      projectedPoints: umapProjection?.pointsProjected ?? 0,
    });
    return result;
  };

  const docs = await selectDocs(run, mode, batchSize);
  if (!docs.length) return finish({ sectionRows: [], docRows: [] });
  const sampleDocIds = (n: number) => docs.slice(0, n).map((d) => String(d.id));
  console.info("[embeddings.action] processEmbeddingRun:selectedDocs", {
    id: run.id,
    mode,
    docsSelected: docs.length,
    sampleDocIds: sampleDocIds(5),
  });

  const { chunks, emptyDocIds } = chunkDocs(docs, run.params ?? undefined);
  console.info("[embeddings.action] processEmbeddingRun:chunked", {
    id: run.id,
    mode,
    docsSelected: docs.length,
    chunksPrepared: chunks.length,
  });

  const rows = await embedChunks(run.id, chunks, input.model || run.model);
  if (!rows.sectionRows.length) {
    console.warn("[embeddings.action] processEmbeddingRun:noValidChunks", {
      id: run.id,
      mode,
      docsSelected: docs.length,
      sampleDocIds: sampleDocIds(10),
    });
  }
  // Changed mode replaces each doc's vectors, and drops them for a doc that
  // now gives no chunks.
  const replaceDocIds =
    mode === "changed"
      ? [...new Set([...rows.docRows.map((r) => r.docId), ...emptyDocIds])]
      : [];
  const written = await writeRows(run.id, docs, rows, replaceDocIds);
  return finish(written, await projectIntoUmapRuns(run.id, written.docRows));
}
