// How the delimiters of a command's here-documents are written.

import type { HeredocExtraction } from "../../analysis/capability/heredoc/heredoc-extractor.ts";

const WRITTEN = /<<(-?)[ \t]*(?:'(\w+)'|"(\w+)"|\\(\w+))/g;
const OPENED = /<<(-?)(\w+) (<HEREDOC:sha256:[a-f0-9]{12}>)/g;

/** A line end is added after a here-document that ends the command. */
const linesOf = (text: string): string[] => text.replace(/\n$/, "").split("\n");

/** Whether every delimiter in `command` is written as `'WORD'`, `"WORD"` or
 *  `\WORD`. The lines are read next to those of `read`, whose texts have to be
 *  the same: a here-document that starts on a continued line is not known. */
export function hasPlainDelimiters(
  command: string,
  { heredocs, sanitizedCommand, scripts }: HeredocExtraction,
): boolean {
  const lines = linesOf(command);
  let at = 0;
  const isNext = (tabs: string, end: string, mark: string): boolean => {
    let text = "";
    for (; at < lines.length; at++) {
      const line = lines[at] as string;
      const shown = tabs ? line.replace(/^\t+/, "") : line;
      if (shown === end) break;
      text += `${shown}\n`;
    }
    at++;
    return scripts.get(mark)?.includes(text) === true;
  };
  return (
    heredocs.every(({ expansionDisabled }) => expansionDisabled) &&
    linesOf(sanitizedCommand).every((line) => {
      const written = lines[at++]?.replace(WRITTEN, "<<$1'$2$3$4'");
      return (
        written === line.replace(OPENED, "<<$1'$2'") &&
        [...line.matchAll(OPENED)].every(([, tabs = "", end = "", mark = ""]) =>
          isNext(tabs, end, mark),
        )
      );
    })
  );
}
