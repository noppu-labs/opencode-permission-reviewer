import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { touchesProtectedConfig } from "../src/modules/review/services/protected-config.ts";
import { reviewerLocationTargets } from "../src/modules/review/services/reviewer-location-targets.ts";
import { request } from "./helpers.ts";

const GLOBAL = join(
  homedir(),
  ".config",
  "opencode",
  "permission-reviewer.jsonc",
);

const bashRequest = (command: string): ReturnType<typeof request> =>
  request({
    permission: "bash",
    patterns: [command],
    metadata: { command },
    always: [],
  });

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

describe("files a reviewer session loads, against the real home", () => {
  test.each([
    "echo x > ~/AGENTS.md",
    "cp notes.md ~/.local/CLAUDE.md",
    "echo x > ~/.local/share/CONTEXT.md",
    "echo {} > ~/.local/share/opencode/opencode.json",
    "mkdir -p ~/.opencode/plugins",
    "echo x > ~/.opencode/plugins/x.js",
    "echo {} > $HOME/opencode.jsonc",
    "echo x > ~/.local/share/opencode/permission-reviewer-isolated/reviewer-isolation.js",
    "echo x > ~/.local/share/opencode/permission-reviewer-isolated-v2/opencode-reviewer-1-x/AGENTS.md",
  ])("%s is routed", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(true);
  });

  test("an edit of the home AGENTS.md is routed", () => {
    const pending = request({
      permission: "edit",
      patterns: [],
      metadata: { filepath: join(homedir(), "AGENTS.md") },
      always: [],
    });
    expect(touchesProtectedConfig(pending, GLOBAL)).toBe(true);
  });

  test.each([
    "echo x > ~/notes/AGENTS.md",
    "echo x > ~/.local/share/opencode/storage/x.json",
    "echo x > ~/.local/bin/opencode.json.bak",
  ])("%s is not routed", (command) => {
    expect(touchesProtectedConfig(bashRequest(command), GLOBAL)).toBe(false);
  });
});
