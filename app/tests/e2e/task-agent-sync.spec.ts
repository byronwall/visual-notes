import { expect, test, type Page } from "@playwright/test";
import { callMcpTool, mcpToken } from "./helpers/mcp";
import { waitForAppReady } from "./helpers/readiness";

// An agent's task writes show up on an open Tasks page, and grouping by
// source puts them under "From agents".

const rowByText = (page: Page, text: string) =>
  page.locator("[data-testid^='task-row-']").filter({ hasText: text }).first();

test.describe("tasks with an agent", () => {
  test.skip(!mcpToken(), "set MCP_DEV_TOKEN to drive /mcp");

  test("shows agent tasks live and groups them by source", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const suffix = Date.now().toString().slice(-6);
    const parent = await callMcpTool(request, "tasks_create", {
      title: `Plan launch ${suffix}`,
    });
    await callMcpTool(request, "tasks_create", {
      parentTaskId: parent.id,
      title: `Draft notes ${suffix}`,
    });

    await page.goto("/tasks?group=source");
    await waitForAppReady(page);
    await expect(page.locator("html")).toHaveAttribute(
      "data-note-live",
      "open",
    );
    await expect(
      page
        .getByTestId("task-tree-source-agent")
        .locator("[data-testid^='task-row-']")
        .filter({ hasText: `Plan launch ${suffix}` }),
    ).toBeVisible();

    // A task the agent adds while the page is open appears without a reload.
    await callMcpTool(request, "tasks_create", {
      title: `Agent added ${suffix}`,
    });
    await expect(rowByText(page, `Agent added ${suffix}`)).toBeVisible();
    await callMcpTool(request, "tasks_update", {
      updates: [{ id: parent.id, status: "started" }],
    });
    await expect(page.getByTestId(`task-status-${parent.id}`)).toHaveAttribute(
      "data-status",
      "started",
    );
    expect(errors).toEqual([]);
  });
});
