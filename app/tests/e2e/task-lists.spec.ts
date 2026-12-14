import { expect, test, type Page } from "@playwright/test";
import { ensureAuthed } from "./helpers/auth";
import { waitForAppReady } from "./helpers/readiness";
import { isServerFn } from "./helpers/server-fn-id";

const rowByText = (page: Page, text: string) =>
  page.locator("[data-testid^='task-row-']").filter({ hasText: text }).first();

const labelsNav = (page: Page) =>
  page.getByRole("navigation", { name: "Task labels" });

const quickAdd = (page: Page) => page.getByTestId("task-quick-add-input");

const addTask = async (page: Page, title: string) => {
  await quickAdd(page).fill(title);
  await quickAdd(page).press("Enter");
  await expect(rowByText(page, title)).toBeVisible();
  await expect(quickAdd(page)).toHaveValue("");
};

/** Retries the menu: a row refresh after a save can close it again. */
const openRowMenuItem = async (page: Page, task: string, item: string) => {
  const menuItem = page.getByRole("menuitem", { name: item });
  await expect(async () => {
    if (!(await menuItem.isVisible())) {
      await rowByText(page, task)
        .getByRole("button", { name: `Actions for ${task}` })
        .click();
    }
    await menuItem.click({ timeout: 2_000 });
  }).toPass();
};

test.describe("tasks page", () => {
  test.describe.configure({ mode: "serial" });

  test("inline task title editing preserves native left/right cursor movement and selection", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const suffix = Date.now().toString().slice(-6);
    // Long enough to wrap, which a one-line editor would collapse.
    const taskName = `Alpha Beta ${suffix} ${"then confirm the balance ".repeat(8)}end`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("tasks-page")).toBeVisible();

    // Hold the refetch that follows the add until the title editor is open:
    // a refetch used to remount every row and close the editor.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const isTreeFetch = (headers: Record<string, string>) =>
      isServerFn(headers["x-server-id"], "fetchTaskTree");
    await page.route("**/_server**", async (route) => {
      if (isTreeFetch(route.request().headers())) await held;
      await route.continue();
    });
    await addTask(page, taskName);

    const rowHeight = async () =>
      (await rowByText(page, taskName).boundingBox())?.height;
    const restingHeight = await rowHeight();
    await rowByText(page, taskName).getByText(taskName).click();

    const input = page.locator("[data-testid^='task-inline-input-']").first();
    await expect(input).toBeVisible();
    expect(await rowHeight()).toBe(restingHeight);
    const refetched = page.waitForResponse((res) =>
      isTreeFetch(res.request().headers()),
    );
    release();
    await refetched;
    await page.unroute("**/_server**");
    await expect(input).toBeFocused();

    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() =>
        input.evaluate((el: HTMLTextAreaElement) => ({
          start: el.selectionStart,
          end: el.selectionEnd,
        })),
      )
      .toEqual({ start: 4, end: 4 });

    await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
    await page.keyboard.press("Shift+ArrowLeft");
    await expect
      .poll(() =>
        input.evaluate((el: HTMLTextAreaElement) => ({
          start: el.selectionStart,
          end: el.selectionEnd,
        })),
      )
      .toEqual({ start: 4, end: 5 });
  });

  test("edits tasks and labels: inline title, Edit details, and the label editor's rename, merge and remove", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const suffix = Date.now().toString().slice(-6);
    const rootA = `Root A ${suffix}`;
    const rootARenamed = `Root A Updated ${suffix}`;
    const rootB = `Root B ${suffix}`;
    const planning = `planning-${suffix}`;
    const focus = `focus-${suffix}`;
    const projectX = `project-x-${suffix}`;
    const deepFocus = `deep-focus-${suffix}`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await expect(page.getByTestId("tasks-page")).toBeVisible();

    await addTask(page, rootA);
    await addTask(page, rootB);
    await quickAdd(page).press("Escape");

    await rowByText(page, rootA).getByText(rootA).click();
    await page
      .locator("[data-testid^='task-inline-input-']")
      .fill(`${rootARenamed} #${planning}`);
    await page.keyboard.press("Enter");
    await expect(rowByText(page, rootARenamed)).toContainText(`#${planning}`);
    await expect(
      page.locator("[data-testid^='task-inline-input-']"),
    ).toHaveCount(0);

    await openRowMenuItem(page, rootB, "Edit details");
    const dialog = page.getByTestId("task-edit-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "In progress" }).click();
    await page.getByTestId("task-due-date-input").fill("2026-04-15");
    await page.getByTestId("task-duration-input").fill("90");
    await dialog.getByRole("button", { name: "Advanced details" }).click();
    // Labels are stored in kebab-case.
    await page
      .getByTestId("task-tags-input")
      .fill(`Focus ${suffix}, ${projectX}`);
    await page.getByTestId("task-meta-input").fill("owner: qa\npriority: p1");
    await page.getByTestId("task-save-button").click();
    await expect(dialog).toBeHidden();

    const rootBRow = rowByText(page, rootB);
    await expect(
      rootBRow.locator("[data-testid^='task-status-']"),
    ).toHaveAttribute("data-status", "started");
    await expect(
      rootBRow.locator("[data-testid^='task-due-']"),
    ).toHaveAttribute("title", /Apr 15/);
    await expect(rootBRow).toContainText("1h 30m");
    await expect(rootBRow).toContainText(`#${focus}`);
    await expect(rootBRow).toContainText(`#${projectX}`);
    // Labels typed on a task join the label list.
    await expect(
      labelsNav(page).getByTestId(`task-label-item-${focus}`),
    ).toBeVisible();

    // Rename a label: the task's chip follows.
    await labelsNav(page).getByTestId("task-label-edit-button").click();
    const editor = page.getByTestId("task-label-editor");
    const name = editor.getByLabel(`Name of #${focus}`);
    await name.fill(deepFocus);
    await name.press("Enter");
    await expect(rootBRow).toContainText(`#${deepFocus}`);
    await expect(editor.getByLabel(`Name of #${deepFocus}`)).toBeVisible();

    // Renaming to another label's name asks, then merges into it.
    const other = editor.getByLabel(`Name of #${projectX}`);
    await other.fill(deepFocus);
    await other.press("Enter");
    await editor.getByRole("button", { name: "Merge" }).click();
    await expect(editor.getByLabel(`Name of #${projectX}`)).toHaveCount(0);
    await expect(rootBRow).not.toContainText(`#${projectX}`);
    // The open dialog hides the page from roles, so match the chip by text.
    await expect(
      rootBRow.locator("button", { hasText: `#${deepFocus}` }),
    ).toHaveCount(1);

    // Remove takes the label off its tasks.
    await editor.getByRole("button", { name: `Remove #${planning}` }).click();
    await editor.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(editor.getByLabel(`Name of #${planning}`)).toHaveCount(0);
    await expect(rowByText(page, rootARenamed)).not.toContainText(
      `#${planning}`,
    );

    // A new label with a meaning shows in the sidebar.
    const fresh = `fresh-${suffix}`;
    await editor.getByTestId("task-label-new-name").fill(fresh);
    await editor.getByLabel("New label meaning").fill("Brand new");
    await editor.getByTestId("task-label-add").click();
    await expect(editor.getByLabel(`Name of #${fresh}`)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      labelsNav(page).getByTestId(`task-label-item-${fresh}`),
    ).toHaveAttribute("title", "Brand new");

    await openRowMenuItem(page, rootB, "Edit details");
    await page.getByTestId("task-delete-button").click();
    await expect(rowByText(page, rootB)).toHaveCount(0);
  });

  test("a slow inline create does not take over after the user moves on", async ({
    page,
  }) => {
    const suffix = Date.now().toString().slice(-6);
    const first = `First ${suffix}`;
    const second = `Second ${suffix}`;
    const created = `Created ${suffix}`;

    await ensureAuthed(page);
    await page.goto("/tasks");
    await waitForAppReady(page);
    await addTask(page, first);
    await addTask(page, second);

    // Open a subtask draft under the first task.
    await openRowMenuItem(page, first, "Add subtask");
    const draft = page.getByTestId("task-inline-create-row");
    await draft.getByLabel("New task title").fill(created);

    // Hold the insert so an edit can open while it runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/_server**", async (route) => {
      if (isServerFn(route.request().headers()["x-server-id"], "createTask")) {
        await held;
      }
      await route.continue();
    });
    await draft.getByLabel("New task title").press("Enter");
    await rowByText(page, second).getByText(second).click();
    const editInput = page.locator("[data-testid^='task-inline-input-']");
    await expect(editInput).toHaveValue(second);

    release();
    // The late result must not move the selection, close the open edit, or
    // reopen the draft row.
    await expect(rowByText(page, created)).toBeVisible();
    await expect(
      page.getByRole("treeitem", { selected: true }).locator(editInput),
    ).toHaveValue(second);
    await expect(draft).toHaveCount(0);
  });
});
