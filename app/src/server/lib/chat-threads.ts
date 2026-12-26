import { prisma } from "~/server/db";

export const AI_ERROR_HTML =
  "<p>There was an error generating a response. Please try again.</p>";

/**
 * Ends every LOADING chat thread, with the error message unless the answer is
 * already saved (the restart came before the status write). Run it only before
 * the server starts: then no process can still answer one, so it would spin
 * without end (a restart while the model was answering).
 */
export async function closeOrphanedThreads() {
  const threads = await prisma.chatThread.findMany({
    where: { status: "LOADING" },
    select: {
      id: true,
      messages: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { role: true },
      },
    },
  });
  if (!threads.length) return 0;
  const ids = threads.map((t) => t.id);
  await prisma.$transaction([
    prisma.chatMessage.createMany({
      data: threads
        .filter((t) => t.messages[0]?.role !== "assistant")
        .map((t) => ({
          threadId: t.id,
          role: "assistant" as const,
          contentHtml: AI_ERROR_HTML,
        })),
    }),
    prisma.chatThread.updateMany({
      where: { id: { in: ids } },
      data: { status: "DONE", hasUnread: true, lastMessageAt: new Date() },
    }),
  ]);
  console.info("[chat-threads] closed %d interrupted threads", ids.length);
  return ids.length;
}
