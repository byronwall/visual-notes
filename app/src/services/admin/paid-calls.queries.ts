import { query } from "@solidjs/router";
import { prisma } from "~/server/db";

const PAID_CALL_LIMIT = 100;

export const fetchPaidCalls = query(async () => {
  "use server";
  const rows = await prisma.llmRequest.findMany({
    orderBy: { createdAt: "desc" },
    take: PAID_CALL_LIMIT,
    select: {
      id: true,
      createdAt: true,
      model: true,
      status: true,
      totalTokens: true,
      trigger: true,
      noteId: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));
}, "admin-paid-calls");
