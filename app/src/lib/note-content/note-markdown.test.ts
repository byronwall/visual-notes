import { describe, expect, it } from "vitest";
import { normalizeNoteDoc, toMarkdown } from "./markdown";
import {
  collectionViewIds,
  fromNoteMarkdown,
  noteLinkTargets,
  taskRefIds,
} from "./note-markdown";
import type { NoteDoc, NoteNode } from "./types";

const types = (doc: NoteDoc) => (doc.content ?? []).map((n) => n.type);
const inline = (node: NoteNode | undefined) => node?.content ?? [];
const strip = (doc: NoteDoc): unknown =>
  JSON.parse(JSON.stringify(doc), (key, value) =>
    key === "id" ? undefined : value,
  );

describe("fromNoteMarkdown", () => {
  it("reads top-level - [ ] lines as plain checkboxes, not tasks", () => {
    const doc = fromNoteMarkdown(
      "Intro\n- [ ] buy **milk**\n- [x] call Sam\n\n- plain item",
    );
    expect(types(doc)).toEqual([
      "paragraph",
      "checkItem",
      "checkItem",
      "bulletList",
    ]);
    const [, open, done] = doc.content!;
    expect(open.attrs).toMatchObject({ checked: false });
    expect(inline(open).map((n) => n.text)).toEqual(["buy ", "milk"]);
    expect(inline(open)[1].marks?.[0].type).toBe("bold");
    expect(done.attrs?.checked).toBe(true);
    expect(toMarkdown(doc)).toBe(
      "Intro\n\n- [ ] buy **milk**\n\n- [x] call Sam\n\n- plain item",
    );
  });

  it("reads {{task:id}} lines as task blocks, with or without text or an id", () => {
    const doc = fromNoteMarkdown(
      "{{task:ck1abc}} Call **Will** about #budget [[Plan|doc1]] ^blk12345\n{{task:ck2def}}\n{{task}} Just typed",
    );
    expect(types(doc)).toEqual(["taskRef", "taskRef", "taskRef"]);
    const [rich, bare, fresh] = doc.content!;
    expect(rich.attrs).toMatchObject({ taskId: "ck1abc", status: "waiting" });
    expect(inline(rich).map((n) => n.type)).toEqual([
      "text",
      "text",
      "text",
      "tag",
      "text",
      "noteLink",
    ]);
    expect(bare.attrs?.taskId).toBe("ck2def");
    expect(bare.content ?? []).toEqual([]);
    expect(fresh.attrs?.taskId).toBeNull();
    expect(taskRefIds(doc.content!)).toEqual(["ck1abc", "ck2def"]);
  });

  it("round-trips task blocks of every shape: id, text, marks, links, tags, done, none", () => {
    const task = (
      id: string,
      taskId: string | null,
      content: NoteNode[] = [],
    ): NoteNode => ({
      type: "taskRef",
      attrs: { id, taskId, status: "waiting" },
      ...(content.length ? { content } : {}),
    });
    const source: NoteDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { id: "h1aaaaaa", level: 2 }, content: [{ type: "text", text: "Today" }] },
        task("t1aaaaaa", "task1", [{ type: "text", text: "Plain" }]),
        task("t2aaaaaa", "task2", [
          { type: "text", text: "Bold", marks: [{ type: "bold" }] },
          { type: "text", text: " see " },
          { type: "noteLink", attrs: { docId: "doc1", blockId: "b1", label: "Spec", missing: false } },
          { type: "text", text: " " },
          { type: "tag", attrs: { name: "work" } },
          { type: "text", text: " `x` [y] #notatag {{task:zz}}" },
        ]),
        task("t3aaaaaa", "task3"),
        task("t8aaaaaa", "task6", [{ type: "text", text: "Line\u2028separator" }]),
        task("t9aaaaaa", "task7", [{ type: "text", text: "</head> a <div id=\"x\">tag</div> 1 < 2" }]),
        task("t7aaaaaa", "task5", [
          { type: "text", text: "Two" },
          { type: "hardBreak" },
          { type: "text", text: "===" },
        ]),
        task("t4aaaaaa", null, [{ type: "text", text: "Not created yet" }]),
        task("t5aaaaaa", null),
        { type: "checkItem", attrs: { id: "c1aaaaaa", checked: true }, content: [{ type: "text", text: "Packed" }, { type: "hardBreak" }, { type: "text", text: "bags" }] },
        { type: "codeBlock", attrs: { id: "k1aaaaaa", language: null, spellcheck: false }, content: [{ type: "text", text: "Hide code:\n```{r, echo=FALSE}\n1 + 1\n```\nmore\n" }] },
        { type: "paragraph", attrs: { id: "p1aaaaaa" }, content: [{ type: "text", text: "{{task:literal}} stays text" }] },
        task("t6aaaaaa", "task4", [{ type: "text", text: "Last" }]),
      ],
    };
    const markdown = toMarkdown(source, { withIds: true });
    expect(markdown).toContain("{{task:task1}} Plain ^t1aaaaaa");
    expect(markdown).toContain("{{task:task3}} ^t3aaaaaa");
    expect(markdown).toContain("{{task}} Not created yet ^t4aaaaaa");
    const parsed = fromNoteMarkdown(markdown);
    expect(strip(parsed)).toEqual(strip(source));
  });

  it("round-trips task blocks inside list items and quotes", () => {
    const task = (taskId: string, text: string): NoteNode => ({
      type: "taskRef",
      attrs: { taskId, status: "waiting" },
      content: [{ type: "text", text }],
    });
    const para = (text: string): NoteNode => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    });
    const item = (...content: NoteNode[]): NoteNode => ({ type: "listItem", content });
    const source = normalizeNoteDoc({
      type: "doc",
      content: [
        { type: "bulletList", content: [item(para("Parent"), task("t1", "Nested"), para("after")), item(para("Next"))] },
        { type: "blockquote", content: [para("Quoted"), task("t2", "In a quote")] },
        {
          type: "orderedList",
          attrs: { start: 1 },
          content: [item(para("One"), { type: "bulletList", content: [item(para("deep"), task("t3", "Deep"))] })],
        },
      ],
    });
    expect(strip(fromNoteMarkdown(toMarkdown(source, { withIds: true })))).toEqual(strip(source));
  });

  it("reads [[label|id]] and [[label|id#block]] as note links", () => {
    const doc = fromNoteMarkdown(
      "See [[Pricing|docB]] and [[Hiring|docC#blkC1234]].",
    );
    const links = inline(doc.content![0]).filter((n) => n.type === "noteLink");
    expect(links.map((n) => n.attrs)).toEqual([
      expect.objectContaining({
        docId: "docB",
        blockId: null,
        label: "Pricing",
      }),
      expect.objectContaining({
        docId: "docC",
        blockId: "blkC1234",
        label: "Hiring",
      }),
    ]);
    expect(noteLinkTargets(doc.content!)).toEqual(["docB", "docC"]);
  });

  it("reads #tags but not numbers, headings, code, or escaped hashes", () => {
    const doc = fromNoteMarkdown(
      "# Title\n\nShip #launch (#Q4-plan) for PR #42, keep \\#literal and `#code`.",
    );
    expect(types(doc)).toEqual(["heading", "paragraph"]);
    const tags = inline(doc.content![1])
      .filter((n) => n.type === "tag")
      .map((n) => n.attrs?.name);
    expect(tags).toEqual(["launch", "q4-plan"]);
    const text = inline(doc.content![1])
      .map((n) => n.text ?? "")
      .join("");
    expect(text).toContain("#42");
    expect(text).toContain("#literal");
    expect(text).toContain("#code");
  });

  it("keeps a tag with every allowed character across a round trip", () => {
    const source: NoteDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "tag", attrs: { name: "work/q4_plan-next" } },
            { type: "text", text: " and (" },
            { type: "tag", attrs: { name: "a_b_c" } },
            { type: "text", text: ")." },
          ],
        },
      ],
    };
    const parsed = fromNoteMarkdown(toMarkdown(source));
    expect(
      inline(parsed.content![0])
        .filter((n) => n.type === "tag")
        .map((n) => n.attrs?.name),
    ).toEqual(["work/q4_plan-next", "a_b_c"]);
  });

  it("leaves fenced code alone", () => {
    const doc = fromNoteMarkdown("```\n- [ ] not a task #nottag [[x|y]]\n```");
    expect(types(doc)).toEqual(["codeBlock"]);
    expect(inline(doc.content![0])[0].text?.trimEnd()).toBe(
      "- [ ] not a task #nottag [[x|y]]",
    );
  });

  it("reads collection view placeholders as embeds", () => {
    const doc = fromNoteMarkdown(
      "Above\n\n{{collection-view:view123}}\n\nBelow",
    );
    expect(types(doc)).toEqual(["paragraph", "collectionView", "paragraph"]);
    expect(collectionViewIds(doc.content!)).toEqual(["view123"]);
  });

  it("round-trips notes_get markdown, ids and all", () => {
    const source: NoteDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p1aaaaaa" },
          content: [
            { type: "text", text: "Link " },
            {
              type: "noteLink",
              attrs: { docId: "doc1", blockId: null, label: "Other" },
            },
            { type: "text", text: " tagged " },
            { type: "tag", attrs: { name: "ideas" } },
            { type: "text", text: " and literal #notatag [brackets]" },
          ],
        },
        {
          type: "taskRef",
          attrs: { id: "t1aaaaaa", taskId: "task1", status: "complete" },
          content: [{ type: "text", text: "Finished thing" }],
        },
        { type: "collectionView", attrs: { id: "v1aaaaaa", viewId: "view9" } },
      ],
    };
    const markdown = toMarkdown(source, { withIds: true });
    expect(markdown).toContain("{{collection-view:view9}} ^v1aaaaaa");
    const parsed = fromNoteMarkdown(markdown);
    expect(toMarkdown(parsed)).toBe(toMarkdown(source));
    const paragraph = strip(parsed) as NoteDoc;
    expect(inline(paragraph.content![0]).map((n) => n.type)).toEqual([
      "text",
      "noteLink",
      "text",
      "tag",
      "text",
    ]);
  });

  it("round-trips note links whose labels hold markup, brackets, or #words", () => {
    const source: NoteDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "noteLink",
              attrs: {
                docId: "d1",
                blockId: null,
                label: "*Draft* [v2] | Q4 #plan",
              },
            },
            { type: "text", text: " after" },
          ],
        },
      ],
    };
    const parsed = fromNoteMarkdown(toMarkdown(source));
    const nodes = inline(parsed.content![0]);
    expect(nodes.map((n) => n.type)).toEqual(["noteLink", "text"]);
    expect(nodes[0].attrs).toMatchObject({
      docId: "d1",
      label: "*Draft*  v2    Q4 #plan",
    });
    expect(noteLinkTargets(parsed.content!)).toEqual(["d1"]);
  });

  it("keeps literal embed placeholder text as text", () => {
    const source: NoteDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "{{collection-view:abc}}" }],
        },
      ],
    };
    const parsed = fromNoteMarkdown(toMarkdown(source));
    expect(types(parsed)).toEqual(["paragraph"]);
    expect(
      inline(parsed.content![0])
        .map((n) => n.text)
        .join(""),
    ).toBe("{{collection-view:abc}}");
  });
});
