// Whether secret redaction changed how the pending shell command parses, so the reviewer reads a different command than the one that runs.

import { parseCommand } from "../../analysis/capability/command-parser.ts";

const MARKER = "[REDACTED:";

// The commands the shell runs, in order, with the separators between them
// and each command's redirections. A marker at command position changes a
// command word; a redacted span that took `;`, `|`, `&&`, a line break or a
// redirection with it drops a separator, a redirection or the command after
// it. Arguments, quoted text and heredoc bodies read as data are not part of
// the shape, so a key or token redacted there leaves it unchanged.
function commandShape(command: string): string {
  const parsed = parseCommand(command);
  if (parsed.analysisTruncated) throw new Error("command analysis truncated");
  return JSON.stringify([
    parsed.effective.map((tokens) => tokens[0]?.value ?? ""),
    parsed.segments.map((segment) => segment.endedBy ?? ""),
    parsed.redirections.map((list) => list.map((entry) => entry.operator)),
  ]);
}

function stringAt(value: unknown, path: readonly (string | number)[]): unknown {
  let item = value;
  for (const step of path) {
    if (typeof item !== "object" || item === null) return undefined;
    item = (item as Record<string | number, unknown>)[step];
  }
  return item;
}

// The command strings of a section: the command, and every pattern that is
// not the placeholder for it.
function commandPaths(section: unknown): (string | number)[][] {
  const paths: (string | number)[][] = [["metadata", "command"]];
  const patterns = stringAt(section, ["patterns"]);
  if (Array.isArray(patterns))
    for (let index = 0; index < patterns.length; index++)
      paths.push(["patterns", index]);
  return paths;
}

/** Whether redaction in the rendered section `text` changed the shape of a
 *  command string of `section`: compared as written and as the reviewer reads
 *  it. Text that cannot be read back, or a command the parser cannot read in
 *  full, counts as changed. */
export function redactionChangesCommandShape(
  section: unknown,
  text: string,
): boolean {
  if (!text.includes(MARKER)) return false;
  try {
    const shown: unknown = JSON.parse(text);
    return commandPaths(section).some((path) => {
      const written = stringAt(section, path);
      if (typeof written !== "string") return false;
      const read = stringAt(shown, path);
      if (read === written) return false;
      return (
        typeof read !== "string" || commandShape(read) !== commandShape(written)
      );
    });
  } catch {
    return true;
  }
}
