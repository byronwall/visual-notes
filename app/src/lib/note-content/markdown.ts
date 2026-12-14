import { getSchema } from "@tiptap/core";
import Emoji, { gitHubEmojis } from "@tiptap/extension-emoji";
import sanitizeHtml from "sanitize-html";
import { generateHTML, generateJSON } from "@tiptap/html";
import type { Schema } from "@tiptap/pm/model";
import { normalizeMarkdownToHtml } from "~/server/lib/markdown";
import { generateBlockId, hasBlockId } from "./block-ids";
import { buildNoteExtensions } from "./schema";
import { emptyNoteDoc, isNoteDoc, type NoteDoc, type NoteNode } from "./types";

/**
 * Serializes a note document to markdown. With `withIds`, each top-level
 * block and list item is tagged with its block id (` ^id`) so an AI client can
 * address it. Markdown is an interchange view only; blocks stay canonical.
 */
export type ToMarkdownOptions = { withIds?: boolean };

type Ctx = { withIds: boolean };

const idTag = (node: NoteNode, ctx: Ctx) =>
  ctx.withIds && node.attrs?.id ? ` ^${node.attrs.id}` : "";

function escapeText(text: string): string {
  // `#word` would read back as a tag (see note-markdown.ts).
  return (
    text
      .replace(/([\\`*_[\]])/g, "\\$1")
      .replace(/(^|[\s(])#(?=[A-Za-z])/g, "$1\\#")
      // Text that looks like an HTML tag stays text instead of markup.
      .replace(/<(?=[A-Za-z/!?])/g, "\\<")
      // A paragraph that reads like an embed or task placeholder stays text.
      .replace(/^\{\{(collection-view:|task[:}])/, "\\{{$1")
  );
}

const escapeLinkLabel = (label: string) =>
  label.replace(/\n/g, " ").replace(/([\\[\]])/g, "\\$1");

function applyMarks(text: string, marks: NoteNode["marks"]): string {
  if (!marks?.length) return text;
  let out = text;
  const has = (t: string) => marks.find((m) => m.type === t);
  if (has("code")) return `\`${text}\``;
  if (has("bold")) out = `**${out}**`;
  if (has("italic")) out = `*${out}*`;
  if (has("strike")) out = `~~${out}~~`;
  if (has("highlight")) out = `==${out}==`;
  const link = has("link");
  if (link?.attrs?.href) out = `[${out}](${link.attrs.href})`;
  return out;
}

/**
 * Inline nodes as markdown. `br` is the hard break: a line break by default,
 * `<br>` inside a one-line block (task and checkbox lines).
 */
export function inlineToMarkdown(
  nodes: NoteNode[] | undefined,
  br = "  \n",
): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text": {
          const isCode = node.marks?.some((m) => m.type === "code");
          const raw = node.text ?? "";
          return applyMarks(isCode ? raw : escapeText(raw), node.marks);
        }
        case "hardBreak":
          return br;
        case "emoji":
          return node.attrs?.name ? `:${node.attrs.name}:` : "";
        case "image":
          return `![${node.attrs?.alt ?? ""}](${node.attrs?.src ?? ""})`;
        case "noteLink": {
          // The label is display only (refreshed from the target on read), so
          // drop the characters that would end the link and escape markup.
          const label = String(node.attrs?.label || "note")
            .replace(/[[\]|\n]/g, " ")
            .replace(/([\\`*_~=])/g, "\\$1");
          const target = node.attrs?.blockId
            ? `${node.attrs?.docId}#${node.attrs.blockId}`
            : node.attrs?.docId;
          return `[[${label}|${target}]]`;
        }
        case "tag":
          return node.attrs?.name ? `#${node.attrs.name}` : "";
        default:
          return inlineToMarkdown(node.content, br);
      }
    })
    .join("");
}

// A blank line inside a quote keeps a bare `>`, so a quote of several blocks
// reads back as one quote.
const indent = (text: string, prefix: string) =>
  text
    .split("\n")
    .map((line) => (line ? prefix + line : prefix.trimEnd()))
    .join("\n");

function listToMarkdown(node: NoteNode, ctx: Ctx): string {
  const ordered = node.type === "orderedList";
  let n = Number(node.attrs?.start ?? 1);
  return (node.content ?? [])
    .map((item) => {
      const marker = ordered ? `${n++}. ` : "- ";
      const children = item.content ?? [];
      const [first, ...rest] = children;
      const head =
        first && first.type === "paragraph"
          ? inlineToMarkdown(first.content)
          : first
            ? blockToMarkdown(first, ctx, false)
            : "";
      const tail = rest
        .map((child) => blockToMarkdown(child, ctx, false))
        .join("\n");
      const body = `${head}${idTag(item, ctx)}${tail ? "\n" + tail : ""}`;
      const pad = " ".repeat(marker.length);
      const [line0, ...more] = body.split("\n");
      return [marker + line0, ...more.map((l) => (l ? pad + l : l))].join("\n");
    })
    .join("\n");
}

function tableToMarkdown(node: NoteNode): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      (cell.content ?? [])
        .map((p) => inlineToMarkdown(p.content))
        .join(" ")
        .replace(/\|/g, "\\|"),
    ),
  );
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const [header, ...body] = rows;
  return [
    line(header),
    `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
    ...body.map(line),
  ].join("\n");
}

/** Extra block serializers registered by feature node types. */
export const blockSerializers: Record<
  string,
  (node: NoteNode, ctx: { withIds: boolean }) => string
> = {};

function blockToMarkdown(node: NoteNode, ctx: Ctx, topLevel: boolean): string {
  const tag = idTag(node, ctx);
  const trailingIdLine = tag ? `\n^${node.attrs?.id}` : "";
  switch (node.type) {
    case "paragraph":
      return inlineToMarkdown(node.content) + tag;
    case "heading":
      return `${"#".repeat(Number(node.attrs?.level ?? 1))} ${inlineToMarkdown(node.content)}${tag}`;
    case "bulletList":
    case "orderedList":
      return listToMarkdown(node, ctx);
    case "blockquote":
      return (
        indent(
          (node.content ?? [])
            .map((c) => blockToMarkdown(c, ctx, false))
            .join("\n\n"),
          "> ",
        ) + trailingIdLine
      );
    case "codeBlock": {
      const lang = node.attrs?.language ?? "";
      const code = (node.content ?? []).map((t) => t.text ?? "").join("");
      // A fence longer than any backtick run in the code, so code that
      // holds ``` does not end the block early.
      const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((r) => r.length));
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `${fence}${lang}\n${code}\n${fence}${trailingIdLine}`;
    }
    case "horizontalRule":
      return `---${tag}`;
    case "image":
      return `![${node.attrs?.alt ?? ""}](${node.attrs?.src ?? ""})${tag}`;
    case "table":
      return tableToMarkdown(node) + trailingIdLine;
    case "collectionView":
      return node.attrs?.viewId
        ? `{{collection-view:${node.attrs.viewId}}}${tag}`
        : "";
    case "fileAttachment":
      // A link alone on its line; note-markdown.ts reads it back as a file.
      return node.attrs?.src
        ? `[${escapeLinkLabel(String(node.attrs.name || "file"))}](${node.attrs.src})${tag}`
        : "";
    case "taskRef": {
      // `{{task:id}} text`; `{{task}} text` before the task exists (a block
      // just typed in the editor). Status lives on the task, not the line.
      const text = inlineToMarkdown(node.content, "<br>");
      const ref = node.attrs?.taskId ? `task:${node.attrs.taskId}` : "task";
      return `{{${ref}}}${text ? ` ${text}` : ""}${tag}`;
    }
    case "checkItem":
      return `- [${node.attrs?.checked ? "x" : " "}] ${inlineToMarkdown(node.content, "<br>")}${tag}`;
    default: {
      const custom = blockSerializers[node.type];
      if (custom) return custom(node, ctx);
      if (node.content)
        return node.content
          .map((c) => blockToMarkdown(c, ctx, topLevel))
          .join("\n\n");
      return "";
    }
  }
}

export function toMarkdown(doc: NoteDoc, opts: ToMarkdownOptions = {}): string {
  const ctx: Ctx = { withIds: Boolean(opts.withIds) };
  return (doc.content ?? [])
    .map((node) => blockToMarkdown(node, ctx, true))
    .filter((chunk, i, all) => chunk !== "" || i < all.length - 1)
    .join("\n\n")
    .trim();
}

/** Plain text of one node: inline text joined, child blocks on new lines. */
export function nodeText(node: NoteNode): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "emoji")
    return node.attrs?.name ? `:${node.attrs.name}:` : "";
  if (node.type === "noteLink") return node.attrs?.label ?? "";
  if (node.type === "tag") return node.attrs?.name ? `#${node.attrs.name}` : "";
  if (node.type === "image") return node.attrs?.alt ?? "";
  if (node.type === "fileAttachment") return node.attrs?.name ?? "";
  const children = node.content ?? [];
  if (children.length === 0) return "";
  const inline = children.every(
    (c) =>
      c.type === "text" ||
      c.type === "hardBreak" ||
      c.type === "emoji" ||
      c.type === "noteLink" ||
      c.type === "tag",
  );
  return children.map(nodeText).join(inline ? "" : "\n");
}

export function toPlainText(doc: NoteDoc): string {
  return (doc.content ?? [])
    .map(nodeText)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Removes ` ^id` block tags an AI client may echo back. */
export function stripIdTags(markdown: string): string {
  return markdown
    .replace(/[ \t]+\^[A-Za-z0-9]{6,24}[ \t]*$/gm, "")
    .replace(/^\^[A-Za-z0-9]{6,24}[ \t]*$/gm, "");
}

const flatText = (node: NoteNode) => nodeText(node).replace(/\s+/g, " ").trim();

/** Text of the H1 that opens the note, if its first block is an H1. */
export function leadingHeadingText(doc: NoteDoc): string | undefined {
  const first = doc.content?.[0];
  if (first?.type !== "heading" || Number(first.attrs?.level) !== 1) return;
  return flatText(first) || undefined;
}

/** Text of the first H1 anywhere in the note. */
export function firstHeadingText(doc: NoteDoc): string | undefined {
  let found: string | undefined;
  const visit = (node: NoteNode) => {
    if (found !== undefined) return;
    if (node.type === "heading" && Number(node.attrs?.level) === 1) {
      found = flatText(node) || undefined;
      return;
    }
    node.content?.forEach(visit);
  };
  visit(doc);
  return found;
}

/**
 * Gives every id-bearing block a unique id, keeping the first occurrence of
 * each existing id. Returns a new document; the input is not mutated.
 */
export function assignBlockIds(doc: NoteDoc): NoteDoc {
  const seen = new Set<string>();
  const visit = (node: NoteNode): NoteNode => {
    let next = node;
    if (hasBlockId(node.type)) {
      const id = node.attrs?.id;
      if (typeof id === "string" && id && !seen.has(id)) {
        seen.add(id);
      } else {
        const fresh = generateBlockId();
        seen.add(fresh);
        next = { ...node, attrs: { ...(node.attrs ?? {}), id: fresh } };
      }
    }
    if (!next.content) return next;
    return { ...next, content: next.content.map(visit) };
  };
  return visit(doc) as NoteDoc;
}

/** Deterministic 53-bit string hash (cyrb53), identical on client and server. */
function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * JSON with object keys sorted. Postgres jsonb reorders keys, so a block read
 * back from the database must hash the same as the editor's copy.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export const hashNode = (node: NoteNode) => hashString(stableStringify(node));

/** Hash of each top-level block keyed by its id (blocks without ids skipped). */
export function topLevelHashes(doc: NoteDoc): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of doc.content ?? []) {
    const id = node.attrs?.id;
    if (typeof id === "string" && id) out[id] = hashNode(node);
  }
  return out;
}

let cachedExtensions: ReturnType<typeof buildNoteExtensions> | undefined;
let cachedSchema: Schema | undefined;

export function noteExtensions() {
  cachedExtensions ??= buildNoteExtensions(
    Emoji.configure({ emojis: gitHubEmojis }),
  );
  return cachedExtensions;
}

export function noteSchema(): Schema {
  cachedSchema ??= getSchema(noteExtensions());
  return cachedSchema;
}

/**
 * Validates a document against the note schema and returns it normalized,
 * with every block id present and unique. Throws on structurally invalid
 * content (unknown node types, illegal nesting).
 */
export function normalizeNoteDoc(input: unknown): NoteDoc {
  if (!isNoteDoc(input)) throw new Error("Note content must be a doc node");
  const node = noteSchema().nodeFromJSON(input);
  node.check();
  const json = node.toJSON() as NoteDoc;
  if (!json.content?.length) return assignBlockIds(emptyNoteDoc());
  return assignBlockIds(json);
}

/** Parses stored or pasted HTML into blocks; unknown markup is simplified. */
export function fromHtml(html: string): NoteDoc {
  const trimmed = html.trim();
  if (!trimmed) return assignBlockIds(emptyNoteDoc());
  // Empty imported links have no text node to carry their href in ProseMirror.
  const htmlWithLinkLabels = trimmed.replace(/<a\b[^>]*>\s*<\/a>/gi, (anchor) =>
    sanitizeHtml(anchor, {
      allowedTags: ["a"],
      allowedAttributes: { a: ["href", "title", "target", "rel"] },
      transformTags: {
        a: (tagName, attribs) => ({
          tagName,
          attribs,
          text: attribs.href ?? "",
        }),
      },
    }),
  );
  const json = generateJSON(htmlWithLinkLabels, noteExtensions()) as NoteDoc;
  return normalizeNoteDoc(json);
}

export function fromMarkdown(markdown: string): NoteDoc {
  return fromHtml(normalizeMarkdownToHtml(stripIdTags(markdown)));
}

// The server build of generateHTML serializes through an XML document and
// stamps the XHTML namespace on top-level elements; it is noise in HTML.
const XHTML_NS = / xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g;

export function toHtml(doc: NoteDoc): string {
  return generateHTML(doc, noteExtensions()).replace(XHTML_NS, "");
}

/**
 * Best-effort read of a legacy row: content when present, else the editor's
 * HTML, else the original markdown.
 */
export function contentFromLegacy(doc: {
  content?: unknown;
  html?: string | null;
  markdown?: string | null;
}): NoteDoc {
  if (isNoteDoc(doc.content)) return doc.content;
  if (doc.html?.trim()) return fromHtml(doc.html);
  return fromMarkdown(doc.markdown ?? "");
}

/** The legacy string columns, derived from blocks during the transition. */
export function legacyColumns(doc: NoteDoc) {
  return { html: toHtml(doc), markdown: toMarkdown(doc) };
}
