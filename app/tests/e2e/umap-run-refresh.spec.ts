import { expect, test } from "@playwright/test";
import {
  canSeedAuditDatabase,
  createNoteFixture,
  removeUmapPointFixture,
  seedCanvasRegionFixture,
  umapRunIdFixture,
  uniqueSuffix,
} from "./helpers/fixtures";
import { waitForAppReady } from "./helpers/readiness";

// "Refresh points" sent no request: the run page read its points after an
// await, so revalidating them reran nothing.
test.describe("UMAP run page", () => {
  test.skip(
    !canSeedAuditDatabase(),
    "needs AUDIT_RUN_MANIFEST and AUDIT_ENV_FILE to seed a UMAP run",
  );

  test("Refresh points shows the run's current points", async ({ page }) => {
    const suffix = uniqueSuffix();
    const notes: Array<{ id: string; title: string }> = [];
    for (const name of ["first", "second"]) {
      const title = `UMAP refresh ${name} ${suffix}`;
      const id = await createNoteFixture(page, { title, markdown: title });
      notes.push({ id, title });
    }
    // Dated into the past so the canvas specs' run stays the newest.
    const embeddingRunId = await seedCanvasRegionFixture(
      `UMAP refresh ${suffix}`,
      notes,
      { createdAt: new Date(0) },
    );
    await page.goto(`/umap/${await umapRunIdFixture(embeddingRunId)}`);
    await waitForAppReady(page);
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();

    const refresh = page.getByRole("button", { name: "Refresh points" });
    await removeUmapPointFixture(embeddingRunId, notes[0].id);

    await page.route("**/_server*", (route) => route.abort());
    const failed = page.waitForEvent("console", (message) =>
      message.text().includes("[UmapDetail] points read failed"),
    );
    await refresh.click();
    await failed;
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();

    await page.unroute("**/_server*");
    await refresh.click();
    await expect(page.getByText("1 points", { exact: true })).toBeVisible();
  });
});
