// Makes the rules of a git command from the options with which it only prints. git also takes a shortened long option; one that is not spelled out is not known.

import { type ReadsOnly, withOptions } from "./tool-rules.ts";

interface GitOptions {
  /** A pattern of the short options, with the value that is glued to one. */
  short?: string;
  /** Long options, each also with `=` and a value. */
  long: string;
  /** A pattern of the short options whose value is the next word. */
  shortValued?: string;
  /** Long options whose value may be the next word. */
  valued?: string;
}

const oneOf = (patterns: readonly (string | undefined)[]): RegExp =>
  new RegExp(
    `^(?:${patterns.filter((one) => one !== undefined).join("|")})$`,
    "s",
  );
const long = (names: string): string => `--(?:${names.replaceAll(" ", "|")})`;

/** The rules of a git command that only prints with these options. */
export function printsWith(options: GitOptions): ReadsOnly {
  const valued =
    options.valued === undefined ? undefined : long(options.valued);
  const flags = oneOf([
    "--",
    options.short,
    `${long(options.long)}(?:=.*)?`,
    valued === undefined ? undefined : `${valued}=.*`,
  ]);
  return valued === undefined
    ? withOptions({ flags })
    : withOptions({ flags, values: oneOf([valued, options.shortValued]) });
}
