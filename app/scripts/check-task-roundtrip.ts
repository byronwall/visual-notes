/**
 * Round-trips every stored note that holds a task block through the agent
 * markdown, the way notes_get then notes_update would, and reports any task
 * block that changed. It reads only: each note's write runs in a transaction
 * that is rolled back. Run it on a local copy of production, never on
 * production itself (it refuses a database that is not on this machine).
 *
 *   pnpm check:task-roundtrip            # summary, plus each changed note
 *   pnpm check:task-roundtrip --json out.json
 *
 * Exit code 1 when any task block changed.
 */
import { writeFileSync } from "node:fs";
import { hashNode, toMarkdown } from "~/lib/note-content/markdown";
import { fromNoteMarkdown } from "~/lib/note-content/note-markdown";
import type { NoteDoc, NoteNode } from "~/lib/note-content/types";
import { prisma } from "~/server/db";
import { resolveNoteReferences } from "~/server/notes/note-links";
import { materializeTaskRefs } from "~/server/notes/inline-tasks";
import { readNoteContent } from "~/server/notes/note-store";

const url = new URL(process.env.DATABASE_URL ?? "postgresql://none");
if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
  console.error(`Refusing ${url.hostname}: run this on a local copy only.`);
  process.exit(2);
}

type TaskBlock = {
  path: string;
  taskId: string | null;
  status: string;
  text: string;
  /** Key-order-free hash of the content (Postgres jsonb reorders keys). */
  hash: string;
};

/** Task blocks with their position (index path), id, status, and content. */
function taskBlocks(doc: NoteDoc): TaskBlock[] {
  const out: TaskBlock[] = [];
  const visit = (node: NoteNode, path: number[]) => {
    if (node.type === "taskRef") {
      out.push({
        path: path.join("."),
        taskId: (node.attrs?.taskId as string | null) ?? null,
        status: String(node.attrs?.status ?? ""),
        text: JSON.stringify(node.content ?? []),
        hash: hashNode({ type: "c", content: node.content ?? [] }),
      });
    }
    node.content?.forEach((child, i) => visit(child, [...path, i]));
  };
  doc.content?.forEach((child, i) => visit(child, [i]));
  return out;
}

const withoutIds = (doc: NoteDoc) =>
  hashNode(JSON.parse(JSON.stringify(doc), (key, value) => (key === "id" ? undefined : value)));

class Rollback extends Error {}

const rows = await prisma.$queryRaw<{ id: string }[]>`
  SELECT "id" FROM "Doc" WHERE "content"::text LIKE '%"taskRef"%' ORDER BY "id"`;

type Finding = { id: string; title: string; kind: string; before: unknown; after: unknown };
const findings: Finding[] = [];
let blocks = 0;
const changed = { idStatusPosition: new Set<string>(), text: new Set<string>(), other: new Set<string>() };

for (const { id } of rows) {
  const row = await prisma.doc.findUniqueOrThrow({
    where: { id },
    select: { title: true, content: true, html: true, markdown: true },
  });
  // What notes_get shows, then what notes_update would store from it.
  const current = await resolveNoteReferences(readNoteContent(row));
  const markdown = toMarkdown(current, { withIds: true });
  let next = null as NoteDoc | null;
  try {
    await prisma.$transaction(async (tx) => {
      next = await materializeTaskRefs(tx, {
        previous: current,
        next: fromNoteMarkdown(markdown),
        docId: id,
      });
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  const before = taskBlocks(current);
  const after = taskBlocks(next!);
  blocks += before.length;
  const key = (b: TaskBlock) => `${b.path}|${b.taskId}|${b.status}`;
  if (before.map(key).join("\n") !== after.map(key).join("\n")) {
    changed.idStatusPosition.add(id);
    findings.push({ id, title: row.title, kind: "id/status/position", before: before.map(key), after: after.map(key) });
  } else if (before.some((b, i) => b.hash !== after[i]!.hash)) {
    changed.text.add(id);
    findings.push({
      id,
      title: row.title,
      kind: "text",
      before: before.map((b) => b.text),
      after: after.map((b) => b.text),
    });
  }
  if (withoutIds(current) !== withoutIds(next!)) changed.other.add(id);
}

console.info(
  `[task-roundtrip] ${rows.length} notes with task blocks checked (${blocks} task blocks).`,
);
console.info(
  `[task-roundtrip] changed task id, status or position: ${changed.idStatusPosition.size} notes; changed task text: ${changed.text.size} notes.`,
);
console.info(
  `[task-roundtrip] notes whose content changed anywhere (any block, ids ignored): ${changed.other.size}.`,
);
for (const f of findings) {
  console.info(`  ${f.id}  ${f.kind}  ${f.title}`);
  console.info(`    before ${JSON.stringify(f.before)}`);
  console.info(`    after  ${JSON.stringify(f.after)}`);
}
const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0) {
  const otherIds = [...changed.other];
  writeFileSync(
    process.argv[jsonAt + 1]!,
    JSON.stringify({ notes: rows.length, blocks, findings, otherIds }, null, 2),
  );
}
await prisma.$disconnect();
process.exit(findings.length ? 1 : 0);
