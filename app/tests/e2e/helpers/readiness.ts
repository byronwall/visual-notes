import { expect, type Page } from "@playwright/test";

/**
 * Waits for the app's readiness marker, which `app.tsx` sets only after every
 * server-rendered node (including late-streamed Suspense content) is hydrated.
 * Clicking earlier can land on inert SSR markup that Solid then replaces.
 */
export const waitForAppReady = (page: Page) =>
  // Wide slack: a cold dev server compiles a route on its first visit, which can
  // pass 5 s on a CI machine.
  expect(page.locator("html")).toHaveAttribute("data-app-hydrated", "true", {
    timeout: 20_000,
  });
