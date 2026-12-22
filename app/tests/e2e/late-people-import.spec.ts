import { expect, test, type Page } from "@playwright/test";
import { uniqueSuffix } from "./helpers/fixtures";
import { waitForAppReady } from "./helpers/readiness";
import { holdNextServerAction, settled } from "./helpers/server-actions";

// Every case holds a real reply, lets the person do the next thing, and only
// then lets the older reply through.

/** Uploads a CSV on the import page and returns its name. */
const upload = async (page: Page, name: string, csv: string) => {
  await page.goto("/people/import");
  await waitForAppReady(page);
  const file = `${name}-${uniqueSuffix()}.csv`;
  await page.locator("#import-file").setInputFiles({
    name: file,
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await expect(shown(page, file)).toBeVisible();
  return file;
};

/** The line above the column mapping, which names the open import. */
const shown = (page: Page, file: string) =>
  page.getByText(new RegExp(`^${file.replaceAll(".", "\\.")} · \\d+ rows`));

const field = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).locator("..").getByRole("combobox");

const pick = async (page: Page, label: string, column: string) => {
  await field(page, label).click();
  const options = page.getByRole("option").filter({ visible: true });
  await options.filter({ hasText: new RegExp(`^${column}$`) }).click();
  await expect(options).toHaveCount(0);
};

test.describe("late people import replies", () => {
  test("the import opened last stays open when an older one arrives after it", async ({
    page,
  }) => {
    const a = await upload(page, "late-a", "Name\nAda Example\n");
    const idA = new URL(page.url()).searchParams.get("id")!;
    const b = await upload(page, "late-b", "Name\nBo Example\n");

    await page.goto("/people/import");
    await waitForAppReady(page);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let asked = 0;
    await page.route("**/_server**", async (route) => {
      const request = route.request();
      const sent = decodeURIComponent(request.url()) + request.postData();
      if (sent.includes(idA)) {
        asked++;
        await held;
      }
      await route.continue();
    });
    await page.getByRole("link", { name: a }).click();
    await expect.poll(() => asked).toBe(1);
    await page.getByRole("link", { name: b }).click();
    await expect(shown(page, b)).toBeVisible();

    const reply = page.waitForResponse((r) =>
      decodeURIComponent(r.url()).includes(idA),
    );
    release();
    await (await reply).finished();
    await page.waitForTimeout(300);
    await expect(shown(page, b)).toBeVisible();
    await expect(shown(page, a)).toHaveCount(0);
  });

  test("two quick column changes are both kept", async ({ page }) => {
    await upload(
      page,
      "late-map",
      "Name,Work,Home\nAda Example,a@example.com,b@example.com\n",
    );
    const first = await holdNextServerAction(page, "setImportMappingAction");
    await pick(page, "Location", "Work");
    await first.request;
    await pick(page, "Summary", "Home");
    first.release();
    await settled(first);
    await expect(field(page, "Location")).toContainText("Work");
    await expect(field(page, "Summary")).toContainText("Home");
  });

  test("leaving an import returns to the list, and Back shows its saved columns", async ({
    page,
  }) => {
    const file = await upload(page, "late-back", "Name,Work\nAda Example,x\n");
    await page.reload();
    await waitForAppReady(page);
    await pick(page, "Location", "Work");
    await expect(field(page, "Location")).toContainText("Work");

    await page.getByRole("link", { name: "Import", exact: true }).click();
    await expect(page.getByRole("link", { name: file })).toBeVisible();
    await expect(shown(page, file)).toHaveCount(0);

    await page.goBack();
    await expect(shown(page, file)).toBeVisible();
    await expect(field(page, "Location")).toContainText("Work");
  });
});
