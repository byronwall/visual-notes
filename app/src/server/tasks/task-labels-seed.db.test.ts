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
// runs its seed statements on empty temporary copies of the tables, which
// shadow the real ones by name, inside a transaction that it rolls back. The
// seed rewrites every row it sees, so on the shared tables it would lock and
// deadlock against other test files.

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
          for (const table of [
            "TaskList",
            "TaskItem",
            "TaskLabel",
            "ActionEvent",
          ])
            await tx.$executeRawUnsafe(
              `CREATE TEMP TABLE "${table}" (LIKE public."${table}" INCLUDING ALL) ON COMMIT DROP`,
            );
          const run = (text: string) => tx.$executeRawUnsafe(text);
          await run(`INSERT INTO "TaskList" ("id", "name", "updatedAt") VALUES
            ('bills', 'Bills ${suffix} tasks', now()), ('inbox', 'inbox', now())`);
          await run(`INSERT INTO "TaskItem" ("id", "listId", "description", "tags", "updatedAt") VALUES
            ('paid', 'bills', 'Pay the water bill', ARRAY['Quick Win ${suffix}', 'quick-win-${suffix}', '  ', '!'], now()),
            ('loose', 'inbox', 'Loose end', ARRAY[]::text[], now())`);
          await run(`INSERT INTO "ActionEvent" ("id", "eventType", "entityType", "entityId") VALUES
            ('made', 'task.created', 'task', 'loose')`);

          // Twice: the seed can run again without changing anything.
          for (const statement of [...seed, ...seed]) await run(statement);

          const billsLabel = `bills-${suffix}`;
          const quickWin = `quick-win-${suffix}`;
          expect(
            await tx.$queryRawUnsafe(
              `SELECT "id", "tags", "createdVia"::text AS "createdVia" FROM "TaskItem" ORDER BY "id"`,
            ),
          ).toEqual([
            { id: "loose", tags: [], createdVia: "mcp" },
            { id: "paid", tags: [quickWin, billsLabel], createdVia: null },
          ]);

          // Lists come first, Inbox is not a label, and each name is unique.
          expect(
            await tx.$queryRawUnsafe(
              `SELECT "name", "meaning" FROM "TaskLabel" ORDER BY "sortOrder"`,
            ),
          ).toEqual([
            {
              name: billsLabel,
              meaning: `Tasks that were in the "Bills ${suffix} tasks" list.`,
            },
            { name: quickWin, meaning: "" },
          ]);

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
