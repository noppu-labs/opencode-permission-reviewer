// How the delimiters of a command's here-documents are written.

const WRITTEN = /<<(-?)[ \t]*(?:'(\w+)'|"(\w+)"|\\(\w+))(?=[\s;|&<>]|$)/g;
const OPENED = /<<(-?)(\w+) <HEREDOC:sha256:[a-f0-9]{12}>/g;

/** A line end is added after a here-document that ends the command. */
const linesOf = (text: string): string[] => text.replace(/\n$/, "").split("\n");

/** Whether every delimiter is written as `'WORD'`, `"WORD"` or `\WORD`.
 *  `sanitized` is `command` with a mark in place of each here-document. */
export function hasPlainDelimiters(
  command: string,
  sanitized: string,
): boolean {
  const lines = linesOf(command);
  let at = 0;
  for (const line of linesOf(sanitized)) {
    const written = lines[at++]?.replace(WRITTEN, "<<$1'$2$3$4'");
    if (written !== line.replace(OPENED, "<<$1'$2'")) return false;
    for (const [, tabs, end] of line.matchAll(OPENED)) {
      const isEnd = (text: string): boolean =>
        (tabs ? text.replace(/^\t+/, "") : text) === end;
      while (at < lines.length && !isEnd(lines[at] as string)) at++;
      at++;
    }
  }
  return at === lines.length;
}
