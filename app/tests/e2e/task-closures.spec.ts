import { expect, test } from "@playwright/test";
import { ensureAuthed } from "./helpers/auth";
import { callMcpTool, mcpToken } from "./helpers/mcp";
import { waitForAppReady } from "./helpers/readiness";

// An agent closes a task with a note. The All tasks view hides it until
// "Show closed" is on, the hover card carries the note, and Activity offers a
// Reopen that puts the task back in the open list. Made-up data only.

test.skip(!mcpToken(), "needs MCP_DEV_TOKEN");

test("closed tasks show with their note, and Activity reopens one", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const title = `Closure ${Math.random().toString(36).slice(2, 8)}`;
  const note = "Paid by the landlord, nothing left to do";
  await ensureAuthed(page);
  const made = await callMcpTool<{ id: string; appUrl: string }>(request, "tasks_create", {
    title,
  });
  const link = new URL(`/tasks/${made.id}`, page.url());
  expect(made.appUrl).toBe(link.href);
  const updated = await callMcpTool(request, "tasks_update", {
    updates: [{ id: made.id, status: "complete", closingNote: note }],
  });
  expect(updated.tasks[0].appUrl).toBe(made.appUrl);

  // The editor must find this closed task even outside the current view.
  await page.goto(`${made.appUrl}?group=source&due=today`);
  const editorTitle = page.getByLabel("Task title", { exact: true });
  await expect(editorTitle).toHaveValue(title);
  await page.reload();
  await expect(editorTitle).toHaveValue(title);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/tasks\?group=source&due=today$/);
  await expect(editorTitle).toBeHidden();

  const missing = await page.goto("/tasks/missing-task");
  expect(missing?.status()).toBe(404);
  await page.getByRole("link", { name: "Back to tasks" }).click();
  await expect(page).toHaveURL(/\/tasks$/);
  await waitForAppReady(page);
  const row = page
    .locator("[data-testid^='task-row-']")
    .filter({ hasText: title });
  await expect(row).toHaveCount(0);
  await page.getByTestId("task-toggle-closed").click();
  await expect(row).toBeVisible();
  await expect(page).toHaveURL(/closed=1/);
  await page.screenshot({ path: "tmp/closed-desktop.png" });
  await row.getByText(title).first().hover();
  await expect(page.getByTestId(`task-closing-note-${made.id}`)).toContainText(
    note,
  );
  await page.screenshot({ path: "tmp/closed-hover.png" });

  await page.goto("/activity");
  await waitForAppReady(page);
  const event = page
    .locator("[data-event-type='task.updated']")
    .filter({ hasText: title })
    .filter({ hasText: note });
  await expect(event.first()).toContainText(note);
  await page.screenshot({ path: "tmp/activity-closure.png" });
  await event.first().getByTestId("activity-reopen").click();
  await expect(event.first().getByTestId("activity-reopen")).toHaveText(
    "Reopened",
  );

  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "tmp/activity-closure-375.png" });
  await page.goto("/tasks");
  await waitForAppReady(page);
  await expect(row).toBeVisible();
  await page.screenshot({ path: "tmp/reopened-375.png" });
  const after = await callMcpTool<{ tasks: { status: string; closingNote: string | null }[] }>(
    request,
    "tasks_query",
    { text: title, status: ["waiting"] },
  );
  expect(after.tasks[0]).toMatchObject({ status: "waiting", closingNote: null });
});

test("linked edits return to a fresh list even without live updates", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await page.routeWebSocket("**/ws/notes*", () => {});
  await ensureAuthed(page);
  const key = Math.random().toString(36).slice(2, 8);
  const parent = await callMcpTool(request, "tasks_create", {
    title: `Garden ${key}`,
  });
  const child = await callMcpTool(request, "tasks_create", {
    title: `Plant seeds ${key}`,
    parentTaskId: parent.id,
  });
  const row = page.getByTestId(`task-row-${child.id}`);
  const save = page.getByTestId("task-save-button");
  const title = `Plant carrots ${key}`;
  await page.goto(child.appUrl);
  await expect(page.locator("#task-parent")).toHaveText(parent.title);
  await page.locator("#task-title").fill(title);
  await save.click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(row).toContainText(title);

  await callMcpTool(request, "tasks_update", {
    updates: [{ id: parent.id, status: "complete" }],
  });
  await page.goto(child.appUrl);
  await expect(page.locator("#task-parent")).toHaveText(parent.title);
  await page.getByRole("dialog").getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Done", exact: true }).click();
  await save.click();
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(page.getByTestId("tasks-page")).toBeVisible();
  await expect(row).toHaveCount(0);
  const closed = await callMcpTool(request, "tasks_query", {
    status: ["complete"],
    text: title,
  });
  expect(closed.tasks).toMatchObject([{ id: child.id, title, parentTaskId: parent.id }]);

  await page.goto(`${child.appUrl}?closed=1`);
  await expect(page.locator("#task-parent")).toHaveText(parent.title);
  await page.getByTestId("task-delete-button").click();
  await expect(page).toHaveURL(/\/tasks\?closed=1$/);
  await expect(page.getByTestId(`task-row-${parent.id}`)).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await page.goto(child.appUrl))?.status()).toBe(404);
});
