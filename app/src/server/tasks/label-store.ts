import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "~/server/db";
import { publishAppChange } from "~/server/note-events";
import {
  labelSlug,
  normalizeLabels,
  type TaskLabel,
} from "~/services/tasks/task-labels";

// The label list the user controls. A task stores label names in `tags`, so
// a rename, merge or removal here rewrites those tags in the same
// transaction.

type Tx = Prisma.TransactionClient;

const labelName = z
  .string()
  .max(80)
  .transform(labelSlug)
  .refine((name) => name.length > 0, "A label needs a name");
const meaning = z.string().max(300).transform((value) => value.trim());

export const createLabelInput = z.object({
  name: labelName,
  meaning: meaning.optional(),
});

/** A new name that another label has merges this one into it. */
export const updateLabelInput = z.object({
  id: z.string().min(1),
  name: labelName.optional(),
  meaning: meaning.optional(),
});

export const deleteLabelInput = z.object({ id: z.string().min(1) });

const labelSelect = {
  id: true,
  name: true,
  meaning: true,
  sortOrder: true,
} as const;

const order = [{ sortOrder: "asc" }, { name: "asc" }] as const;

export async function listLabels(): Promise<TaskLabel[]> {
  return prisma.taskLabel.findMany({ select: labelSelect, orderBy: [...order] });
}

/** Labels in order, each with the number of open tasks that carry it. */
export async function listLabelsWithCounts() {
  const [labels, counts] = await Promise.all([
    listLabels(),
    prisma.$queryRaw<{ tag: string; open: bigint }[]>`
      SELECT tag, count(*) AS open
      FROM "TaskItem", unnest("tags") AS tag
      WHERE "status" IN ('waiting', 'started', 'deferred')
      GROUP BY tag`,
  ]);
  const openBy = new Map(counts.map((row) => [row.tag, Number(row.open)]));
  return labels.map((label) => ({
    ...label,
    openCount: openBy.get(label.name) ?? 0,
  }));
}

/** Names (in kebab-case) that are not in the label list. */
export async function unknownLabels(names: string[]): Promise<string[]> {
  const wanted = normalizeLabels(names);
  if (!wanted.length) return [];
  const found = await prisma.taskLabel.findMany({
    where: { name: { in: wanted } },
    select: { name: true },
  });
  const known = new Set(found.map((row) => row.name));
  return wanted.filter((name) => !known.has(name));
}

/**
 * Adds any of these names the list lacks, at its end. The page calls this
 * through task writes: a label the user types is a label they want.
 */
export async function ensureLabels(tx: Tx, names: string[]) {
  if (!names.length) return;
  const found = await tx.taskLabel.findMany({
    where: { name: { in: names } },
    select: { name: true },
  });
  const known = new Set(found.map((row) => row.name));
  const missing = names.filter((name) => !known.has(name));
  if (!missing.length) return;
  const last = await tx.taskLabel.aggregate({ _max: { sortOrder: true } });
  const base = (last._max.sortOrder ?? -1) + 1;
  await tx.taskLabel.createMany({
    data: missing.map((name, index) => ({ name, sortOrder: base + index })),
    skipDuplicates: true,
  });
}

export async function createLabel(payload: z.input<typeof createLabelInput>) {
  const input = createLabelInput.parse(payload);
  const created = await prisma.$transaction(async (tx) => {
    const existing = await tx.taskLabel.findUnique({
      where: { name: input.name },
      select: labelSelect,
    });
    if (existing) throw new Error(`The label "${input.name}" already exists`);
    const last = await tx.taskLabel.aggregate({ _max: { sortOrder: true } });
    return tx.taskLabel.create({
      data: {
        name: input.name,
        meaning: input.meaning ?? "",
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      },
      select: labelSelect,
    });
  });
  publishAppChange("tasks", null);
  return created;
}

/** Replaces `from` with `to` on every task that has it, keeping order. */
async function rewriteTags(tx: Tx, from: string, to: string | null) {
  const rows = await tx.taskItem.findMany({
    where: { tags: { has: from } },
    select: { id: true, tags: true },
  });
  for (const row of rows) {
    const tags = normalizeLabels(
      row.tags.flatMap((tag) => (tag === from ? (to ? [to] : []) : [tag])),
    );
    await tx.taskItem.update({ where: { id: row.id }, data: { tags } });
  }
  return rows.length;
}

/**
 * Renames a label or changes its meaning. When another label already has
 * the new name, this one merges into it: its tasks take that label and this
 * one goes away.
 */
export async function updateLabel(payload: z.input<typeof updateLabelInput>) {
  const input = updateLabelInput.parse(payload);
  const result = await prisma.$transaction(async (tx) => {
    const label = await tx.taskLabel.findUnique({
      where: { id: input.id },
      select: labelSelect,
    });
    if (!label) throw new Error("Label not found");
    const name = input.name ?? label.name;
    if (name === label.name) {
      const updated = await tx.taskLabel.update({
        where: { id: label.id },
        data: { meaning: input.meaning ?? label.meaning },
        select: labelSelect,
      });
      return { label: updated, merged: false, tasks: 0 };
    }
    const target = await tx.taskLabel.findUnique({
      where: { name },
      select: labelSelect,
    });
    const tasks = await rewriteTags(tx, label.name, name);
    if (target) {
      await tx.taskLabel.delete({ where: { id: label.id } });
      return { label: target, merged: true, tasks };
    }
    const renamed = await tx.taskLabel.update({
      where: { id: label.id },
      data: { name, meaning: input.meaning ?? label.meaning },
      select: labelSelect,
    });
    return { label: renamed, merged: false, tasks };
  });
  publishAppChange("tasks", null);
  return result;
}

/** Removes a label from the list and from every task that has it. */
export async function deleteLabel(payload: z.input<typeof deleteLabelInput>) {
  const input = deleteLabelInput.parse(payload);
  const tasks = await prisma.$transaction(async (tx) => {
    const label = await tx.taskLabel.findUnique({
      where: { id: input.id },
      select: { name: true },
    });
    if (!label) throw new Error("Label not found");
    const count = await rewriteTags(tx, label.name, null);
    await tx.taskLabel.delete({ where: { id: input.id } });
    return count;
  });
  publishAppChange("tasks", null);
  return { ok: true, tasks };
}
