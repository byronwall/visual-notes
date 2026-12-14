import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// Rename, merge and remove rewrite the tags on tasks, so a label never
// leaves a stale name behind.

const { client: db } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return db.current;
  },
}));

const labels = await import("./label-store");

describe.skipIf(!enabled)("label store (database)", () => {
  db.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => db.current!;
  const suffix = `${Date.now()}`;
  const name = (base: string) => `${base}-${suffix}`;

  afterAll(async () => {
    if (!db.current) return;
    await prisma().taskItem.deleteMany({
      where: { title: { endsWith: suffix } },
    });
    await prisma().taskList.deleteMany({
      where: { name: `Labels ${suffix}` },
    });
    await prisma().taskLabel.deleteMany({
      where: { name: { endsWith: suffix } },
    });
    await prisma().$disconnect();
  });

  it("renames, merges and removes a label on every task that has it", async () => {
    const list = await prisma().taskList.create({
      data: { name: `Labels ${suffix}` },
    });
    const shop = await labels.createLabel({ name: `Shop ${suffix}` });
    const buy = await labels.createLabel({ name: name("to-buy") });
    const home = await labels.createLabel({ name: name("home") });
    expect(shop.name).toBe(name("shop"));
    const task = await prisma().taskItem.create({
      data: {
        listId: list.id,
        title: `Milk ${suffix}`,
        tags: [shop.name, home.name, buy.name],
      },
    });
    const tags = async () =>
      (await prisma().taskItem.findUniqueOrThrow({ where: { id: task.id } }))
        .tags;

    const renamed = await labels.updateLabel({
      id: home.id,
      name: name("House"),
    });
    expect(renamed).toMatchObject({ merged: false, tasks: 1 });
    expect(await tags()).toEqual([shop.name, name("house"), buy.name]);

    // Renaming to another label's name merges: one tag stays, in place.
    const merged = await labels.updateLabel({ id: shop.id, name: buy.name });
    expect(merged).toMatchObject({ merged: true, label: { id: buy.id } });
    expect(await tags()).toEqual([buy.name, name("house")]);
    expect(await prisma().taskLabel.count({ where: { id: shop.id } })).toBe(0);

    await labels.deleteLabel({ id: buy.id });
    expect(await tags()).toEqual([name("house")]);
  });
});
