// Directory sets for the working-directory tracker: unions of candidate directories, kept in the
// order each directory was first seen, and the directory a cd, pushd or popd moves to.

import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import { lastNamedIndex, leadingOptions } from "./command-heads.ts";

/** Above this many candidate directories the state collapses to unknown. */
export const MAX_CANDIDATES = 8;

const AMBIGUOUS_AFTER_CD =
  "working directory after cd is conditional or ambiguous";
export const AMBIGUOUS_SUBSHELL =
  "subshell follows cd without a success or failure operator; its working directory is ambiguous";
const RELATIVE_AFTER_UNRESOLVED =
  "relative cd target follows an unresolved working directory";
const EXPANSION = "cd target contains unresolved shell expansion";
const PUSHD_UNTRACKED = "pushd target is not tracked";
const POPD_UNTRACKED = "popd target is not tracked";
const OPTION_UNTRACKED = "cd option may resolve symbolic links";
const CLIMB_UNTRACKED = "cd target through .. may follow a symbolic link";

/** The directories a command may run in. No `list` means unknown; an empty list means no tracked
 *  path reaches the command; one entry is certain; two or more are candidates, one of which is
 *  right. `reason` explains any state that is not certain. Never mutated. */
export interface Where {
  readonly list?: readonly string[];
  readonly reason?: string;
}

export const NOWHERE: Where = { list: [] };

export function unknownWhere(reason: string): Where {
  return { reason };
}

/** The directory universe of one command: the order directories were first seen in, and where
 *  a cd, pushd or popd target leads. A command that changes how a relative or `~` target resolves
 *  (CDPATH, HOME, `set -P`) is made unknown elsewhere (directory-scan.ts, command-heads.ts). */
export class DirectorySpace {
  private readonly order = new Map<string, number>();
  private readonly start: string;

  /** `start` is the start directory as the caller gives it, taken to be canonical (see
   *  `contains`). */
  constructor(start: string) {
    this.start = start;
  }

  at(directory: string): Where {
    return this.whereOf([directory], AMBIGUOUS_AFTER_CD);
  }

  /** Either state may hold. An empty side adds nothing; an unknown side makes the result unknown
   *  with its reason. A union equal to one side keeps that side's reason, otherwise `reason`. */
  join(a: Where, b: Where, reason = AMBIGUOUS_AFTER_CD): Where {
    if (a.list?.length === 0) return b;
    if (b.list?.length === 0) return a;
    if (a.list === undefined) return a;
    if (b.list === undefined) return b;
    const union = this.whereOf([...a.list, ...b.list], reason);
    if (union.list === undefined || union.list.length < 2) return union;
    if (a.reason !== undefined && sameSet(union.list, a.list)) return a;
    if (b.reason !== undefined && sameSet(union.list, b.list)) return b;
    return union;
  }

  /** Either state may hold, always with `reason` when the result is not certain. */
  either(a: Where, b: Where, reason: string): Where {
    const union = this.join(a, b, reason);
    if (union.list?.length === 1 || union.list?.length === 0) return union;
    return union.list === undefined ? { reason } : { list: union.list, reason };
  }

  /** Where a successful `cd` or `pushd` with these arguments goes from `before`. */
  target(verb: string, args: readonly string[], before: Where): Where {
    if (verb === "popd") return { reason: POPD_UNTRACKED };
    if (args.length === 0)
      return {
        reason:
          verb === "pushd"
            ? PUSHD_UNTRACKED
            : "preceding cd target is unresolved",
      };
    const options = leadingOptions(args);
    // A cd option other than `-L` (`-P`, `-e`) resolves symbolic links, which the tracker cannot
    // see; any pushd option is untracked too (`-n` skips the cd).
    if (
      options.some((option) => verb === "pushd" || /[^L]/.test(option.slice(1)))
    )
      return { reason: OPTION_UNTRACKED };
    let values = args.slice(options.length);
    if (values[0] === "--") values = values.slice(1);
    if (options.length > 0 && values.length === 0)
      return { reason: "preceding cd target is unresolved" };
    const [target] = values;
    if (values.length !== 1 || target === undefined)
      return { reason: "cd target is absent or ambiguous" };
    if (verb === "pushd" && /^[+-]/.test(target))
      return { reason: PUSHD_UNTRACKED };
    return this.resolveTarget(target, before);
  }

  private resolveTarget(target: string, before: Where): Where {
    if (UNRESOLVED_EXPANSION.test(target) || target.includes("["))
      return { reason: EXPANSION };
    // `cd -` returns to $OLDPWD.
    if (target === "-") return { reason: "cd - target is not tracked" };
    if (target === "~" || target.startsWith("~/"))
      return this.from([homedir()], target.slice(2));
    if (target.startsWith("~")) return { reason: EXPANSION };
    if (isAbsolute(target)) return this.from(["/"], target);
    if (before.list === undefined) return { reason: RELATIVE_AFTER_UNRESOLVED };
    return this.from(before.list, target);
  }

  // `target` taken logically from each of `bases`. A `..` that leaves a directory entered by
  // name may leave a symbolic link, and where the logical path does not exist cd falls back to
  // the physical one; a `..` from the start directory or above it leaves a real directory.
  private from(bases: readonly string[], target: string): Where {
    const directories: string[] = [];
    for (const base of bases) {
      const directory = this.walk(base, target);
      if (directory === undefined) return { reason: CLIMB_UNTRACKED };
      directories.push(directory);
    }
    return this.whereOf(directories, RELATIVE_AFTER_UNRESOLVED);
  }

  private walk(base: string, target: string): string | undefined {
    let directory = base;
    const parts = target.split("/");
    // After the last named component a `..` lands on a logical ancestor the shell has been in,
    // which exists, so cd never falls back to the physical path there.
    const lastNamed = lastNamedIndex(parts);
    for (const [index, part] of parts.entries()) {
      if (part === "" || part === ".") continue;
      if (part !== "..") directory = join(directory, part);
      else if (index > lastNamed || this.contains(directory))
        directory = dirname(directory);
      else return undefined;
    }
    return directory;
  }

  // Whether `directory` is the start directory or one above it. The start directory is taken
  // as given (the session directory): this layer does no filesystem access, so a climb above a
  // start directory that is itself reached through a symbolic link can resolve differently in
  // bash.
  private contains(directory: string): boolean {
    if (directory === this.start || directory === "/") return true;
    return this.start.startsWith(`${directory}/`);
  }

  private whereOf(directories: readonly string[], reason: string): Where {
    for (const directory of directories)
      if (!this.order.has(directory))
        this.order.set(directory, this.order.size);
    const list = [...new Set(directories)].sort(
      (a, b) => (this.order.get(a) ?? 0) - (this.order.get(b) ?? 0),
    );
    if (list.length <= 1) return { list };
    if (list.length > MAX_CANDIDATES) return { reason };
    return { list, reason };
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((directory) => b.includes(directory));
}
