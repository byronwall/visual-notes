import { describe, expect, it } from "vitest";
import { contentFromMarkdown } from "./note-content";

describe("contentFromMarkdown", () => {
  it("parses markdown into blocks", () => {
    const content = contentFromMarkdown("# Title");
    expect(content.content?.[0].type).toBe("heading");
    expect(content.content?.[0].attrs?.id).toBeTruthy();
  });
});
