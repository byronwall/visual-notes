import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";
import { labelSlug } from "~/services/tasks/task-labels";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

// The task_labels migration seeds the label list from lists and tags. This
// runs its seed statements on rows of its own inside a transaction that it
// rolls back, so the shared test database keeps its state.

const migrations = join(process.cwd(), "prisma/migrations");
const folder = readdirSync(migrations).find((name) =>
  name.endsWith("_task_labels"),
)!;
const sql = readFileSync(join(migrations, folder, "migration.sql"), "utf8");
const seed = sql
  .slice(sql.indexOf("-- Seed labels"))
  .split(/;\s*\n/)
  .map((part) =>
    part
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .trim(),
  )
  .filter(Boolean);
const drop = seed.pop()!;

class Rollback extends Error {}

describe.skipIf(!enabled)("task_labels migration seed (database)", () => {
  const prisma = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null!;
  afterAll(() => prisma?.$disconnect());
  const suffix = `${Date.now()}`;

  it("turns lists and tags into kebab-case labels, tags each list's tasks, and marks agent tasks", async () => {
    expect(drop).toMatch(/^DROP FUNCTION/);
    await prisma
      .$transaction(
        async (tx) => {
          const bills = await tx.taskList.create({
            data: { name: `Bills ${suffix} tasks` },
          });
          const inbox = await tx.taskList.create({ data: { name: "inbox" } });
          const paid = await tx.taskItem.create({
            data: {
              listId: bills.id,
              title: "Pay the water bill",
              tags: [`Quick Win ${suffix}`, `quick-win-${suffix}`, "  ", "!"],
            },
          });
          const loose = await tx.taskItem.create({
            data: { listId: inbox.id, title: "Loose end" },
          });
          await tx.actionEvent.create({
            data: {
              eventType: "task.created",
              entityType: "task",
              entityId: loose.id,
            },
          });

          // Twice: the seed can run again without changing anything.
          for (const statement of [...seed, ...seed])
            await tx.$executeRawUnsafe(statement);

          const billsLabel = `bills-${suffix}`;
          const quickWin = `quick-win-${suffix}`;
          expect(
            await tx.taskItem.findUniqueOrThrow({ where: { id: paid.id } }),
          ).toMatchObject({ tags: [quickWin, billsLabel], createdVia: null });
          expect(
            await tx.taskItem.findUniqueOrThrow({ where: { id: loose.id } }),
          ).toMatchObject({ tags: [], createdVia: "mcp" });

          const labels = await tx.taskLabel.findMany({
            where: { name: { in: [billsLabel, quickWin, "inbox"] } },
            orderBy: { sortOrder: "asc" },
          });
          // Lists come first, Inbox is not a label, and each name is unique.
          expect(labels.map((l) => l.name)).toEqual([billsLabel, quickWin]);
          expect(labels[0].meaning).toBe(
            `Tasks that were in the "Bills ${suffix} tasks" list.`,
          );

          // The page's rule and the migration's rule agree.
          const inputs = [
            "Financial tasks",
            "To buy",
            "  Quick   Win ",
            "indy_hackers",
            "#email",
            "Café Plans!",
            "--a--b--",
            "UPPER-case 2",
          ];
          for (const input of inputs) {
            const [row] = await tx.$queryRaw<{ slug: string }[]>`
              SELECT "task_label_slug"(${input}) AS slug`;
            expect([input, row.slug]).toEqual([input, labelSlug(input)]);
          }
          throw new Rollback();
        },
        { timeout: 30_000 },
      )
      .catch((err) => {
        if (!(err instanceof Rollback)) throw err;
      });
  });
});
