import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// Batched event writes and the delete events they carry, against a real
// database: foreign keys are what make these cases fail.

const { client: db } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return db.current;
  },
}));
vi.mock("~/server/magic-auth", () => ({
  isRequestAuthenticated: () => false,
}));
vi.mock("~/services/ai/ai-auth", () => ({
  getMagicUserIdFromRequest: () => null,
}));
vi.mock("@solidjs/router", () => ({
  action: (fn: unknown) => fn,
  query: (fn: unknown) => fn,
  json: (data: unknown) => data,
}));

const { logActionEvents } = await import("./action-events");
const { contentColumns, prepareContent } = await import(
  "~/server/notes/note-store"
);
const { deleteRows } = await import(
  "~/services/collections/collections.actions"
);

describe.skipIf(!enabled)("action events (database)", () => {
  db.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => db.current!;
  const suffix = `${Date.now()}`;
  const docIds: string[] = [];
  const collectionIds: string[] = [];
  const doc = async (title: string, collectionId?: string) => {
    const row = await prisma().doc.create({
      data: {
        title,
        collectionId,
        ...contentColumns(prepareContent({ markdown: "" })),
      },
      select: { id: true },
    });
    docIds.push(row.id);
    return row.id;
  };
  const collection = async (name: string) => {
    const row = await prisma().collection.create({
      data: { name },
      select: { id: true },
    });
    collectionIds.push(row.id);
    return row.id;
  };
  const eventsFor = (ids: string[], eventType: string) =>
    prisma().actionEvent.findMany({
      where: { entityId: { in: ids }, eventType },
      select: { entityId: true, payload: true },
    });

  afterAll(async () => {
    if (!db.current) return;
    await prisma().actionEvent.deleteMany({
      where: { entityId: { in: docIds } },
    });
    await prisma().doc.deleteMany({ where: { id: { in: docIds } } });
    await prisma().collection.deleteMany({
      where: { id: { in: collectionIds } },
    });
    await prisma().$disconnect();
  });

  it("still writes the valid events when one in the batch has a missing note", async () => {
    const kept = await doc(`Kept ${suffix}`);
    const missing = `missing-${suffix}`;
    docIds.push(missing);
    await logActionEvents(
      [kept, missing].map((id) => ({
        eventType: "doc.archive",
        entityType: "doc",
        entityId: id,
        relatedDocId: id,
      })),
    );
    const events = await eventsFor([kept, missing], "doc.archive");
    expect(events.map((e) => e.entityId)).toEqual([kept]);
  });

  it("logs a titled delete only for the rows a bulk delete removed", async () => {
    const coll = await collection(`Rows ${suffix}`);
    const other = await collection(`Other ${suffix}`);
    const row = await doc(`Row ${suffix}`, coll);
    const elsewhere = await doc(`Elsewhere ${suffix}`, other);
    const gone = `gone-${suffix}`;
    docIds.push(gone);
    const result = await deleteRows({
      collectionId: coll,
      docIds: [row, elsewhere, gone],
    });
    expect(result).toEqual({ deleted: 1 });
    const events = await eventsFor([row, elsewhere, gone], "doc.delete");
    expect(events).toEqual([
      { entityId: row, payload: { docTitle: `Row ${suffix}` } },
    ]);
  });
});
