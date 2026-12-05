export const titlesMatch = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
