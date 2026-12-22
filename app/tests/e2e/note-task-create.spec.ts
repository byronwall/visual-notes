import { expect, test } from "@playwright/test";
import { waitForAppReady } from "./helpers/readiness";

// The editor makes a task a moment after its line has text. Creating the note
// before that moment must not lose the task.
test("a task typed just before Create note reaches Tasks", async ({ page }) => {
  const task = `Buy rye flour ${Date.now().toString().slice(-6)}`;
  await page.goto("/docs/new");
  await waitForAppReady(page);
  await page.locator("main .ProseMirror").click();
  await page.keyboard.type("Sourdough");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/task");
  await expect(page.getByText("Task", { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type(task);
  await page.getByRole("button", { name: "Create note" }).click();
  await page.waitForURL(/\/docs\/(?!new)/);
  await expect(page.getByTitle("Task in Inbox")).toBeVisible();

  await page.goto("/tasks");
  await expect(
    page.locator("[data-testid^='task-row-']").filter({ hasText: task }),
  ).toHaveCount(1);
});
