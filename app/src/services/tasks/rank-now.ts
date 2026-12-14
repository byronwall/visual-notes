// The "Now" order for tasks. The Tasks page and the MCP `tasks_query`
// (sort: "now") both sort with this, so the two cannot disagree.
//
// Tiers, first to last: urgent; overdue; due today; high; due in the next
// 7 days; the rest. Inside a tier, earlier due date first (no due date
// last), then the older task first, then by id, so every caller gets the
// same order whatever order it passes in. Closed tasks are not ranked: they
// sort after every open task and keep their incoming order.

import { instantToWallClock } from "~/lib/events/time";
import { DEFAULT_TIME_ZONE } from "~/lib/events/types";

export const TASK_IMPORTANCES = ["normal", "high", "urgent"] as const;
export type TaskImportance = (typeof TASK_IMPORTANCES)[number];

export type RankableTask = {
  id: string;
  status: string;
  importance: TaskImportance;
  /** A day (`YYYY-MM-DD`) or a Date at UTC midnight. */
  dueDate: string | Date | null;
  createdAt: string | Date;
};

export const NOW_TIER = {
  urgent: 0,
  overdue: 1,
  dueToday: 2,
  high: 3,
  dueThisWeek: 4,
  rest: 5,
} as const;

/** Tiers at or above this one form the page's "Now" section. */
const LAST_NOW_TIER = NOW_TIER.high;

const CLOSED = new Set(["complete", "cancelled"]);

/**
 * Today's day key in the app's time zone. The server render, the browser and
 * tasks_query all use it, so they rank against the same day wherever each
 * one runs.
 */
export const todayKeyAt = (instant: Date = new Date()) =>
  instantToWallClock(instant, DEFAULT_TIME_ZONE).date;

const dayOf = (value: string | Date | null): string | null => {
  if (value === null) return null;
  return typeof value === "string"
    ? value.slice(0, 10)
    : value.toISOString().slice(0, 10);
};

const timeOf = (value: string | Date) =>
  typeof value === "string" ? Date.parse(value) : value.getTime();

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** The task's tier (see NOW_TIER), or null for a closed task. */
export function rankNow(task: RankableTask, today: string): number | null {
  if (CLOSED.has(task.status)) return null;
  if (task.importance === "urgent") return NOW_TIER.urgent;
  const due = dayOf(task.dueDate);
  if (due && due < today) return NOW_TIER.overdue;
  if (due === today) return NOW_TIER.dueToday;
  if (task.importance === "high") return NOW_TIER.high;
  if (due && due <= addDays(today, 7)) return NOW_TIER.dueThisWeek;
  return NOW_TIER.rest;
}

/** True when an open task belongs in the "Now" section. */
export const isNow = (task: RankableTask, today: string) => {
  const tier = rankNow(task, today);
  return tier !== null && tier <= LAST_NOW_TIER;
};

/** Comparator for Array.sort: the Now order. */
export function compareNow(
  a: RankableTask,
  b: RankableTask,
  today: string,
): number {
  const tierA = rankNow(a, today) ?? Number.POSITIVE_INFINITY;
  const tierB = rankNow(b, today) ?? Number.POSITIVE_INFINITY;
  if (tierA !== tierB) return tierA - tierB;
  if (tierA === Number.POSITIVE_INFINITY) return 0;
  const dueA = dayOf(a.dueDate);
  const dueB = dayOf(b.dueDate);
  if (dueA !== dueB) {
    if (!dueA) return 1;
    if (!dueB) return -1;
    return dueA < dueB ? -1 : 1;
  }
  const age = timeOf(a.createdAt) - timeOf(b.createdAt);
  if (age !== 0) return age;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A new array in the Now order. */
export const sortNow = <T extends RankableTask>(
  tasks: readonly T[],
  today: string,
): T[] => [...tasks].sort((a, b) => compareNow(a, b, today));
