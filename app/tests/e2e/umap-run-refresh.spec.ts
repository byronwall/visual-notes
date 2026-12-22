import { expect, test, type Page } from "@playwright/test";
import {
  canSeedAuditDatabase,
  createNoteFixture,
  deleteUmapRunFixture,
  removeUmapPointFixture,
  removeUmapRegionNoteFixture,
  seedCanvasRegionFixture,
  umapRunIdFixture,
  uniqueSuffix,
} from "./helpers/fixtures";
import { waitForAppReady } from "./helpers/readiness";
import { isServerFn } from "./helpers/server-fn-id";

// Opens the run page of a new two-note run.
const openSeededRun = async (page: Page) => {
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
  return { embeddingRunId, notes };
};

test.describe("UMAP run page", () => {
  test.skip(
    !canSeedAuditDatabase(),
    "needs AUDIT_RUN_MANIFEST and AUDIT_ENV_FILE to seed a UMAP run",
  );

  // "Refresh points" sent no request: the run page read its points after an
  // await, so revalidating them reran nothing.
  test("Refresh points shows the run's current points", async ({ page }) => {
    const { embeddingRunId, notes } = await openSeededRun(page);

    const refresh = page.getByRole("button", { name: "Refresh points" });
    await removeUmapPointFixture(embeddingRunId, notes[0].id);

    await page.route("**/_server*", (route) => route.abort());
    // Either read failing keeps the last result, points and groups together.
    await removeUmapRegionNoteFixture(embeddingRunId, notes[0].id);
    const row = page.getByRole("row").filter({ hasText: notes[1].title });
    for (const [read, serverFn] of [
      ["run", "fetchUmapRun"],
      ["points", "fetchUmapPoints"],
    ]) {
      await page.route("**/_server*", (route) =>
        isServerFn(route.request().headers()["x-server-id"], serverFn)
          ? route.abort()
          : route.continue(),
      );
      const failed = page.waitForEvent("console", (message) =>
        message.text().includes(`[UmapDetail] ${read} read failed`),
      );
      await refresh.click();
      await failed;
      await expect(page.getByText("2 points", { exact: true })).toBeVisible();
      await expect(row).toContainText(notes[0].title);
      await page.unroute("**/_server*");
    }

    await refresh.click();
    await expect(page.getByText("1 points", { exact: true })).toBeVisible();
    await expect(row).not.toContainText(notes[0].title);
  });

  // The router kept the failed read, so going back to the run showed an error
  // without asking the server again.
  test("a run reread after a failed refresh loads on the next visit", async ({
    page,
  }) => {
    await openSeededRun(page);
    const other = page.url();
    await openSeededRun(page);
    const run = page.url();
    await page.goto(run);
    await waitForAppReady(page);
    // Stay in the same app, so the router keeps its cache.
    const open = (href: string) =>
      page.evaluate((url) => {
        const link = document.createElement("a");
        link.href = url;
        document.body.append(link);
        link.click();
        link.remove();
      }, new URL(href).pathname);

    await page.route("**/_server*", (route) =>
      isServerFn(route.request().headers()["x-server-id"], "fetchUmapRun")
        ? route.abort()
        : route.continue(),
    );
    const failed = page.waitForEvent("console", (message) =>
      message.text().includes("[UmapDetail] run read failed"),
    );
    await page.getByRole("button", { name: "Refresh points" }).click();
    await failed;
    await page.unroute("**/_server*");

    await open(other);
    await expect(page).toHaveURL(other);
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(run);
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Refresh points" }),
    ).toBeVisible();
  });

  test("Refresh points reports a run that was deleted elsewhere", async ({
    page,
  }) => {
    const { embeddingRunId } = await openSeededRun(page);
    await deleteUmapRunFixture(embeddingRunId);

    await page.getByRole("button", { name: "Refresh points" }).click();
    await expect(
      page.getByText("This UMAP run could not be loaded."),
    ).toBeVisible();
  });

  test("Regenerate Groups reports a run that was deleted elsewhere", async ({
    page,
  }) => {
    const { embeddingRunId } = await openSeededRun(page);
    const alerts: string[] = [];
    page.on("dialog", (dialog) => {
      alerts.push(dialog.message());
      void dialog.dismiss();
    });
    const regenerate = page.getByRole("button", { name: "Regenerate Groups" });

    // A failure on a run that still exists keeps the page and says so.
    await page.route("**/_server*", (route) =>
      isServerFn(
        route.request().headers()["x-server-id"],
        "regenerateUmapRegionsAction",
      )
        ? route.abort()
        : route.continue(),
    );
    await regenerate.click();
    await expect.poll(() => alerts).toEqual(["Failed to regenerate regions"]);
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();
    await page.unroute("**/_server*");

    await deleteUmapRunFixture(embeddingRunId);
    await regenerate.click();
    await expect(
      page.getByText("This UMAP run could not be loaded."),
    ).toBeVisible();
    expect(alerts).toHaveLength(1);
  });

  test("Regenerate Groups updates the group table", async ({ page }) => {
    const { embeddingRunId, notes } = await openSeededRun(page);
    const row = page.getByRole("row").filter({ hasText: notes[1].title });
    await expect(row).toContainText(notes[0].title);

    await removeUmapPointFixture(embeddingRunId, notes[0].id);
    await page.getByRole("button", { name: "Regenerate Groups" }).click();

    await expect(row).not.toContainText(notes[0].title);
    await expect(
      row.getByRole("cell", { name: "1", exact: true }),
    ).toBeVisible();
  });
});
