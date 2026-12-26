import { createHash } from "crypto";
import { MAGIC_COOKIE_NAME, parseCookie } from "~/server/magic-auth";

export function getMagicUserIdFromRequest(request: Request): string {
  const cookies = parseCookie(request.headers.get("cookie"));
  const token = cookies[MAGIC_COOKIE_NAME] || "anonymous";
  const hash = createHash("sha256").update(token).digest("hex");
  return `magic_${hash.slice(0, 24)}`;
}
