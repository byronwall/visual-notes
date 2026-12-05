import { type Prisma } from "@prisma/client";
import { getRequestEvent } from "solid-js/web";
import { prisma } from "~/server/db";
import { currentEventScope } from "~/server/events/event-scope";
import { isRequestAuthenticated } from "~/server/magic-auth";
import { getMagicUserIdFromRequest } from "~/services/ai/ai-auth";

type ActorType = "magic_user" | "anonymous" | "system" | "chatgpt";
type DocMetricKind = "view" | "edit" | "search_click";

type EventContext = {
  actorId?: string | null;
  actorType?: ActorType;
  sessionId?: string | null;
  requestId?: string | null;
};

export type LogActionEventInput = {
  eventType: string;
  entityType: string;
  entityId?: string | null;
  relatedDocId?: string | null;
  payload?: Prisma.InputJsonValue | null;
  docMetric?: DocMetricKind;
  context?: EventContext;
};

type ResolvedContext = {
  actorId: string | null;
  actorType: ActorType;
  sessionId: string | null;
  requestId: string | null;
};

function startOfUtcDay(input: Date): Date {
  return new Date(
    Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()),
  );
}

function getDocMetricFromEventType(
  eventType: string,
): DocMetricKind | undefined {
  if (eventType === "doc.view") return "view";
  if (eventType === "doc.update") return "edit";
  if (eventType === "search.result.opened") return "search_click";
  return undefined;
}

function activityClassForWindow(
  views30d: number,
  edits30d: number,
): "READ_HEAVY" | "EDIT_HEAVY" | "BALANCED" | "COLD" {
  if (views30d <= 0 && edits30d <= 0) return "COLD";
  if (edits30d >= 2 * Math.max(views30d, 1)) return "EDIT_HEAVY";
  if (views30d >= 2 * Math.max(edits30d, 1)) return "READ_HEAVY";
  return "BALANCED";
}

function resolveContext(context?: EventContext): ResolvedContext {
  if (context?.actorType === "system") {
    return {
      actorId: context.actorId ?? "system",
      actorType: "system",
      sessionId: context.sessionId ?? null,
      requestId: context.requestId ?? null,
    };
  }

  const event = getRequestEvent();
  const request = event?.request;
  const headerRequestId = request?.headers.get("x-request-id") ?? null;
  const resolvedRequestId =
    context?.requestId ?? currentEventScope()?.requestId ?? headerRequestId;

  if (context?.actorId) {
    return {
      actorId: context.actorId,
      actorType: context.actorType ?? "magic_user",
      sessionId: context.sessionId ?? null,
      requestId: resolvedRequestId,
    };
  }

  if (request && isRequestAuthenticated(request)) {
    return {
      actorId: getMagicUserIdFromRequest(request),
      actorType: "magic_user",
      sessionId: context?.sessionId ?? null,
      requestId: resolvedRequestId,
    };
  }

  return {
    actorId: context?.actorId ?? null,
    actorType: context?.actorType ?? "anonymous",
    sessionId: context?.sessionId ?? null,
    requestId: resolvedRequestId,
  };
}

async function recomputeSnapshot(
  tx: Prisma.TransactionClient,
  docId: string,
  now: Date,
) {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const dailyRows = await tx.docActivityDaily.findMany({
    where: {
      docId,
      date: { gte: startOfUtcDay(since) },
    },
    select: {
      viewCount: true,
      editCount: true,
      searchClickCount: true,
    },
  });

  const views30d = dailyRows.reduce((acc, row) => acc + row.viewCount, 0);
  const edits30d = dailyRows.reduce((acc, row) => acc + row.editCount, 0);
  const searchClicks30d = dailyRows.reduce(
    (acc, row) => acc + row.searchClickCount,
    0,
  );

  const [lastViewed, lastEdited, lastSearchClick] = await Promise.all([
    tx.actionEvent.findFirst({
      where: { relatedDocId: docId, eventType: "doc.view" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    tx.actionEvent.findFirst({
      where: { relatedDocId: docId, eventType: "doc.update" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    tx.actionEvent.findFirst({
      where: { relatedDocId: docId, eventType: "search.result.opened" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const lastInteractedAt = [lastViewed, lastEdited, lastSearchClick]
    .map((row) => row?.createdAt ?? null)
    .filter((value): value is Date => Boolean(value))
    .sort((a, b) => b.getTime() - a.getTime())[0];

  await tx.docActivitySnapshot.upsert({
    where: { docId },
    update: {
      views30d,
      edits30d,
      searchClicks30d,
      lastViewedAt: lastViewed?.createdAt ?? null,
      lastEditedAt: lastEdited?.createdAt ?? null,
      lastInteractedAt: lastInteractedAt ?? null,
      activityClass: activityClassForWindow(views30d, edits30d),
    },
    create: {
      docId,
      views30d,
      edits30d,
      searchClicks30d,
      lastViewedAt: lastViewed?.createdAt ?? null,
      lastEditedAt: lastEdited?.createdAt ?? null,
      lastInteractedAt: lastInteractedAt ?? null,
      activityClass: activityClassForWindow(views30d, edits30d),
    },
  });
}

/** Adds the scope's agent name to object payloads that do not name one. */
function withScopeAgent(
  payload: LogActionEventInput["payload"],
): LogActionEventInput["payload"] {
  const agent = currentEventScope()?.agent;
  if (!agent) return payload;
  if (payload == null) return { agent };
  if (typeof payload !== "object" || Array.isArray(payload)) return payload;
  return "agent" in payload ? payload : { ...payload, agent };
}

function docMetricOf(input: LogActionEventInput) {
  if (!input.relatedDocId) return undefined;
  return input.docMetric ?? getDocMetricFromEventType(input.eventType);
}

function eventRow(input: LogActionEventInput) {
  const context = resolveContext(input.context);
  return {
    eventType: input.eventType,
    actorId: context.actorId,
    actorType: context.actorType,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    relatedDocId: input.relatedDocId ?? null,
    sessionId: context.sessionId,
    requestId: context.requestId,
    payload: withScopeAgent(input.payload) ?? undefined,
  };
}

/**
 * Logs many events. Events that count toward a note's activity go through
 * `logActionEvent` one at a time, since each holds a transaction; the rest
 * are one insert. If that insert fails (say one relatedDocId is gone), its
 * events go one at a time too, so the valid ones still land.
 */
export async function logActionEvents(
  inputs: LogActionEventInput[],
): Promise<void> {
  const single = inputs.filter(docMetricOf);
  const plain = inputs.filter((input) => !docMetricOf(input));
  if (plain.length) {
    try {
      await prisma.actionEvent.createMany({ data: plain.map(eventRow) });
    } catch (error) {
      console.warn("[action-events] batch write failed, writing one by one", {
        eventTypes: [...new Set(plain.map((input) => input.eventType))],
        count: plain.length,
        error,
      });
      single.push(...plain);
    }
  }
  for (const input of single) {
    await logActionEvent(input);
  }
}

export async function logActionEvent(
  input: LogActionEventInput,
): Promise<void> {
  const now = new Date();
  const docMetric = docMetricOf(input);

  try {
    await prisma.$transaction(async (tx) => {
      await tx.actionEvent.create({ data: eventRow(input) });

      if (!docMetric || !input.relatedDocId) return;
      const date = startOfUtcDay(now);
      const increments =
        docMetric === "view"
          ? { viewCount: 1 }
          : docMetric === "edit"
            ? { editCount: 1 }
            : { searchClickCount: 1 };

      await tx.docActivityDaily.upsert({
        where: {
          docId_date: {
            docId: input.relatedDocId,
            date,
          },
        },
        update: increments,
        create: {
          docId: input.relatedDocId,
          date,
          ...increments,
        },
      });

      await recomputeSnapshot(tx, input.relatedDocId, now);
    });
  } catch (error) {
    console.error("[action-events] write failed", {
      eventType: input.eventType,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      relatedDocId: input.relatedDocId ?? null,
      error,
    });
  }
}

export function lengthDeltaBucket(
  beforeLength: number,
  afterLength: number,
): string {
  const delta = afterLength - beforeLength;
  if (delta <= -500) return "down_500_plus";
  if (delta < -100) return "down_100_499";
  if (delta < 0) return "down_1_99";
  if (delta === 0) return "flat";
  if (delta < 100) return "up_1_99";
  if (delta < 500) return "up_100_499";
  return "up_500_plus";
}

export async function logDocView(
  docId: string,
  payload?: Prisma.InputJsonValue,
) {
  await logActionEvent({
    eventType: "doc.view",
    entityType: "doc",
    entityId: docId,
    relatedDocId: docId,
    payload,
    docMetric: "view",
  });
}

export async function logDocUpdate(
  docId: string,
  fieldsChanged: string[],
  payload?: Prisma.InputJsonValue,
) {
  await logActionEvent({
    eventType: "doc.update",
    entityType: "doc",
    entityId: docId,
    relatedDocId: docId,
    payload: {
      fieldsChanged,
      ...(payload && typeof payload === "object" && !Array.isArray(payload)
        ? payload
        : {}),
    } as Prisma.InputJsonValue,
    docMetric: "edit",
  });
}
