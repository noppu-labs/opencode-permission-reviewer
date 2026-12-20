import { expect, test } from "bun:test";
import { reviewerLocationTargets } from "../src/modules/review/services/reviewer-location-targets.ts";

test("lists each base and the loaded entries from its parent up to home", () => {
  const targets = reviewerLocationTargets("/h/u");
  expect(targets).toContain(
    "/h/u/.local/share/opencode/permission-reviewer-isolated",
  );
  expect(targets).toContain(
    "/h/u/.local/share/opencode/permission-reviewer-isolated-v2",
  );
  for (const dir of [
    "/h/u",
    "/h/u/.local",
    "/h/u/.local/share",
    "/h/u/.local/share/opencode",
  ]) {
    for (const name of [
      "AGENTS.md",
      "CLAUDE.md",
      "CONTEXT.md",
      "opencode.json",
      "opencode.jsonc",
      ".opencode",
    ]) {
      expect(targets).toContain(`${dir}/${name}`);
    }
  }
  expect(targets).not.toContain("/h/AGENTS.md");
});
