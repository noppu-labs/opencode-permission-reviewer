// The git commands that only print, each with the options for it.

import { HISTORY } from "./git-history.ts";
import { printsWith } from "./git-option-rules.ts";
import type { ReadsOnly } from "./tool-rules.ts";

const GREP_LETTER = "[E-ILPWachiln-rvwz]";

export const GIT_READERS: ReadonlyMap<string, ReadsOnly> = new Map([
  ...HISTORY,
  [
    "blame",
    printsWith({
      short: String.raw`-[befclnpstw]+|-[MC]\d*|-L.+`,
      long: "porcelain line-porcelain incremental show-name show-number show-email root first-parent abbrev",
      shortValued: "-L",
      valued: "ignore-rev date",
    }),
  ],
  ["cat-file", printsWith({ short: "-[etps]", long: "batch batch-check" })],
  [
    "for-each-ref",
    printsWith({
      long: "ignore-case omit-empty color",
      valued:
        "count sort format points-at merged no-merged contains no-contains exclude",
    }),
  ],
  [
    "grep",
    printsWith({
      short: String.raw`-${GREP_LETTER}+|-\d+|-${GREP_LETTER}*[eABCm].+`,
      long: "cached untracked no-index text ignore-case word-regexp invert-match full-name extended-regexp basic-regexp perl-regexp fixed-strings line-number column files-with-matches name-only files-without-match null only-matching count color no-color break heading show-function function-context all-match and or not quiet",
      shortValued: `-${GREP_LETTER}*[eABCm]`,
      valued: "context after-context before-context max-count max-depth",
    }),
  ],
  [
    "ls-files",
    printsWith({
      short: "-[cdikmostuvz]+|-x.+",
      long: "cached deleted modified others ignored stage unmerged killed directory no-empty-directory deduplicate exclude-standard error-unmatch full-name abbrev eol format",
      shortValued: "-x",
      valued: "exclude",
    }),
  ],
  [
    "ls-tree",
    printsWith({
      short: "-[dlrtz]+",
      long: "long name-only name-status object-only full-name full-tree abbrev format",
    }),
  ],
  [
    "merge-base",
    printsWith({
      short: "-a",
      long: "all octopus independent is-ancestor fork-point",
    }),
  ],
  [
    "rev-parse",
    printsWith({
      short: "-q",
      long: "verify quiet short abbrev-ref symbolic symbolic-full-name all branches tags remotes git-dir git-common-dir absolute-git-dir show-toplevel show-superproject-working-tree show-cdup show-prefix is-inside-git-dir is-inside-work-tree is-bare-repository is-shallow-repository path-format",
      valued: "git-path",
    }),
  ],
  [
    "status",
    printsWith({
      short: "-[bsvz]+|-[bsvz]*u(?:no|normal|all)?",
      long: "short branch show-stash porcelain long verbose untracked-files ignored ahead-behind no-ahead-behind renames no-renames find-renames",
    }),
  ],
]);
