import type { Prisma } from "@prisma/client";
import { query } from "@solidjs/router";
import { prisma } from "~/server/db";
import { logActionEvent } from "~/server/events/action-events";
import type { DocsFilters, ServerSearchItem, SortMode } from "./docs.types";
import { docsWhereFromFilters } from "./docs.queries.shared";

const docSelect = {
  id: true,
  title: true,
  updatedAt: true,
  path: true,
  share: { select: { slug: true, shareUrl: true } },
  collection: { select: { id: true, name: true, icon: true, deletedAt: true } },
} as const;

type DocRow = Prisma.DocGetPayload<{ select: typeof docSelect }>;

/** One query word, with its possible singulars when it looks like a plural. */
type Word = { term: string; singulars: string[] };

/** These end in `s` but are not the plural of the word left without it. */
const NOT_PLURAL = new Set(["news", "series", "species", "goods", "means"]);

type RankedHit = {
  item: ServerSearchItem;
  score: number;
  /** Indexes of the query words that the note holds in any form. */
  wordHits: Set<number>;
  /** The same, counting only words that the note holds as typed. */
  typedHits: Set<number>;
  hasExactTerm: boolean;
};

type Snapshot = {
  views30d: number;
  edits30d: number;
  searchClicks30d: number;
  lastInteractedAt: Date | null;
};

type Ranked = {
  item: ServerSearchItem;
  /** Every query word is in the note as typed. */
  typed: boolean;
  blendedScore: number;
  views30d: number;
  edits30d: number;
  lastInteractedAt: number;
};

export const searchDocs = query(
  async (
    q: DocsFilters & { q: string; sortMode?: SortMode; take?: number },
  ): Promise<ServerSearchItem[]> => {
    "use server";
    const startMs = Date.now();
    const term = (q.q || "").trim();
    if (!term) return [];

    const termLower = term.toLowerCase();
    const words = tokenizeQuery(termLower);
    const typedTerms = words.map((word) => word.term);
    const terms = [...new Set(words.flatMap(formsOf))];
    const hasMultiTermQuery = words.length > 1;

    const take = Math.max(1, Math.min(200, q.take ?? 50));
    const docFilters = docsWhereFromFilters(q);

    const titlePathTake = Math.min(Math.max(take * 4, 120), 800);
    const titlePathDocs = await prisma.doc.findMany({
      where: { ...docFilters, OR: titlePathMatch(term, typedTerms) },
      select: docSelect,
      orderBy: [{ updatedAt: "desc" }],
      take: titlePathTake,
    });
    const afterTitlePathMs = Date.now();

    const hitsMap = new Map<string, RankedHit>();
    for (const d of titlePathDocs) {
      hitsMap.set(d.id, titlePathHit(d, termLower, words));
    }

    // Plain text pages stay small without the HTML, JSON, and image payloads.
    const bodyPageSize = 1000;
    let bodyMatchesLoaded = 0;
    let bodyBytesLoaded = 0;
    let bodyPages = 0;
    let cursorId: string | undefined;
    const bodyMatch = bodyTextMatch(termLower, terms);
    while (true) {
      const docs = await prisma.doc.findMany({
        where: {
          AND: [docFilters, bodyMatch],
          ...(cursorId ? { id: { gt: cursorId } } : {}),
        },
        select: { ...docSelect, searchText: true, audioText: true },
        orderBy: { id: "asc" },
        take: bodyPageSize,
      });
      if (!docs.length) break;
      bodyPages += 1;

      for (const d of docs) {
        bodyMatchesLoaded += 1;
        const text = [d.searchText, d.audioText].filter(Boolean).join("\n\n");
        bodyBytesLoaded += Buffer.byteLength(text, "utf8");
        addBodyHit(hitsMap, d, text, termLower, words);
      }

      cursorId = docs[docs.length - 1]?.id;
      if (docs.length < bodyPageSize) break;
    }
    const afterBodyScanMs = Date.now();

    // `visual-notes canvas` must find "Canvas for Visual Notes", and `trips`
    // a title with "Trip". Separate lookups, so these cannot push typed
    // matches out of their limit. `coversWords` then checks each word.
    const others = [];
    if (typedTerms.some((t) => partsOf(t).length > 1)) {
      others.push(partsMatch(typedTerms));
    }
    if (words.some((word) => word.singulars.length)) {
      others.push(eitherFormMatch(words));
    }
    for (const match of others) {
      const otherDocs = await prisma.doc.findMany({
        where: { AND: [docFilters, match] },
        select: docSelect,
        orderBy: [{ updatedAt: "desc" }],
        take: titlePathTake,
      });
      for (const d of otherDocs) {
        if (!hitsMap.has(d.id)) {
          hitsMap.set(d.id, titlePathHit(d, termLower, words));
        }
      }
    }

    const docIds = Array.from(hitsMap.keys());
    const snapshots = docIds.length
      ? await prisma.docActivitySnapshot.findMany({
          where: { docId: { in: docIds } },
          select: {
            docId: true,
            views30d: true,
            edits30d: true,
            searchClicks30d: true,
            lastInteractedAt: true,
          },
        })
      : [];
    const snapshotByDocId = new Map(snapshots.map((s) => [s.docId, s]));
    const nowMs = Date.now();
    const sortMode = q.sortMode ?? "relevance";

    let droppedByTokenCoverage = 0;
    const ranked: Ranked[] = [];
    for (const hit of hitsMap.values()) {
      if (!coversWords(hit, words)) {
        droppedByTokenCoverage += 1;
        continue;
      }
      const typed = hit.hasExactTerm || hit.typedHits.size >= words.length;
      ranked.push({
        ...rankHit(hit, snapshotByDocId.get(hit.item.id), nowMs),
        typed,
      });
    }
    // By relevance, a note that has the words as typed comes before one that
    // only has a singular.
    const typedFirst = sortMode === "relevance" ? 1 : 0;
    const items = ranked
      .sort(
        (a, b) =>
          typedFirst * (Number(b.typed) - Number(a.typed)) ||
          sortValue(b, sortMode) - sortValue(a, sortMode) ||
          Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt),
      )
      .slice(0, take)
      .map((x) => x.item);

    await logActionEvent({
      eventType: "search.query.executed",
      entityType: "search",
      payload: {
        queryPreview: term.slice(0, 120),
        queryLength: term.length,
        tokenCount: terms.length,
        resultCount: items.length,
        filtersHash: JSON.stringify({
          pathPrefix: q.pathPrefix ?? "",
          pathBlankOnly: Boolean(q.pathBlankOnly),
          metaKey: q.metaKey ?? "",
          source: q.source ?? "",
          activityClass: q.activityClass ?? "",
        }).length,
      },
    });
    console.info("[docs.search] query processed", {
      msTotal: Date.now() - startMs,
      msTitlePath: afterTitlePathMs - startMs,
      msBodyScan: afterBodyScanMs - afterTitlePathMs,
      take,
      term,
      terms,
      hasMultiTermQuery,
      titlePathTake,
      titlePathCount: titlePathDocs.length,
      titlePathCapped: titlePathDocs.length >= titlePathTake,
      bodyPageSize,
      bodyPages,
      bodyMatchesLoaded,
      bodyBytesLoaded,
      hitsBeforeCoverageFilter: hitsMap.size,
      droppedByTokenCoverage,
      resultCount: items.length,
      sortMode,
      topResultsPreview: items.slice(0, 5).map((item) => ({
        id: item.id,
        title: item.title,
      })),
    });
    return items;
  },
  "docs-index-search",
);

function titleOrPath(value: string) {
  const contains = {
    contains: escapeContains(value),
    mode: "insensitive" as const,
  };
  return [{ title: contains }, { path: contains }];
}

/** A word's parts between `-`, `_` and `.`; a word of separators only is one. */
function partsOf(term: string): string[] {
  const parts = normalizeForContains(term).split(" ").filter(Boolean);
  return parts.length ? parts : [term];
}

/** Title or path holds every part of every word, in any order. */
function partsMatch(terms: string[]) {
  return {
    AND: terms.flatMap(partsOf).map((part) => ({ OR: titleOrPath(part) })),
  };
}

/** Title or path holds every part of one form of every word, in any order. */
function eitherFormMatch(words: Word[]) {
  const form = (value: string) => ({
    AND: partsOf(value).map((part) => ({ OR: titleOrPath(part) })),
  });
  return { AND: words.map((word) => ({ OR: formsOf(word).map(form) })) };
}

/** One word of a query matches title or path; several words match each. */
function titlePathMatch(term: string, terms: string[]) {
  if (terms.length > 1) {
    return [
      ...titleOrPath(term),
      { AND: terms.map((token) => ({ OR: titleOrPath(token) })) },
    ];
  }
  return [...titleOrPath(term), ...terms.flatMap(titleOrPath)];
}

/** Recording transcripts (`audioText`) count as body text. */
function bodyTextMatch(termLower: string, terms: string[]) {
  const values = [...new Set([termLower, ...terms])];
  return {
    OR: values.flatMap((value) => {
      const contains = {
        contains: escapeContains(value),
        mode: "insensitive" as const,
      };
      return [{ searchText: contains }, { audioText: contains }];
    }),
  };
}

function titlePathHit(
  d: DocRow,
  termLower: string,
  words: Word[],
): RankedHit {
  const terms = [...new Set(words.flatMap(formsOf))];
  const title = d.title ?? "";
  const path = d.path ?? "";
  const c = d.collection;
  return {
    item: {
      id: d.id,
      title: d.title,
      createdAt: d.updatedAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      path: d.path,
      snippet: undefined,
      collection:
        c && !c.deletedAt ? { id: c.id, name: c.name, icon: c.icon } : null,
      share: d.share
        ? { slug: d.share.slug, shareUrl: d.share.shareUrl }
        : null,
    },
    score: scoreTitleAndPath({ title, path, termLower, terms }),
    // Field by field: a word must not span the title's end and the path.
    ...collectWordHits([title, path], words),
    hasExactTerm: includesNormalized(title, termLower),
  };
}

/** Adds a body match to the note's hit, or starts a hit for the note. */
function addBodyHit(
  hits: Map<string, RankedHit>,
  d: DocRow,
  text: string,
  termLower: string,
  words: Word[],
): void {
  const terms = [...new Set(words.flatMap(formsOf))];
  const bodyScore = scoreBodyText(text, termLower, terms);
  if (bodyScore <= 0) return;

  let hit = hits.get(d.id);
  if (!hit) {
    hit = titlePathHit(d, termLower, words);
    hits.set(d.id, hit);
  }
  hit.item.snippet ||= buildSnippet(text, termLower, terms);
  hit.score += bodyScore;
  const body = collectWordHits([text], words);
  for (const index of body.wordHits) hit.wordHits.add(index);
  for (const index of body.typedHits) hit.typedHits.add(index);
  hit.hasExactTerm ||= includesNormalized(text, termLower);
}

/** A hit needs the whole phrase, or every word in one of its forms. */
function coversWords(hit: RankedHit, words: Word[]): boolean {
  return hit.hasExactTerm || hit.wordHits.size >= words.length;
}

/** Text score blended with recent views, edits, search clicks and activity. */
function rankHit(
  hit: RankedHit,
  snapshot: Snapshot | undefined,
  nowMs: number,
): Omit<Ranked, "typed"> {
  const views30d = snapshot?.views30d ?? 0;
  const edits30d = snapshot?.edits30d ?? 0;
  const lastInteractedAt = snapshot?.lastInteractedAt?.getTime() ?? 0;
  const viewsBoost = Math.min(140, Math.log1p(views30d) * 28);
  const editsBoost = Math.min(150, Math.log1p(edits30d) * 35);
  const intentBoost = Math.min(
    90,
    Math.log1p(snapshot?.searchClicks30d ?? 0) * 24,
  );
  const recencyBoost = snapshot?.lastInteractedAt
    ? Math.max(
        0,
        120 - Math.floor((nowMs - lastInteractedAt) / (12 * 60 * 60 * 1000)),
      )
    : 0;
  const blendedScore =
    hit.score * 1.35 +
    recencyBoost * 0.65 +
    viewsBoost * 0.55 +
    editsBoost * 0.65 +
    intentBoost * 0.5;
  return { item: hit.item, blendedScore, views30d, edits30d, lastInteractedAt };
}

function sortValue(r: Ranked, sortMode: SortMode): number {
  if (sortMode === "most_viewed_30d") return r.views30d;
  if (sortMode === "most_edited_30d") return r.edits30d;
  if (sortMode === "recent_activity") return r.lastInteractedAt;
  return r.blendedScore;
}

function escapeContains(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function tokenizeQuery(termLower: string): Word[] {
  const raw = termLower
    .split(/\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2)
    .slice(0, 8);
  return [...new Set(raw)].map((term) => {
    // `canvas`, `status`, `analysis` and `class` end in `s` but are singular.
    const plural =
      term.length >= 4 && /[^aisu]s$/.test(term) && !NOT_PLURAL.has(term);
    return { term, singulars: plural ? singularsOf(term) : [] };
  });
}

/**
 * The ending alone cannot tell `stories` from `movies`, or `boxes` from
 * `caches`, so keep both readings. The wrong one is not a word, and a singular
 * counts only as a whole word.
 */
function singularsOf(plural: string): string[] {
  const singulars = [plural.slice(0, -1)];
  if (plural.length >= 5 && plural.endsWith("ies"))
    singulars.push(`${plural.slice(0, -3)}y`);
  else if (/(ss|sh|ch|x)es$/.test(plural)) singulars.push(plural.slice(0, -2));
  return singulars;
}

function formsOf({ term, singulars }: Word): string[] {
  return [term, ...singulars];
}

function scoreTitleAndPath(input: {
  title: string;
  path: string;
  termLower: string;
  terms: string[];
}): number {
  const titleLower = input.title.toLowerCase();
  const pathLower = input.path.toLowerCase();
  let score = 0;

  if (titleLower === input.termLower) score += 450;
  if (pathLower === input.termLower) score += 420;
  if (titleLower.includes(input.termLower)) score += 260;
  if (pathLower.includes(input.termLower)) score += 210;
  if (titleLower.startsWith(input.termLower)) score += 80;
  if (pathLower.startsWith(input.termLower)) score += 95;
  if (includesNormalized(input.title, input.termLower)) score += 75;
  if (includesNormalized(input.path, input.termLower)) score += 45;

  for (const token of input.terms) {
    if (titleLower.includes(token)) score += 86;
    if (pathLower.includes(token)) score += 70;
    if (titleLower.startsWith(token)) score += 28;
    if (pathLower.startsWith(token)) score += 30;
    const segmentHit = pathLower
      .split("/")
      .some((segment) => segment === token);
    if (segmentHit) score += 35;
    if (includesNormalized(input.title, token)) score += 40;
    if (includesNormalized(input.path, token)) score += 24;
  }

  return score;
}

function scoreBodyText(
  text: string,
  termLower: string,
  terms: string[],
): number {
  const lower = text.toLowerCase();
  let score = 0;

  const fullIdx = lower.indexOf(termLower);
  if (fullIdx >= 0) {
    score += 140;
    score += Math.max(0, 35 - Math.floor(fullIdx / 80));
  }

  for (const token of terms) {
    const idx = lower.indexOf(token);
    if (idx >= 0) {
      score += 22;
      score += Math.max(0, 8 - Math.floor(idx / 120));
    }
  }

  return score;
}

function buildSnippet(
  text: string,
  qLower: string,
  terms: string[],
): string | undefined {
  const lower = text.toLowerCase();
  let idx = lower.indexOf(qLower);
  let matchLength = qLower.length;

  if (idx < 0) {
    for (const token of terms) {
      idx = lower.indexOf(token);
      if (idx >= 0) {
        matchLength = token.length;
        break;
      }
    }
  }

  if (idx < 0) return undefined;

  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + matchLength + 60);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < text.length ? "..." : "";
  return prefix + text.slice(start, end) + suffix;
}

function includesNormalized(text: string, needleLower: string): boolean {
  if (!text || !needleLower) return false;
  const normalizedText = normalizeForContains(text);
  const normalizedNeedle = normalizeForContains(needleLower);
  return normalizedText.includes(normalizedNeedle);
}

function normalizeForContains(value: string): string {
  return value
    .toLowerCase()
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function collectWordHits(fields: string[], words: Word[]) {
  const wordHits = new Set<number>();
  const typedHits = new Set<number>();
  for (const text of fields) {
    const normalized = normalizeForContains(text);
    // Tokens keep their `-`, `_` and `.`; compare them in the text's form.
    const literal = text.toLowerCase();
    words.forEach(({ term, singulars }, index) => {
      // A token of separators only (`--`) normalizes to nothing: match it as typed.
      const needle = normalizeForContains(term);
      if (needle ? normalized.includes(needle) : literal.includes(term)) {
        wordHits.add(index);
        typedHits.add(index);
      } else if (singulars.some((word) => includesWord(normalized, word))) {
        wordHits.add(index);
      }
    });
  }
  return { wordHits, typedHits };
}

/** A singular counts only as a whole word: `trip`, not `triple`. */
function includesWord(normalizedText: string, word: string): boolean {
  const needle = normalizeForContains(word).replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  const edge = "[^\\p{L}\\p{N}]";
  return new RegExp(`(^|${edge})${needle}($|${edge})`, "u").test(normalizedText);
}
