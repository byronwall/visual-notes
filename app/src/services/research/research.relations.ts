import type {
  ResearchCard,
  ResearchLink,
  ResearchTopicGraph,
} from "./research.types";

// What cards say about each other, from came-from parents and typed links.
// Came-from children imply a relationship by role: a finding under a
// question answers it, a card under a task is its result, a source under a
// finding backs it. Typed links say the same thing across branches.

type Graph = Pick<ResearchTopicGraph, "cards" | "links">;

const EVIDENCE_HOLDERS = new Set<ResearchCard["type"]>([
  "finding",
  "option",
  "criterion",
]);
const WORK_ITEMS = new Set<ResearchCard["type"]>(["question", "task"]);

export type TopicRelations = {
  /** Question (or finding) id → cards that answer or detail it, in card order. */
  answers: Map<string, ResearchCard[]>;
  /** Task id → cards it produced. */
  results: Map<string, ResearchCard[]>;
  /** Option id → open-or-closed questions/tasks that block or bear on it. */
  blockers: Map<
    string,
    { card: ResearchCard; kind: "blocks" | "relates_to" }[]
  >;
  /** Finding/option id → sources that back it. */
  citations: Map<string, ResearchCard[]>;
  /** Source ids that back at least one card (drawn as citations, not cards). */
  citedSources: Set<string>;
  /** Card ids that sit nested under another card on the board. */
  nested: Set<string>;
};

const push = <V>(map: Map<string, V[]>, key: string, value: V) => {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else map.set(key, [value]);
};

/** Card order everywhere: sortOrder, then creation. */
export const byCardOrder = (a: ResearchCard, b: ResearchCard) =>
  a.sortOrder - b.sortOrder ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.id.localeCompare(b.id);

type Relation = "cite" | "answer" | "result" | "blocker";

/** What a card says about the card it came from, if anything. */
const parentRelation = (
  card: ResearchCard,
  parent: ResearchCard,
): Relation | null => {
  if (card.type === "summary") return null;
  if (card.type === "source" && EVIDENCE_HOLDERS.has(parent.type))
    return "cite";
  // A finding under a finding is a detail of that answer, nested one level deeper.
  if (
    (parent.type === "question" || parent.type === "finding") &&
    (card.type === "finding" || card.type === "source")
  )
    return "answer";
  if (
    parent.type === "task" &&
    !WORK_ITEMS.has(card.type) &&
    card.type !== "option"
  )
    return "result";
  return null;
};

/** What a typed link says about `x` toward `y`, read in that one direction. */
const linkRelation = (
  x: ResearchCard,
  y: ResearchCard,
  kind: string,
): Relation | null => {
  if (
    x.type === "source" &&
    EVIDENCE_HOLDERS.has(y.type) &&
    (kind === "supports" || kind === "relates_to")
  )
    return "cite";
  if (kind === "answers" && !WORK_ITEMS.has(x.type)) {
    if (y.type === "question") return "answer";
    if (y.type === "task") return "result";
  }
  if (
    x.type === "option" &&
    WORK_ITEMS.has(y.type) &&
    (kind === "blocks" || kind === "relates_to")
  )
    return "blocker";
  return null;
};

export const buildRelations = (graph: Graph): TopicRelations => {
  const byId = new Map(graph.cards.map((card) => [card.id, card]));
  const answers = new Map<string, ResearchCard[]>();
  const results = new Map<string, ResearchCard[]>();
  const blockers = new Map<
    string,
    { card: ResearchCard; kind: "blocks" | "relates_to" }[]
  >();
  const citations = new Map<string, ResearchCard[]>();
  const nested = new Set<string>();
  const lists = { cite: citations, answer: answers, result: results };

  // `card` cites, answers, or results from `holder`; an option is blocked by
  // `holder`, and "blocks" wins over "relates_to" when both links exist.
  const relate = (
    relation: Relation,
    card: ResearchCard,
    holder: ResearchCard,
    kind: string,
  ) => {
    if (relation !== "blocker") {
      push(lists[relation], holder.id, card);
      nested.add(card.id);
      return;
    }
    const list = blockers.get(card.id) ?? [];
    const existing = list.find((entry) => entry.card.id === holder.id);
    if (existing)
      existing.kind =
        existing.kind === "blocks" || kind === "blocks"
          ? "blocks"
          : "relates_to";
    else
      list.push({
        card: holder,
        kind: kind === "blocks" ? "blocks" : "relates_to",
      });
    blockers.set(card.id, list);
  };

  for (const card of graph.cards) {
    const parent = card.parentId ? byId.get(card.parentId) : undefined;
    const relation = parent && parentRelation(card, parent);
    if (relation) relate(relation, card, parent, "");
  }

  for (const link of graph.links as ResearchLink[]) {
    const a = byId.get(link.fromId);
    const b = byId.get(link.toId);
    if (!a || !b) continue;
    // Links are read both ways: the agent may write either end first.
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const relation = linkRelation(x, y, link.kind);
      if (relation) relate(relation, x, y, link.kind);
    }
  }

  for (const list of [
    ...answers.values(),
    ...results.values(),
    ...citations.values(),
  ])
    list.sort(byCardOrder);
  for (const list of blockers.values())
    list.sort((p, q) => byCardOrder(p.card, q.card));
  const citedSources = new Set(
    [...citations.values()].flat().map((card) => card.id),
  );
  return { answers, results, blockers, citations, citedSources, nested };
};
