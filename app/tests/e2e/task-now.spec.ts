import { expect, test, type Page } from "@playwright/test";
import { ensureAuthed } from "./helpers/auth";
import { callMcpTool, mcpToken } from "./helpers/mcp";
import { waitForAppReady } from "./helpers/readiness";

// /tasks with no list shows every open task in the Now order, split into Now
// (urgent, overdue, due today, high) and Later. A row's list chip narrows the
// page to that list. Other specs leave tasks behind, so each check looks only
// at this run's rows.

const rows = (page: Page, scope: string) =>
  page.getByTestId(scope).locator("[data-testid^='task-row-']");
const rowByText = (page: Page, text: string) =>
  page.locator("[data-testid^='task-row-']").filter({ hasText: text }).first();
const quickAdd = (page: Page) => page.getByTestId("task-quick-add-input");
const listsNav = (page: Page) =>
  page.getByRole("navigation", { name: "Task lists" });

/** This run's row titles in a tree, in screen order. */
const titlesIn = async (page: Page, scope: string, suffix: string) =>
  (await rows(page, scope).allInnerTexts())
    .map((text) => text.split("\n")[0].trim())
    .filter((title) => title.includes(suffix));

const addTask = async (page: Page, line: string, title: string) => {
  await quickAdd(page).fill(line);
  await quickAdd(page).press("Enter");
  await expect(rowByText(page, title)).toBeVisible();
  await expect(quickAdd(page)).toHaveValue("");
};

test.describe("tasks now view", () => {
  test("ranks every open task into Now and Later, and a list chip filters", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const suffix = Date.now().toString().slice(-6);
    const listName = `E2E Now ${suffix}`;
    const overdue = `Overdue ${suffix}`;
    const today = `Today ${suffix}`;
    const later = `Later ${suffix}`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("task-list-title")).toHaveText("All tasks");

    // Fill a list of its own, then go back to every list.
    await listsNav(page).getByRole("button", { name: "New list" }).click();
    await listsNav(page).getByLabel("New list name").fill(listName);
    await listsNav(page).getByLabel("New list name").press("Enter");
    await expect(page.getByTestId("task-list-title")).toHaveText(listName);
    await addTask(page, `${later}`, later);
    await addTask(page, `${today} @today`, today);
    await addTask(page, `${overdue} @2020-01-02`, overdue);
    await page.getByTestId("task-list-item-all").click();
    await expect(page.getByTestId("task-list-title")).toHaveText("All tasks");
    await expect(page).not.toHaveURL(/list=/);

    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([overdue, today]);
    expect(await titlesIn(page, "task-tree-later", suffix)).toEqual([later]);

    // Raising importance moves the task to the top of Now.
    await rowByText(page, later)
      .getByRole("button", { name: `Actions for ${later}` })
      .click();
    await page.getByRole("menuitem", { name: "Edit details" }).click();
    const dialog = page.getByTestId("task-edit-dialog");
    await page.locator("#task-importance").click();
    await page.getByRole("option", { name: "Urgent" }).click();
    await page.getByTestId("task-notes-input").fill("Call before noon.");
    await page.getByTestId("task-save-button").click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([later, overdue, today]);
    await expect(rowByText(page, later)).toContainText("urgent");

    // The page and an agent's tasks_query (sort "now") agree on the order.
    if (mcpToken()) {
      const ranked = await callMcpTool<{ tasks: { id: string }[] }>(
        request,
        "tasks_query",
        { sort: "now", limit: 500 },
      );
      const ids = (scope: string) =>
        rows(page, scope).evaluateAll((nodes) =>
          nodes.map((node) =>
            node.getAttribute("data-testid")!.replace("task-row-", ""),
          ),
        );
      const pageOrder = [
        ...(await ids("task-tree-now")),
        ...(await ids("task-tree-later")),
      ];
      expect(pageOrder).toEqual(ranked.tasks.map((task) => task.id));
    }

    // Quick add across lists files the task in Inbox.
    const inboxed = `Inboxed ${suffix}`;
    await addTask(page, inboxed, inboxed);
    await expect(rowByText(page, inboxed)).toContainText("Inbox");

    // A row's list chip narrows the page to that list.
    await rowByText(page, today)
      .locator("[data-testid^='task-list-chip-']")
      .click();
    await expect(page.getByTestId("task-list-title")).toHaveText(listName);
    await expect(page).toHaveURL(/list=/);
    await expect(rowByText(page, inboxed)).toHaveCount(0);
    await expect(rowByText(page, today)).toBeVisible();

    // A phone gets the same view.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("task-list-switcher")).toContainText(
      "All tasks",
    );
    await expect(page.getByTestId("task-section-now")).toBeVisible();
    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([later, overdue, today]);
  });
});
