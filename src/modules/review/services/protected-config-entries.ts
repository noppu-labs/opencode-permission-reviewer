// The entry names the protected-config rule knows: what a reviewer session loads and what OpenCode reads from its config directory.

/** Instruction and config files a reviewer session loads from its directory
 *  and the directories above it. */
export const SESSION_LOADED_ENTRIES: readonly string[] = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTEXT.md",
  "opencode.json",
  "opencode.jsonc",
  ".opencode",
];

/** Files OpenCode reads from its config directory. One may be a link into a
 *  dotfiles repository, which then holds the real file outside the directory. */
export const LINKED_ENTRIES: readonly string[] = [
  "permission-reviewer.jsonc",
  "opencode.json",
  "opencode.jsonc",
  "config.json",
  "tui.json",
  "plugin",
  "plugins",
];
