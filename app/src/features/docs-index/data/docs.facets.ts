import { updatedBucket } from "../utils/grouping";
import type {
  DocsFacets,
  DocsFilters,
  DocsSummary,
  FacetCount,
  MetaRecord,
} from "./docs.types";

export type FacetRow = {
  path: string | null;
  source: string | null;
  collectionId: string | null;
  /** The row's collection set `showRowsInRecent`. */
  collectionOptedIn: boolean;
  updatedAtMs: number;
  activityClass: string | null;
  meta: MetaRecord | null;
};

type Collection = { id: string; name: string; icon: string | null };

const UPDATED_WINDOWS = [1, 7, 30];
const DAY_MS = 24 * 60 * 60 * 1000;
// Lists stay readable and the payload stays small on a note base with many
// paths or meta values; the rail shows the top of each list.
const MAX_FACET_VALUES = 40;

const bump = (counts: Map<string, number>, key: string) =>
  counts.set(key, (counts.get(key) ?? 0) + 1);

const top = (counts: Map<string, number>): FacetCount[] =>
  [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, MAX_FACET_VALUES);

/** Mirrors `buildDocsWhere` for the filters that have a facet. */
const dimensions = (f: DocsFilters, nowMs: number) => ({
  collection: (r: FacetRow) => {
    if (f.collectionId) return r.collectionId === f.collectionId;
    if (f.collectionRows === "only") return !!r.collectionId;
    if (f.collectionRows === "all") return true;
    return !r.collectionId || r.collectionOptedIn;
  },
  path: (r: FacetRow) => {
    if (f.pathBlankOnly) return !r.path;
    if (!f.pathPrefix) return true;
    return r.path === f.pathPrefix || !!r.path?.startsWith(`${f.pathPrefix}.`);
  },
  source: (r: FacetRow) => !f.source || r.source === f.source,
  activity: (r: FacetRow) =>
    !f.activityClass || r.activityClass === f.activityClass,
  meta: (r: FacetRow) => {
    if (!f.metaKey) return true;
    const value = r.meta?.[f.metaKey];
    if (value === null || value === undefined) return false;
    return f.metaValue === undefined || String(value) === f.metaValue;
  },
  updated: (r: FacetRow) =>
    !f.updatedWithinDays ||
    nowMs - r.updatedAtMs <= f.updatedWithinDays * DAY_MS,
});

type Dimension = keyof ReturnType<typeof dimensions>;
type Check = [Dimension, (r: FacetRow) => boolean];

/** The one filter the row fails, `null` if it passes all, or `"many"`. */
function failedCheck(r: FacetRow, checks: Check[]): Dimension | null | "many" {
  let failed: Dimension | null = null;
  for (const [name, check] of checks) {
    if (check(r)) continue;
    if (failed) return "many";
    failed = name;
  }
  return failed;
}

/** The top path segment, or the child of the selected path, if under it. */
function pathFacet(path: string, prefix: string): string | undefined {
  if (!prefix) return path.split(".")[0];
  if (!path.startsWith(prefix)) return undefined;
  return prefix + path.slice(prefix.length).split(".")[0];
}

/**
 * One pass over the rows. A facet ignores its own selection, so picking a
 * path leaves its siblings and their counts in place. A row missing exactly
 * one filter therefore still counts toward that filter's facet.
 */
export function computeFacets(
  rows: FacetRow[],
  f: DocsFilters,
  collections: Collection[],
  nowMs: number,
): Pick<DocsSummary, "total" | "bucketCounts" | "facets"> {
  const checks = Object.entries(dimensions(f, nowMs)) as Check[];
  const prefix = f.pathPrefix ? `${f.pathPrefix}.` : "";

  let total = 0;
  let blankPaths = 0;
  let hiddenCollectionRows = 0;
  const bucketCounts: Record<string, number> = {};
  const paths = new Map<string, number>();
  const sources = new Map<string, number>();
  const activity = new Map<string, number>();
  const metaKeys = new Map<string, number>();
  const metaValues = new Map<string, number>();
  const collectionCounts = new Map<string, number>();
  const updated = new Map(UPDATED_WINDOWS.map((days) => [days, 0]));

  for (const r of rows) {
    const failed = failedCheck(r, checks);
    if (failed === "many") continue;
    const counts = (d: Dimension) => !failed || failed === d;

    if (!failed) {
      total += 1;
      const { key } = updatedBucket(r.updatedAtMs, nowMs);
      bucketCounts[key] = (bucketCounts[key] ?? 0) + 1;
    }
    if (counts("path")) {
      const key = r.path ? pathFacet(r.path, prefix) : undefined;
      if (!r.path) blankPaths += 1;
      else if (key !== undefined) bump(paths, key);
    }
    if (counts("source") && r.source) bump(sources, r.source);
    if (counts("activity") && r.activityClass) bump(activity, r.activityClass);
    if (counts("meta") && r.meta) {
      for (const [key, value] of Object.entries(r.meta)) {
        if (value === null) continue;
        bump(metaKeys, key);
        if (key === f.metaKey) bump(metaValues, String(value));
      }
    }
    if (counts("collection") && r.collectionId) {
      bump(collectionCounts, r.collectionId);
      if (!r.collectionOptedIn) hiddenCollectionRows += 1;
    }
    if (counts("updated")) {
      for (const days of UPDATED_WINDOWS) {
        if (nowMs - r.updatedAtMs <= days * DAY_MS)
          updated.set(days, updated.get(days)! + 1);
      }
    }
  }

  const facets: DocsFacets = {
    paths: top(paths),
    blankPaths: prefix ? 0 : blankPaths,
    sources: top(sources),
    activity: top(activity),
    metaKeys: top(metaKeys),
    metaValues: top(metaValues),
    collections: collections
      .flatMap((c) => {
        const count = collectionCounts.get(c.id);
        return count
          ? [{ value: c.id, count, name: c.name, icon: c.icon }]
          : [];
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    updated: UPDATED_WINDOWS.map((days) => ({
      days,
      count: updated.get(days)!,
    })),
    hiddenCollectionRows,
  };
  return { total, bucketCounts, facets };
}
