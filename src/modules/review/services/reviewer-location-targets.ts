import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  V1_REVIEWER_BASE,
  V2_REVIEWER_BASE,
} from "../../../kernel/reviewer-locations.ts";
import { physicalPath } from "./protected-config-reach.ts";

// Instruction and config files a reviewer session loads from its directory
// and the directories above it.
const SESSION_LOADED_ENTRIES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CONTEXT.md",
  "opencode.json",
  "opencode.jsonc",
  ".opencode",
];

/** Each reviewer base, and the entries a reviewer session there loads from
 *  every directory above the base, up to `home`, also with links resolved. */
export function reviewerLocationTargets(home: string = homedir()): string[] {
  const found: string[] = [];
  for (const base of [V1_REVIEWER_BASE, V2_REVIEWER_BASE]) {
    const directory = join(home, base.slice(2));
    found.push(directory);
    for (let dir = dirname(directory); ; dir = dirname(dir)) {
      for (const name of SESSION_LOADED_ENTRIES) found.push(join(dir, name));
      if (dir === home || dirname(dir) === dir) break;
    }
  }
  return [...new Set(found.flatMap((path) => [path, physicalPath(path)]))];
}
