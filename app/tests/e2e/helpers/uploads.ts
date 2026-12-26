import type { Page } from "@playwright/test";

/** Drops one file on the open note and holds the server's answer to its upload. */
export const dropHeldFile = async (page: Page, name: string, type: string) => {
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
