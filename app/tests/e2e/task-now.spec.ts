import { expect, test, type Locator, type Page } from "@playwright/test";
import { ensureAuthed } from "./helpers/auth";
import { callMcpTool, mcpToken } from "./helpers/mcp";
import { waitForAppReady } from "./helpers/readiness";

// /tasks shows every open task in the Now order, split into Now (urgent,
// overdue, due today, high) and Later, or by label or source. A label in the
// sidebar or on a row narrows the page to that label. Other specs leave tasks
// behind, so each check looks only at this run's rows.

const rows = (page: Page, scope: string) =>
  page.getByTestId(scope).locator("[data-testid^='task-row-']");
const rowByText = (page: Page, text: string) =>
  page.locator("[data-testid^='task-row-']").filter({ hasText: text }).first();
const quickAdd = (page: Page) => page.getByTestId("task-quick-add-input");
const labelsNav = (page: Page) =>
  page.getByRole("navigation", { name: "Task labels" });

/** This run's row titles in a tree, in screen order. */
const titlesIn = async (page: Page, scope: string, suffix: string) =>
  (await rows(page, scope).allInnerTexts())
    .map((text) => text.split("\n")[0].trim())
    .filter((title) => title.includes(suffix));

/** A tag for this run's rows that no parallel run shares. */
const runSuffix = (prefix: string) =>
  `${prefix}${Math.random().toString(36).slice(2, 8)}`;

const addTask = async (page: Page, line: string, title: string) => {
  await quickAdd(page).fill(line);
  await quickAdd(page).press("Enter");
  await expect(rowByText(page, title)).toBeVisible();
  await expect(quickAdd(page)).toHaveValue("");
};

test.describe("tasks now view", () => {
  test("ranks every open task into Now and Later, filters by label, and groups by label and source", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const suffix = runSuffix("n");
    const label = `e2e-${suffix}`;
    const overdue = `Overdue ${suffix}`;
    const today = `Today ${suffix}`;
    const later = `Later ${suffix}`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("task-list-title")).toHaveText("All tasks");

    // A label typed in quick add joins the label list.
    await addTask(page, `${later} #${label}`, later);
    await addTask(page, `${today} @today #${label}`, today);
    await addTask(page, `${overdue} @2020-01-02 #${label}`, overdue);
    await expect(
      labelsNav(page).getByTestId(`task-label-count-${label}`),
    ).toHaveText("3");

    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([overdue, today]);
    await expect
      .poll(() => titlesIn(page, "task-tree-later", suffix))
      .toEqual([later]);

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
    // Other specs write tasks meanwhile, so compare this run's rows.
    if (mcpToken()) {
      const ids = (scope: string) =>
        rows(page, scope)
          .filter({ hasText: suffix })
          .evaluateAll((nodes) =>
            nodes.map((node) =>
              node.getAttribute("data-testid")!.replace("task-row-", ""),
            ),
          );
      await expect
        .poll(async () => {
          const ranked = await callMcpTool<{
            tasks: { id: string; title: string }[];
          }>(request, "tasks_query", { sort: "now", text: suffix });
          const pageOrder = [
            ...(await ids("task-tree-now")),
            ...(await ids("task-tree-later")),
          ];
          return pageOrder.join() === ranked.tasks.map((t) => t.id).join()
            ? pageOrder.length
            : -1;
        })
        .toBe(3);
    }

    // A task with no label, then one click on the label narrows the page.
    const loose = `Loose ${suffix}`;
    await addTask(page, loose, loose);
    await labelsNav(page).getByTestId(`task-label-item-${label}`).click();
    await expect(page.getByTestId("task-list-title")).toHaveText(`#${label}`);
    await expect(page).toHaveURL(new RegExp(`tag=${label}`));
    await expect(rowByText(page, loose)).toHaveCount(0);
    await expect(rowByText(page, today)).toBeVisible();
    // Quick add under a label filter files the task with that label.
    const filed = `Filed ${suffix}`;
    await addTask(page, filed, filed);
    await expect(rowByText(page, filed)).toContainText(`#${label}`);
    await labelsNav(page).getByTestId("task-label-item-all").click();
    await expect(rowByText(page, loose)).toBeVisible();

    // Group by label: this run's labelled tasks share one section, in the
    // Now order; the loose task sits under "No label".
    await labelsNav(page).getByTestId("task-group-label").click();
    await expect(page).toHaveURL(/group=label/);
    await expect
      .poll(() => titlesIn(page, `task-tree-label-${label}`, suffix))
      .toEqual([later, overdue, today, filed]);
    await expect
      .poll(() => titlesIn(page, "task-tree-label-none", suffix))
      .toEqual([loose]);

    // Group by source: the page's own tasks are "From you".
    await labelsNav(page).getByTestId("task-group-source").click();
    await expect
      .poll(() => titlesIn(page, "task-tree-source-you", suffix))
      .toEqual([later, overdue, today, loose, filed]);
    await labelsNav(page).getByTestId("task-group-when").click();
    await expect(page).not.toHaveURL(/group=/);

    // A phone gets the same view, and the switcher holds the labels.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("task-label-switcher")).toContainText(
      "All tasks",
    );
    await expect(page.getByTestId("task-section-now")).toBeVisible();
    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([later, overdue, today]);
    await page.getByTestId("task-label-switcher").click();
    await page
      .getByTestId("task-label-sheet")
      .getByTestId(`task-label-item-${label}`)
      .click();
    await expect(page.getByTestId("task-label-switcher")).toContainText(
      `#${label}`,
    );
    await expect(rowByText(page, loose)).toHaveCount(0);
  });
});

// The app's day, not the browser's: a browser far east of the app's zone is
// often a day ahead, and the server render and hydration must still agree.
const appDay = (offsetDays: number) => {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Indiana/Indianapolis",
  }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
};

test.describe("tasks now view in another time zone", () => {
  test.use({ timezoneId: "Pacific/Kiritimati" });

  test("renders the app's day, adds subtasks, and saves only edited fields", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const suffix = runSuffix("z");
    const tomorrow = `Tomorrow ${suffix}`;
    const child = `Child ${suffix}`;
    const elsewhere = `Elsewhere ${suffix}`;
    const label = `z-${suffix}`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);

    // Another task, for the parent choices below.
    await addTask(page, elsewhere, elsewhere);

    // Due tomorrow in the app's zone is Later, on the server and in a browser
    // that is already on that day. The reload renders it on the server.
    await addTask(page, `${tomorrow} @${appDay(1)} #${label}`, tomorrow);
    await page.reload();
    await waitForAppReady(page);
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
    await expect
      .poll(() => titlesIn(page, "task-tree-later", suffix))
      .toContain(tomorrow);

    // Add subtask opens a draft under the ranked row.
    await rowByText(page, tomorrow)
      .getByRole("button", { name: `Actions for ${tomorrow}` })
      .click();
    await page.getByRole("menuitem", { name: "Add subtask" }).click();
    const draft = page
      .getByTestId("task-inline-create-row")
      .locator("input, textarea")
      .first();
    // Typed by keyboard only: after Enter the caret stays in the next draft,
    // so the second title does not run row shortcuts on the first subtask.
    const second = `Second ${suffix}`;
    await expect(draft).toBeFocused();
    await page.keyboard.type(child);
    await page.keyboard.press("Enter");
    await expect(rowByText(page, child)).toBeVisible();
    await page.keyboard.type(second);
    await page.keyboard.press("Enter");
    await expect(rowByText(page, second)).toBeVisible();
    for (const title of [child, second]) {
      await expect(
        rowByText(page, title).getByRole("button", {
          name: `Mark "${title}" done`,
        }),
      ).toBeVisible();
    }
    await expect(draft).toBeFocused();
    await page.keyboard.press("Escape");
    // And it opens again on a parent that already has a subtask.
    await rowByText(page, tomorrow)
      .getByRole("button", { name: `Actions for ${tomorrow}` })
      .click();
    await page.getByRole("menuitem", { name: "Add subtask" }).click();
    await expect(draft).toBeVisible();
    await draft.press("Escape");

    // Edit details offers any task as a parent, but not the task itself.
    const childRow = rowByText(page, child);
    const childId = (await childRow.getAttribute("data-testid"))!.replace(
      "task-row-",
      "",
    );
    await childRow
      .getByRole("button", { name: `Actions for ${child}` })
      .click();
    await page.getByRole("menuitem", { name: "Edit details" }).click();
    const dialog = page.getByTestId("task-edit-dialog");
    await page.locator("#task-parent").click();
    await expect(page.getByRole("option", { name: tomorrow })).toBeVisible();
    await expect(page.getByRole("option", { name: elsewhere })).toBeVisible();
    await expect(page.getByRole("option", { name: child })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();

    // A dialog error shows in the dialog.
    await page.locator("#task-title").fill("");
    await page.getByTestId("task-save-button").click();
    await expect(page.getByTestId("task-edit-error")).toHaveText(
      "Title is required",
    );
    await page.locator("#task-title").fill(child);

    // An agent adds notes while the dialog is open; saving a due date keeps them.
    if (mcpToken()) {
      await callMcpTool(request, "tasks_update", {
        updates: [{ id: childId, notes: "Agent note" }],
      });
    }
    await page.getByTestId("task-due-date-input").fill(appDay(3));
    await page.getByTestId("task-save-button").click();
    await expect(dialog).toBeHidden();
    if (mcpToken()) {
      const found = await callMcpTool<{
        tasks: { id: string; notes: string | null; dueDate: string | null }[];
      }>(request, "tasks_query", { text: child });
      const saved = found.tasks.find((task) => task.id === childId)!;
      expect(saved.notes).toBe("Agent note");
      expect(saved.dueDate).toBe(appDay(3));
    }

    // On a phone the label chip is a full tap target.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/tasks");
    await waitForAppReady(page);
    const chip = rowByText(page, tomorrow).getByRole("button", {
      name: `#${label}`,
    });
    expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  });
});

test.describe("tasks now view overnight", () => {
  test("an open tab ranks against the new day after the app's midnight", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = runSuffix("m");
    const tomorrow = `Overnight ${suffix}`;

    // The page starts on the real day, so the server render agrees.
    await page.clock.install();
    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await addTask(page, `${tomorrow} @${appDay(1)}`, tomorrow);
    await expect
      .poll(() => titlesIn(page, "task-tree-later", suffix))
      .toEqual([tomorrow]);

    // Half an hour past the app's midnight (05:30 UTC in winter), the task
    // is due today.
    await page.clock.setSystemTime(new Date(`${appDay(1)}T05:30:00Z`));
    await page.clock.runFor(61_000);
    await expect
      .poll(() => titlesIn(page, "task-tree-now", suffix))
      .toEqual([tomorrow]);
  });
});

// Byron types the next title right after Enter. If focus leaves the draft,
// (in a list the old draft unmounts while focused, and its blur once
// cancelled the next draft and focused the new row),
// those keys run row shortcuts on the task just made (Space completes it).
// Only page.keyboard is used here: fill() would put focus back by itself.
test.describe("task drafts by keyboard", () => {
  test("keeps the caret in the next draft after each Enter", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const suffix = runSuffix("k");
    const parent = `Parent ${suffix}`;
    const titles = {
      subtasks: [`Pack bags ${suffix}`, `Call mom ${suffix}`],
      topLevel: [`Buy stamps ${suffix}`, `Fix sink ${suffix}`],
    };

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await addTask(page, parent, parent);

    const typeTwo = async (pair: string[], input: Locator) => {
      await expect(input).toBeFocused();
      for (const title of pair) {
        await page.keyboard.type(title);
        await page.keyboard.press("Enter");
        await expect(rowByText(page, title)).toBeVisible();
      }
      await expect(input).toBeFocused();
    };
    const draft = page
      .getByTestId("task-inline-create-row")
      .locator("input")
      .first();

    // Two subtasks.
    await rowByText(page, parent)
      .getByRole("button", { name: `Actions for ${parent}` })
      .click();
    await page.getByRole("menuitem", { name: "Add subtask" }).click();
    await typeTwo(titles.subtasks, draft);
    await page.keyboard.press("Escape");

    // Two top-level tasks: rows are ranked, so `n` opens quick add.
    // Escape selected the last subtask; ArrowLeft selects its parent.
    await page.keyboard.press("ArrowLeft");
    await expect(rowByText(page, parent)).toBeFocused();
    await page.keyboard.press("n");
    await typeTwo(titles.topLevel, quickAdd(page));

    for (const title of [...titles.subtasks, ...titles.topLevel]) {
      await expect(
        rowByText(page, title).getByRole("button", {
          name: `Mark "${title}" done`,
        }),
      ).toBeVisible();
    }
  });
});
