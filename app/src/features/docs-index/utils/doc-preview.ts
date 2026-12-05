export const normalizePreviewText = (value: string) =>
  value.replace(/\s+/g, " ").trim();

export const countMetaKeys = (meta?: Record<string, unknown> | null) => {
  if (!meta || typeof meta !== "object") return 0;
  return Object.keys(meta).length;
};
