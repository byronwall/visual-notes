import { action } from "@solidjs/router";
import { prisma } from "~/server/db";
import { logActionEvent, logDocView } from "~/server/events/action-events";

export const logDocViewEvent = action(async (docId: string) => {
  "use server";
  if (!docId) return { ok: false };
  await logDocView(docId, { source: "doc_route" });
  return { ok: true };
}, "activity-log-doc-view");

export const logSearchResultOpened = action(
  async (payload: {
    docId: string;
    queryLength: number;
    tokenCount: number;
    queryPreview?: string;
  }) => {
    "use server";
    if (!payload.docId) return { ok: false };
    const doc = await prisma.doc.findUnique({
      where: { id: payload.docId },
      select: { title: true },
    });
    await logActionEvent({
      eventType: "search.result.opened",
      entityType: "doc",
      entityId: payload.docId,
      relatedDocId: payload.docId,
      docMetric: "search_click",
      payload: {
        docTitle: doc?.title ?? null,
        queryPreview: payload.queryPreview?.slice(0, 120) ?? null,
        queryLength: payload.queryLength,
        tokenCount: payload.tokenCount,
      },
    });
    return { ok: true };
  },
  "activity-log-search-result-opened"
);
