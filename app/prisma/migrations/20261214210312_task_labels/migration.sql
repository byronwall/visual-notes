-- CreateEnum
CREATE TYPE "TaskCreatedVia" AS ENUM ('mcp', 'ui');

-- AlterTable
ALTER TABLE "TaskItem" ADD COLUMN     "createdVia" "TaskCreatedVia";

-- CreateTable
CREATE TABLE "TaskLabel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "meaning" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskLabel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaskLabel_name_key" ON "TaskLabel"("name");

-- CreateIndex
CREATE INDEX "TaskLabel_sortOrder_idx" ON "TaskLabel"("sortOrder");

-- Seed labels from lists and tags. Every statement below can run again
-- without harm; task-labels-seed.db.test.ts runs them on its own rows.
CREATE OR REPLACE FUNCTION "task_label_slug"(raw TEXT) RETURNS TEXT
  LANGUAGE SQL IMMUTABLE
  AS $$ SELECT trim(both '-' from regexp_replace(lower(trim(raw)), '[^a-z0-9]+', '-', 'g')) $$;

-- Tags become kebab-case, in their first order, without repeats or blanks.
UPDATE "TaskItem" t SET "tags" = ARRAY(
  SELECT x.slug FROM (
    SELECT "task_label_slug"(u.tag) AS slug, min(u.ord) AS first
    FROM unnest(t."tags") WITH ORDINALITY AS u(tag, ord)
    GROUP BY 1
  ) x
  WHERE x.slug <> ''
  ORDER BY x.first
)
WHERE cardinality(t."tags") > 0;

-- Each list but Inbox becomes a label ("Financial tasks" -> financial), and
-- its tasks carry it. Inbox is the unfiled default, so it gets no label.
UPDATE "TaskItem" t SET "tags" = array_append(t."tags", l.label)
FROM (
  SELECT id, "task_label_slug"(regexp_replace(name, '\s+(tasks|list)\s*$', '', 'i')) AS label
  FROM "TaskList"
) l
WHERE t."listId" = l.id
  AND l.label NOT IN ('', 'inbox')
  AND NOT (l.label = ANY (t."tags"));

-- Every label in use joins the label list: lists first in rail order, then
-- tags by how many tasks use them.
INSERT INTO "TaskLabel" ("id", "name", "meaning", "sortOrder", "updatedAt")
SELECT gen_random_uuid()::text, c.name, c.meaning,
       b.base + row_number() OVER (ORDER BY c.grp, c.ord, c.name) - 1,
       CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT ON (name) name, meaning, grp, ord FROM (
    SELECT "task_label_slug"(regexp_replace(name, '\s+(tasks|list)\s*$', '', 'i')) AS name,
           'Tasks that were in the "' || name || '" list.' AS meaning,
           0 AS grp, "sortOrder"::bigint AS ord
    FROM "TaskList"
    UNION ALL
    SELECT tag, '', 1, -count(*)
    FROM "TaskItem", unnest("tags") AS tag
    GROUP BY tag
  ) all_names
  WHERE name NOT IN ('', 'inbox')
  ORDER BY name, grp, ord
) c
CROSS JOIN (SELECT coalesce(max("sortOrder") + 1, 0) AS base FROM "TaskLabel") b
ON CONFLICT ("name") DO NOTHING;

-- A task an agent filed over MCP has a task.created event.
UPDATE "TaskItem" SET "createdVia" = 'mcp'
WHERE "createdVia" IS NULL
  AND id IN (
    SELECT "entityId" FROM "ActionEvent"
    WHERE "eventType" = 'task.created' AND "entityType" = 'task'
  );

DROP FUNCTION "task_label_slug"(TEXT);
