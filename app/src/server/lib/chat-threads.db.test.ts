import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  testDatabaseEnabled as enabled,
  testDatabaseUrl as url,
} from "~/test/database";

const { client } = vi.hoisted(() => ({
  client: { current: null as PrismaClient | null },
}));
vi.mock("~/server/db", () => ({
  get prisma() {
    return client.current;
  },
}));

const { closeOrphanedThreads } = await import("./chat-threads");

describe.skipIf(!enabled)("closeOrphanedThreads (database)", () => {
  client.current = enabled
    ? new PrismaClient({ datasources: { db: { url } } })
    : null;
  const prisma = () => client.current!;
  const userId = `orphan-test-${Date.now()}`;

  afterAll(async () => {
    if (!client.current) return;
    await prisma().chatThread.deleteMany({ where: { userId } });
    await prisma().$disconnect();
  });

  it("ends a LOADING thread with one error answer", async () => {
    const { id } = await prisma().chatThread.create({
      data: { userId, noteId: "n", title: "t", status: "LOADING" },
    });

    const answered = await prisma().chatThread.create({
      data: {
        userId,
        noteId: "n",
        title: "t",
        status: "LOADING",
        messages: { create: { role: "assistant", contentHtml: "<p>ok</p>" } },
      },
      include: { messages: true },
    });

    await closeOrphanedThreads();
    await closeOrphanedThreads();

    const thread = await prisma().chatThread.findUniqueOrThrow({
      where: { id },
      include: { messages: true },
    });
    expect(thread.status).toBe("DONE");
    expect(thread.messages.map((m) => m.role)).toEqual(["assistant"]);
    const kept = await prisma().chatThread.findUniqueOrThrow({
      where: { id: answered.id },
      include: { messages: true },
    });
    expect(kept.status).toBe("DONE");
    expect(kept.messages).toEqual(answered.messages);
  });
});
