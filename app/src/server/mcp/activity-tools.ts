import { z } from "zod";
import { describeActivityEvent } from "~/components/activity/activity-format";
import { listTimelineEvents } from "~/server/activity/activity-store";
import { prisma } from "~/server/db";
import type {
  ActionEventItem,
  ActivityTimelineFilter,
} from "~/services/activity/activity.types";
import { MCP_CALL_EVENT_PREFIX } from "./call-log";
import { appLink, limitArg, noteIdArg, parseSince } from "./shared";
import type { ToolRegistrar } from "./tool-registry";

// The Activity page's timeline, read-only: what changed recently, by whom.

export const ACTIVITY_INSTRUCTIONS =
  "activity_query answers 'what changed lately' across the app or for one note, including who did it (via is set for agents). To poll, pass the previous answer's pollSince as since, so no event comes back twice or is missed: a truncated poll holds the oldest new events, so poll again with its pollSince for the rest. Without since, a truncated answer holds the newest events; pass nextCursor for the next older page. Stay quiet when a poll returns nothing new.";

const DOMAINS = [
  "doc",
  "task",
  "research",
  "collection",
  "time_block",
  "event",
  "archive",
  "search",
  "ai",
  "admin",
  "mcp",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export function registerActivityTools(tools: ToolRegistrar): void {
  const { ctx } = tools;

  tools.read(
    "activity_query",
    {
      title: "Query activity",
      description:
        "Activity events, newest first, as one-line summaries with ids. Defaults to the last 24 hours; filter by domain (doc = notes, time_block = time blocks, event = events and places, mcp = connector tool calls with outcome, duration, and the records each changed; left out unless asked for) or by noteId for one note's history. callId groups a tool call with the changes it made. pollSince is the since for the next poll; with since, a truncated answer holds the oldest events after it and pollSince continues from there, otherwise nextCursor pages back.",
      input: {
        since: z
          .string()
          .optional()
          .describe("ISO date or date-time, or pollSince from the last answer"),
        until: z
          .string()
          .optional()
          .describe("ISO date or date-time; only events at or before it"),
        cursor: z
          .string()
          .min(1)
          .optional()
          .describe("nextCursor from a truncated answer: the next older page"),
        domain: z.enum(DOMAINS).optional(),
        noteId: noteIdArg
          .optional()
          .describe("Only events about this note (pair with an early since)"),
        limit: limitArg(200, 50),
      },
    },
    async ({ since, until, cursor, domain, noteId, limit }) => {
      // A truncated poll's pollSince is "<createdAt>~<id>": the last event it
      // returned. A plain date still works.
      const [sinceAt, afterId] = since?.split(POLL_SEP) ?? [];
      const from =
        parseSince(sinceAt, "since") ?? new Date(Date.now() - DAY_MS);
      const to = parseSince(until, "until");
      const take = limit ?? 50;
      // A truncated poll's pollSince names the last event seen. Skip past it
      // in either read direction.
      const after = afterId
        ? { createdAt: from.toISOString(), id: afterId }
        : undefined;
      const filter = {
        after,
        from: from.toISOString(),
        to: to?.toISOString(),
        eventDomain: domain,
        excludeDomains: ["mcp"],
        relatedDocId: noteId,
      };
      // A poll reads forward from since, so pollSince never passes events
      // that did not fit; a browse reads back from now.
      const polling = since !== undefined && !cursor && !until;
      const { events, truncated } = polling
        ? await pollForward(filter, take)
        : await (async () => {
            const page = await listTimelineEvents({ ...filter, cursor, take });
            return { events: page, truncated: page.length === take };
          })();
      const changed = domain === "mcp" ? await changesByCall(events) : null;
      const newest = events[0]?.createdAt;
      return {
        events: events.map((event) => {
          const d = describeActivityEvent(event);
          const href = d.docHref ?? d.href;
          return {
            id: event.id,
            at: event.createdAt,
            type: event.eventType,
            summary: [d.verb, d.docTitle && `“${d.docTitle}”`, d.detail]
              .filter(Boolean)
              .join(" "),
            via: d.via,
            noteId: event.relatedDocId,
            entityId: event.entityId,
            /** Same for a tool call and every change it made. */
            callId: event.requestId ?? null,
            ...(changed ? callDetails(event, changed) : {}),
            appUrl: href ? appLink(ctx, href) : null,
          };
        }),
        from: from.toISOString(),
        until: to?.toISOString() ?? null,
        truncated,
        nextCursor:
          truncated && !polling ? events[events.length - 1]!.id : null,
        // A truncated poll continues after its newest event, even when more
        // share its timestamp; otherwise strictly after the newest event.
        pollSince:
          truncated && polling
            ? `${newest}${POLL_SEP}${events[0]!.id}`
            : newest
              ? new Date(new Date(newest).getTime() + 1).toISOString()
              : (to ?? new Date()).toISOString(),
      };
    },
  );
}

const POLL_SEP = "~";

/**
 * The oldest events after since, newest first. One extra row says whether
 * more follow; the next poll resumes after the last (createdAt, id).
 */
async function pollForward(
  filter: ActivityTimelineFilter,
  take: number,
): Promise<{ events: ActionEventItem[]; truncated: boolean }> {
  const rows = await listTimelineEvents({
    ...filter,
    take: take + 1,
    oldestFirst: true,
  });
  return {
    events: rows.slice(0, take).reverse(),
    truncated: rows.length > take,
  };
}

type Change = { type: string; entityId: string | null; noteId: string | null };

/** The domain events each MCP call caused, keyed by call id. */
async function changesByCall(
  events: ActionEventItem[],
): Promise<Map<string, Change[]>> {
  const callIds = events
    .filter((e) => e.eventType.startsWith(MCP_CALL_EVENT_PREFIX) && e.requestId)
    .map((e) => e.requestId!);
  if (!callIds.length) return new Map();
  const rows = await prisma.actionEvent.findMany({
    where: {
      requestId: { in: callIds },
      NOT: { eventType: { startsWith: MCP_CALL_EVENT_PREFIX } },
    },
    orderBy: { createdAt: "asc" },
    select: {
      requestId: true,
      eventType: true,
      entityId: true,
      relatedDocId: true,
    },
  });
  const byCall = new Map<string, Change[]>();
  for (const row of rows) {
    const list = byCall.get(row.requestId!) ?? [];
    list.push({
      type: row.eventType,
      entityId: row.entityId,
      noteId: row.relatedDocId,
    });
    byCall.set(row.requestId!, list);
  }
  return byCall;
}

const MAX_CHANGES = 10;

/** Outcome, timing, and changed records of one MCP call event. */
function callDetails(event: ActionEventItem, changed: Map<string, Change[]>) {
  if (!event.eventType.startsWith(MCP_CALL_EVENT_PREFIX)) return {};
  const payload = event.payload ?? {};
  const changes = (event.requestId && changed.get(event.requestId)) || [];
  return {
    tool: event.entityId,
    outcome: event.eventType.slice(MCP_CALL_EVENT_PREFIX.length),
    durationMs:
      typeof payload.durationMs === "number" ? payload.durationMs : null,
    code: typeof payload.code === "string" ? payload.code : null,
    changed: changes.slice(0, MAX_CHANGES),
    ...(changes.length > MAX_CHANGES ? { changedTruncated: true } : {}),
  };
}
