import { expect, test, type Page, type Route } from "@playwright/test";
import { uniqueSuffix } from "./helpers/fixtures";
import { waitForAppReady } from "./helpers/readiness";
import { isServerFn } from "./helpers/server-fn-id";
import { dropHeldFile } from "./helpers/uploads";

// Closing a row peek unmounts its editor, which cancels the autosave and every
// retry. So a close must save first, or ask.

const openGuardedRow = async (page: Page) => {
  await page.goto("/collections");
  await waitForAppReady(page);
  const name = page.getByLabel("New collection name");
  const newCollection = page.getByRole("button", { name: "New collection" });
  await name.or(newCollection).first().waitFor();
  if (await newCollection.count()) await newCollection.first().click();
  await name.fill(`Peek guard ${uniqueSuffix()}`);
  await name.press("Enter");
  await page.waitForURL(/\/collections\/[^/]+$/);
  await waitForAppReady(page);

  await page.getByRole("button", { name: "New", exact: true }).first().click();
  await page.getByLabel("Edit name").fill("Guarded row");
  await page.getByLabel("Edit name").press("Enter");
};

/** The row's name button, which opens the record in the peek panel. */
const rowName = (page: Page, row: string) =>
  page.locator("[data-row-id]").getByRole("button", { name: row, exact: true });

const openPeek = async (page: Page) => {
  await rowName(page, "Guarded row").click();
  const editor = page.locator("[data-side-panel-scroll] .ProseMirror");
  await editor.waitFor();
  return editor;
};

test("closing a row peek saves first, and asks when it can't", async ({
  page,
}) => {
  await openGuardedRow(page);
  const open = () => openPeek(page);
  const closeButton = page.getByRole("button", { name: "Close panel" });
  // Not `closeButton`: a guard dialog hides it from role queries while the
  // panel is still open, and a reopen during the exit keeps the same editor.
  const panel = page.locator("[data-side-panel-scroll]");

  // A failed save: the panel stays until the user chooses.
  const editor = await open();
  await editor.click();
  // Only saves fail, from before the first keystroke: on a slow run the
  // autosave can land first, and then no failure ever shows.
  const block = (route: Route) =>
    isServerFn(route.request().headers()["x-server-id"], "saveDocContent")
      ? route.abort()
      : route.continue();
  await page.route("**/_server*", block);
  await page.keyboard.type("kept text");
  const failed = page.getByRole("button", { name: /Couldn't save/ });
  await expect(failed).toBeVisible({ timeout: 15_000 });
  await closeButton.click();
  await expect(page.getByText("This note didn't save")).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(editor).toContainText("kept text");

  // The network returns: the retry lands and the close is clean.
  await page.unroute("**/_server*", block);
  await expect(failed).toBeHidden({ timeout: 35_000 });
  await closeButton.click();
  await expect(panel).toHaveCount(0);

  // A working network: the close saves text the autosave had not reached.
  await (await open()).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" quick text");
  await closeButton.click();
  await expect(panel).toHaveCount(0);
  await expect(await open()).toContainText("kept text quick text");
});

// A reopen within seconds of a close can read the cached note. If that copy is
// older than the save, the next edit replaces the saved text. The socket's
// refresh and the view log's bare action can both land after the reopen, so
// here neither does: the save alone must refresh the cache.
test("a reopen right after a close shows the saved text", async ({ page }) => {
  await page.routeWebSocket("**/ws/notes", (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (!String(message).includes("notes:changed")) ws.send(message);
    });
  });
  await page.route("**/_server*", (route) => {
    // Held, never answered: a failed action would raise the error page.
    if (isServerFn(route.request().headers()["x-server-id"], "logDocViewEvent"))
      return;
    return route.continue();
  });
  await openGuardedRow(page);
  const closeButton = page.getByRole("button", { name: "Close panel" });
  const panel = page.locator("[data-side-panel-scroll]");

  await (await openPeek(page)).click();
  await page.keyboard.type("quick text");
  await closeButton.click();
  // Until the exit animation ends, a reopen gets the same editor back.
  await expect(panel).toHaveCount(0);

  const editor = await openPeek(page);
  await expect(editor).toContainText("quick text");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await closeButton.click();
  await expect(panel).toHaveCount(0);
  await expect(await openPeek(page)).toContainText("quick text and more");
});

// A landed action revalidates every live query. If one of those reads fails,
// it must not take the page, and the draft in it, down with it.
test("a failed read leaves an open row peek and its draft", async ({
  page,
}) => {
  await openGuardedRow(page);
  const editor = await openPeek(page);
  await editor.click();

  await page.route("**/_server*", (route) =>
    isServerFn(route.request().headers()["x-server-id"], "saveDocContent")
      ? route.continue()
      : route.abort(),
  );
  // The saved text comes back as a live change, which refreshes this read.
  const failedRead = page.waitForEvent("requestfailed", (request) =>
    isServerFn(request.headers()["x-server-id"], "fetchDocActivityHistory"),
  );
  await page.keyboard.type("kept text");
  await failedRead;

  await expect(page.getByText("Something went wrong")).toBeHidden();
  await expect(page.getByText("Client exception")).toBeHidden();
  await page.keyboard.type(" and more");
  await expect(editor).toContainText("kept text and more");
});

// An upload is not text: the close asks, but stores no unchanged body.
test("closing a row peek waits for an upload", async ({ page }) => {
  await openGuardedRow(page);
  const panel = page.locator("[data-side-panel-scroll]");
  await openPeek(page);
  const saves: string[] = [];
  page.on("request", (request) => {
    if (isServerFn(request.headers()["x-server-id"], "saveDocContent"))
      saves.push(request.url());
  });
  const answer = await dropHeldFile(page, "held.pdf", "application/pdf");
  await page.getByRole("button", { name: "Close panel" }).click();
  await expect(page.getByText("A file is still uploading")).toBeVisible();
  expect(saves, "the body has not changed").toEqual([]);

  // The upload lands and saves, then the panel closes by itself.
  answer(true);
  await expect(panel).toHaveCount(0, { timeout: 15_000 });
  await expect(
    (await openPeek(page)).locator("[data-file-attachment]"),
  ).toHaveCount(1);
});
