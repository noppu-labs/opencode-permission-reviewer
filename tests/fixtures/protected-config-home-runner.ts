// Reads a JSON array of { command, start, root?, workdir? } from stdin and prints, for each, whether the protected-config guard routes it.
// Spawned by tests/protected-config-relative.test.ts with HOME set at launch, since the guard expands `~` through os.homedir().

import { homedir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../../src/kernel/permission-request.ts";
import { touchesProtectedConfig } from "../../src/modules/review/services/protected-config.ts";

interface Row {
  command: string;
  start: string | null;
  /** The worktree root, `start` when it is left out. */
  root?: string;
  workdir?: string;
}

function requestFor({ command, workdir }: Row): PermissionRequest {
  return {
    id: "r",
    sessionID: "s",
    permission: "bash",
    patterns: [command],
    always: [],
    metadata: workdir === undefined ? { command } : { command, workdir },
  };
}

const rows = JSON.parse(await Bun.stdin.text()) as Row[];
const global = join(homedir(), ".config/opencode/permission-reviewer.jsonc");
const answers = rows.map((row) =>
  touchesProtectedConfig(
    requestFor(row),
    global,
    row.start === null ? [] : [row.start, row.root ?? row.start],
  ),
);
console.log(JSON.stringify(answers));
