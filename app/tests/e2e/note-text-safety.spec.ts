import { expect, test, type Page, type Route } from "@playwright/test";
import { createNoteFixture, uniqueSuffix } from "./helpers/fixtures";
import { waitForAppReady } from "./helpers/readiness";
import { isServerFn } from "./helpers/server-fn-id";
import { holdNextServerAction, settled } from "./helpers/server-actions";

// Silent text loss is the worst failure in this app. The first test covers a
// save that fails until the network returns. The second covers Esc in New note.

test("a failed save retries by itself and survives a reload", async ({
  page,
}) => {
  const title = `Save retry ${uniqueSuffix()}`;
  const noteId = await createNoteFixture(page, {
    title,
    markdown: `# ${title}\n\nBody line.`,
  });
  await page.goto(`/docs/${noteId}`);
  await waitForAppReady(page);
  const editor = page.locator(".ProseMirror");
  await editor.getByText("Body line.").click();
  await page.keyboard.press("End");

  const block = (route: { abort: () => Promise<void> }) => route.abort();
  await page.route("**/_server*", block);
  await page.keyboard.type(" kept text");
  const failed = page.getByRole("button", { name: /Couldn't save/ });
  await expect(failed).toBeVisible();

  await page.unroute("**/_server*", block);
  await expect(failed).toBeHidden({ timeout: 35_000 });

  await page.reload();
  await waitForAppReady(page);
  await expect(editor).toContainText("Body line. kept text");
});

test("Esc asks before it drops text in New note", async ({ page }) => {
  await page.goto("/");
  await waitForAppReady(page);
  await page.getByRole("button", { name: "New note" }).first().click();
  const dialog = page.getByRole("dialog");
  const editor = dialog.locator(".ProseMirror");
  await expect(editor).toBeFocused();

  await page.keyboard.type("Draft title");
  await page.keyboard.press("Escape");
  const prompt = dialog.getByRole("alert");
  await expect(prompt).toContainText("Discard this note?");
  await page.keyboard.press("Escape");
  await expect(prompt).toBeHidden();
  await expect(editor).toContainText("Draft title");

  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toBeHidden();
});

test("retries after several failed saves when the connection returns", async ({
  page,
}) => {
  const noteId = await createNoteFixture(page, {
    title: `Offline ${uniqueSuffix()}`,
    markdown: "Offline body.",
  });
  await page.goto(`/docs/${noteId}`);
  await waitForAppReady(page);
  const editor = page.locator(".ProseMirror");
  await expect(editor).toContainText("Offline body.");
  let attempts = 0;
  const block = async (route: Route) => {
    if (route.request().method() === "POST") attempts++;
    await route.abort();
  };
  await page.route("**/_server*", block);
  await editor.getByText("Offline body.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" held through failures");
  await expect
    .poll(() => attempts, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(editor).toContainText("held through failures");
  await page.unroute("**/_server*", block);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("button", { name: /Couldn't save/ })).toBeHidden({
    timeout: 15_000,
  });
  await page.reload();
  await waitForAppReady(page);
  await expect(editor).toContainText("Offline body. held through failures");
});

test("a late save acknowledgement does not mark newer text saved", async ({
  page,
}) => {
  const noteId = await createNoteFixture(page, {
    title: `Late save ${uniqueSuffix()}`,
    markdown: "First body.",
  });
  await page.goto(`/docs/${noteId}`);
  await waitForAppReady(page);
  const editor = page.locator(".ProseMirror");
  const held = await holdNextServerAction(page, "saveDocContent", [
    "first edit",
  ]);
  await editor.getByText("First body.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" first edit");
  await held.request;
  await page.keyboard.type(" second edit");
  held.release();
  await expect(page.getByText("Saved just now")).toBeVisible({
    timeout: 15_000,
  });
  await page.reload();
  await waitForAppReady(page);
  await expect(editor).toContainText("First body. first edit second edit");
});

test("a blocked read on an embedded collection keeps the draft", async ({
  page,
}) => {
  const noteId = await createNoteFixture(page, {
    title: `Embed read ${uniqueSuffix()}`,
    markdown: "Body line.",
  });
  await page.goto(`/docs/${noteId}`);
  await waitForAppReady(page);
  const editor = page.locator(".ProseMirror");
  await editor.getByText("Body line.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/collection");
  await page.keyboard.press("Enter");
  const search = page.getByLabel("Search collections");
  await search.fill(`Embed ${uniqueSuffix()}`);
  await search.press("Enter");
  await expect(
    editor.locator("[data-collection-view]:not([data-collection-view=''])"),
  ).toBeVisible();
  await expect(page.getByText(/^Saved/)).toBeVisible();

  const blockRead = (route: Route) =>
    isServerFn(
      route.request().headers()["x-server-id"],
      "fetchCollectionViewBundle",
    )
      ? route.abort()
      : route.continue();
  await page.route("**/_server*", blockRead);
  await page.reload();
  await waitForAppReady(page);

  const embed = editor.locator("[data-collection-embed]");
  await expect(embed).toContainText("Couldn't load this view");
  await editor.getByText("Body line.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" draft line");
  await expect(editor).toContainText("Body line. draft line");
  await expect(page.getByText("Something went wrong")).toBeHidden();

  await page.unroute("**/_server*", blockRead);
  await embed.getByRole("button", { name: "Retry" }).click();
  await expect(
    embed.getByRole("link", { name: "Open collection" }),
  ).toBeVisible();
  await expect(editor).toContainText("Body line. draft line");
});

test.describe("switching notes", () => {
  const openPair = async (page: Page) => {
    const nextId = await createNoteFixture(page, {
      title: `Switch next ${uniqueSuffix()}`,
      markdown: "Next body.",
    });
    const noteId = await createNoteFixture(page, {
      title: `Switch first ${uniqueSuffix()}`,
      markdown: "First body.",
    });
    await page.goto(`/docs/${noteId}`);
    await waitForAppReady(page);
    return { noteId, nextId };
  };
  // A note link click sends this event.
  const follow = (page: Page, id: string) =>
    page.evaluate((href) => {
      window.dispatchEvent(
        new CustomEvent("note-link:navigate", { detail: href }),
      );
    }, `/docs/${id}`);

  test("Undo does not bring the previous note's text back", async ({
    page,
  }) => {
    const { nextId } = await openPair(page);
    const editor = page.locator(".ProseMirror");
    await expect(editor).toContainText("First body.");
    await follow(page, nextId);
    await editor.getByText("Next body.").click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Next body.");
    await page.keyboard.press("End");
    await page.keyboard.type(" typed");
    await expect(editor).toHaveText("Next body. typed");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Next body.");
  });

  test("a link to a block in another note scrolls to it", async ({ page }) => {
    const longId = await createNoteFixture(page, {
      title: `Switch long ${uniqueSuffix()}`,
      markdown: Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join("\n\n"),
    });
    const editor = page.locator(".ProseMirror");
    await page.goto(`/docs/${longId}`);
    await waitForAppReady(page);
    const blockId = await editor
      .locator("p", { hasText: "Line 50." })
      .getAttribute("data-id");
    expect(blockId).toBeTruthy();
    await openPair(page);
    await follow(page, `${longId}#b-${blockId}`);
    await expect(editor.getByText("Line 50.")).toBeInViewport();
  });

  test("a slow save from an earlier visit keeps its text", async ({ page }) => {
    const { noteId, nextId } = await openPair(page);
    const editor = page.locator(".ProseMirror");
    const held = await holdNextServerAction(page, "saveDocContent", [
      "first visit",
    ]);
    await editor.getByText("First body.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" first visit");
    await held.request;
    await follow(page, nextId);
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(editor).toContainText("Next body.");
    await follow(page, noteId);
    await expect(editor).toHaveText("First body.");

    // The save lands under an editor that loaded the text from before it.
    held.release();
    await settled(held);
    await editor.locator("p").first().click();
    await page.keyboard.press("ControlOrMeta+ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second visit");
    await expect(page.getByText("Saved just now")).toBeVisible({
      timeout: 15_000,
    });
    await page.reload();
    await waitForAppReady(page);
    await expect(editor).toContainText("First body. first visit");
    await expect(editor).toContainText("second visit");
  });

  /** Drops one file on the note and holds the server's answer to its upload. */
  const dropHeldFile = async (page: Page, name: string, type: string) => {
    let answer!: (ok: boolean) => void;
    const outcome = new Promise<boolean>((resolve) => (answer = resolve));
    let started!: () => void;
    const upload = new Promise<void>((resolve) => (started = resolve));
    await page.route(/\/api\/doc-(files|images)$/, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      started();
      if (await outcome) return route.continue();
      return route.fulfill({ status: 400, json: { error: "Refused" } });
    });
    const line = page.locator(".ProseMirror p").first();
    const box = (await line.boundingBox())!;
    await page.evaluate(
      async ({ x, y, name, type }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 8;
        const png = await new Promise<Blob>((resolve) =>
          canvas.toBlob((blob) => resolve(blob!), "image/png"),
        );
        const dt = new DataTransfer();
        const body = type === "image/png" ? png : "%PDF-1.4";
        dt.items.add(new File([body], name, { type }));
        const target = document.querySelector(".ProseMirror")!;
        for (const kind of ["dragenter", "dragover", "drop"]) {
          target.dispatchEvent(
            new DragEvent(kind, {
              dataTransfer: dt,
              clientX: x,
              clientY: y,
              bubbles: true,
              cancelable: true,
            }),
          );
        }
      },
      { x: box.x + 1, y: box.y + box.height / 2, name, type },
    );
    await upload;
    return answer;
  };

  for (const { name, type, stored } of [
    {
      name: "held.pdf",
      type: "application/pdf",
      stored: "[data-file-attachment]",
    },
    {
      name: "held.png",
      type: "image/png",
      stored: "img[src*='/api/doc-images/']",
    },
  ]) {
    test(`leaving waits for the upload of ${name}`, async ({ page }) => {
      const { noteId, nextId } = await openPair(page);
      const editor = page.locator(".ProseMirror");
      const answer = await dropHeldFile(page, name, type);
      await follow(page, nextId);
      await expect(page.getByText("A file is still uploading")).toBeVisible();

      // The upload lands and saves, then the page goes where the user asked.
      answer(true);
      await expect(editor).toContainText("Next body.", { timeout: 15_000 });
      await follow(page, noteId);
      await expect(editor).toContainText("First body.");
      await expect(editor.locator(stored)).toHaveCount(1);
    });
  }

  test("an upload that fails while the page asks keeps the file", async ({
    page,
  }) => {
    const { nextId } = await openPair(page);
    const editor = page.locator(".ProseMirror");
    const answer = await dropHeldFile(page, "bad.pdf", "application/pdf");
    await follow(page, nextId);
    await expect(page.getByText("A file is still uploading")).toBeVisible();
    answer(false);
    await expect(page.getByText("An upload failed")).toBeVisible();
    await page.getByRole("button", { name: "Stay" }).click();
    await expect(editor).toContainText("First body.");
    await editor.getByRole("button", { name: "Remove" }).click();
    await follow(page, nextId);
    await expect(editor).toContainText("Next body.");
  });
});
