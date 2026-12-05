import { query } from "@solidjs/router";
import { prisma } from "~/server/db";
import {
  listDayMeta,
  mapTimeBlock,
} from "~/server/time-blocks/time-block-store";
import type {
  TimeBlockDayMetadataItem,
  TimeBlockItem,
} from "./time-blocks.types";

type WeeklyBlocksInput = {
  weekStartIso: string;
  numberOfDays?: number;
  noteId?: string;
};

const parseIsoDate = (value: string, label: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label}`);
  }
  return date;
};

const addDays = (date: Date, days: number) => {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
};

export const fetchWeeklyTimeBlocks = query(
  async (input: WeeklyBlocksInput): Promise<TimeBlockItem[]> => {
    "use server";
    const weekStart = parseIsoDate(
      String(input?.weekStartIso || ""),
      "weekStartIso",
    );
    const numberOfDays = Math.max(1, Math.min(31, input?.numberOfDays ?? 7));
    const weekEnd = addDays(weekStart, numberOfDays);
    const noteId = String(input?.noteId || "").trim();
    const rows = await prisma.timeBlock.findMany({
      where: {
        startTime: {
          gte: weekStart,
          lt: weekEnd,
        },
        ...(noteId ? { noteId } : {}),
      },
      include: {
        note: { select: { title: true } },
      },
      orderBy: [{ startTime: "asc" }, { endTime: "asc" }],
    });
    return rows.map(mapTimeBlock);
  },
  "time-blocks-weekly",
);

export const fetchTimeBlockBacklinks = query(
  async (input: {
    noteId: string;
    take?: number;
  }): Promise<TimeBlockItem[]> => {
    "use server";
    const noteId = String(input?.noteId || "").trim();
    if (!noteId) return [];
    const take = Math.max(1, Math.min(100, input?.take ?? 20));
    const rows = await prisma.timeBlock.findMany({
      where: {
        noteId,
      },
      include: {
        note: { select: { title: true } },
      },
      orderBy: [{ startTime: "asc" }, { endTime: "asc" }],
      take,
    });
    return rows.map(mapTimeBlock);
  },
  "time-block-backlinks",
);

export const fetchDateRangeTimeBlockMeta = query(
  async (input: {
    startIso: string;
    endIso: string;
  }): Promise<TimeBlockDayMetadataItem[]> => {
    "use server";
    const start = parseIsoDate(String(input?.startIso || ""), "startIso");
    const end = parseIsoDate(String(input?.endIso || ""), "endIso");
    return listDayMeta(start, end);
  },
  "time-block-meta-range",
);
