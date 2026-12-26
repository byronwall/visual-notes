import { prisma } from "~/server/db";
import { searchArchivedPages } from "~/server/archive/archive-store";
import { queryTasks } from "~/server/tasks/task-store";
import { listPeople } from "~/server/people/person-store";
import { archivePageUrl } from "./archive-tools";
import { appLink, noteRef, taskAppUrl, type ConnectorContext } from "./shared";

// The other kinds `search` can include beside notes, each matched by plain
// words (case-insensitive) and returned as its own labeled group.

export const SEARCH_KINDS = [
  "research",
  "tasks",
  "pathways",
  "archive",
  "people",
] as const;
type SearchKind = (typeof SEARCH_KINDS)[number];

async function searchResearchCards(
  ctx: ConnectorContext,
  text: string,
  limit: number,
) {
  const contains = { contains: text, mode: "insensitive" as const };
  const cards = await prisma.researchCard.findMany({
    where: {
      hiddenAt: null,
      OR: [
        { title: contains },
        { body: contains },
        { snippet: contains },
        { url: contains },
      ],
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: {
      id: true,
      type: true,
      title: true,
      state: true,
      url: true,
      snippet: true,
      body: true,
      topic: {
        select: { id: true, slug: true, title: true, archivedAt: true },
      },
    },
  });
  return cards.map((card) => ({
    id: card.id,
    type: card.type,
    title: card.title,
    state: card.state,
    snippet: (card.snippet || card.body).slice(0, 240) || null,
    url: card.url,
    topic: {
      id: card.topic.id,
      title: card.topic.title,
      archived: Boolean(card.topic.archivedAt),
    },
    appUrl: appLink(ctx, `/research/${card.topic.slug}`),
  }));
}

async function searchTasks(ctx: ConnectorContext, text: string, limit: number) {
  const rows = await queryTasks({ text, limit });
  return rows.map((task) => ({
    id: task.id,
    appUrl: taskAppUrl(ctx, task.id),
    title: task.title,
    status: task.status,
    labels: task.tags,
    dueDate: task.dueDate ? task.dueDate.toISOString().slice(0, 10) : null,
    note: noteRef(ctx, task.sourceDocId, task.sourceDoc?.title),
  }));
}

/** Decision maps by title words, or by exact id. */
async function searchPathways(
  ctx: ConnectorContext,
  text: string,
  limit: number,
) {
  const maps = await prisma.pathway.findMany({
    where: {
      archivedAt: null,
      OR: [{ id: text }, { title: { contains: text, mode: "insensitive" } }],
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: { id: true, title: true, updatedAt: true },
  });
  return maps.map((m) => ({
    id: m.id,
    title: m.title,
    updatedAt: m.updatedAt.toISOString(),
    appUrl: appLink(ctx, `/pathways/${m.id}`),
  }));
}

async function searchArchive(
  ctx: ConnectorContext,
  text: string,
  limit: number,
) {
  const pages = await searchArchivedPages({ text, limit });
  return pages.map((page) => ({
    ...page,
    appUrl: archivePageUrl(ctx, page.id),
  }));
}

/** People by name, alias, contact, fact, encounter, or role; read one with people_get. */
async function searchPeople(
  ctx: ConnectorContext,
  text: string,
  limit: number,
) {
  const { people } = await listPeople({ search: text, limit });
  return people.map((p) => ({
    id: p.id,
    displayName: p.displayName,
    currentRole: p.currentRole,
    lastContactOn: p.lastContactOn,
    matchedIn: p.matchedIn,
    appUrl: appLink(ctx, `/people/${p.id}`),
  }));
}

/** One group per requested kind, keyed by kind. */
export async function searchOtherKinds(
  ctx: ConnectorContext,
  input: { query: string; include: SearchKind[]; limit: number },
): Promise<Partial<Record<SearchKind, unknown[]>>> {
  const text = input.query.trim();
  const run: Record<SearchKind, () => Promise<unknown[]>> = {
    research: () => searchResearchCards(ctx, text, input.limit),
    tasks: () => searchTasks(ctx, text, input.limit),
    pathways: () => searchPathways(ctx, text, input.limit),
    archive: () => searchArchive(ctx, text, input.limit),
    people: () => searchPeople(ctx, text, input.limit),
  };
  const kinds = Array.from(new Set(input.include));
  const groups = await Promise.all(kinds.map((kind) => run[kind]()));
  return Object.fromEntries(kinds.map((kind, i) => [kind, groups[i]]));
}
