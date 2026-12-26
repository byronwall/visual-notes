import { prisma } from "../src/server/db";
import { backfillSearchText } from "../src/server/notes/search-text";

// The container runs this before it starts the server (see Dockerfile).
try {
  await backfillSearchText();
} catch (error) {
  console.error("[startup] backfill failed", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
