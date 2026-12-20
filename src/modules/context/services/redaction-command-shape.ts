// Whether secret redaction changed how the pending shell command parses, so the reviewer reads a different command than the one that runs.

import { parseCommand } from "../../analysis/capability/command-parser.ts";
import { doubleQuoteEnd } from "../../analysis/capability/heredoc/delimited-substitution-end.ts";
import { extractHeredocs } from "../../analysis/capability/heredoc/heredoc-extractor.ts";

const MARKER = "[REDACTED:";

// The commands the shell runs, in order, with the separators between them
// and each command's redirections. A marker at command position changes a
// command word; a redacted span that took `;`, `|`, `&&`, a line break or a
// redirection with it drops a separator, a redirection or the command after
// it. Arguments, quoted text and heredoc bodies read as data are not part of
// the shape, so a key or token redacted there leaves it unchanged.
// The index after the `'` that closes an ANSI-C `$'…'` string, or -1.
function ansiQuoteEnd(text: string, start: number): number {
  let at = start;
  while (at < text.length && text.charAt(at) !== "'")
    at += text.charAt(at) === "\\" ? 2 : 1;
  return at < text.length ? at + 1 : -1;
}

// The index after the quote that opens at `index` closes, or -1.
function quoteEnd(text: string, index: number): number {
  if (text.charAt(index) === '"') return doubleQuoteEnd(text, index + 1);
  if (text.charAt(index - 1) === "$") return ansiQuoteEnd(text, index + 1);
  const close = text.indexOf("'", index + 1);
  return close < 0 ? -1 : close + 1;
}

// The index after the construct at `at`: an escape, a comment, a quote, or
// one character. -1 when a quote opens there and never closes.
function stepPast(text: string, at: number): number {
  const c = text.charAt(at);
  if (c === "\\") return at + 2;
  if (c === "'" || c === '"') return quoteEnd(text, at);
  if (c === "#" && /^$|[\s;&|()]/.test(text.charAt(at - 1))) {
    const end = text.indexOf("\n", at);
    return end < 0 ? text.length : end;
  }
  return at + 1;
}

// Whether a quote outside comments never closes. The text has its heredoc
// bodies removed, so a quote inside one does not count.
function hasUnclosedQuote(text: string): boolean {
  for (let at = 0; at < text.length; ) {
    at = stepPast(text, at);
    if (at < 0) return true;
  }
  return false;
}

// A heredoc that never closes (a CRLF delimiter line is not its delimiter)
// or an unclosed quote: the parser then reads data where the shell may run
// commands, so the command counts as changed.
function commandShape(command: string): string {
  const heredocs = extractHeredocs(command);
  if (heredocs.unterminated || hasUnclosedQuote(heredocs.sanitizedCommand))
    throw new Error("command not readable to its end");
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
