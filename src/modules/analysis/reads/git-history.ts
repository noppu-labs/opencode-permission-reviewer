// The options with which git log and its relatives only print.

import { printsWith } from "./git-option-rules.ts";
import type { ReadsOnly } from "./tool-rules.ts";

/** What log, diff and show print of a change. */
const CHANGE =
  "patch no-patch raw stat numstat shortstat compact-summary summary dirstat patch-with-stat name-only name-status color no-color color-words color-moved word-diff minimal patience histogram diff-algorithm find-renames find-copies no-renames full-index binary abbrev text ignore-space-at-eol ignore-space-change ignore-all-space ignore-blank-lines ignore-cr-at-eol function-context inter-hunk-context relative no-relative no-prefix src-prefix dst-prefix no-ext-diff no-textconv check pickaxe-regex pickaxe-all";
const CHANGE_SHORT: string = String.raw`-[abcmprstuwzRW]|-U\d+|-[MCB]\d*%?|-[SGL].+`;
const CHANGE_VALUED = "diff-filter unified";
/** Which commits log and its relatives take, and how they print them. */
const COMMITS =
  "oneline format pretty abbrev-commit no-abbrev-commit decorate no-decorate graph all branches tags remotes glob merges no-merges first-parent reverse follow date-order author-date-order topo-order left-right left-only right-only cherry cherry-pick cherry-mark boundary simplify-by-decoration full-history ancestry-path merge walk-reflogs no-walk source notes no-notes cc regexp-ignore-case extended-regexp fixed-strings perl-regexp all-match invert-grep relative-date parents children min-parents max-parents mailmap no-mailmap use-mailmap";
const COMMITS_SHORT: string = String.raw`-[gipEFP]|-n?\d+`;
const COMMITS_VALUED =
  "grep author committer since until after before max-count skip date";

const LOG: ReadsOnly = printsWith({
  short: `${CHANGE_SHORT}|${COMMITS_SHORT}`,
  long: `${CHANGE} ${COMMITS} full-diff`,
  shortValued: "-[nSGLU]",
  valued: `${CHANGE_VALUED} ${COMMITS_VALUED}`,
});

/** The git commands that print commits and what they change. */
export const HISTORY: readonly (readonly [string, ReadsOnly])[] = [
  ["log", LOG],
  ["show", LOG],
  [
    "diff",
    printsWith({
      short: CHANGE_SHORT,
      long: `${CHANGE} cached staged merge-base no-index exit-code quiet cc`,
      shortValued: "-[SGU]",
      valued: CHANGE_VALUED,
    }),
  ],
  [
    "rev-list",
    printsWith({
      short: `-z|${COMMITS_SHORT}`,
      long: `${COMMITS} count objects quiet disk-usage header timestamp`,
      shortValued: "-n",
      valued: COMMITS_VALUED,
    }),
  ],
  [
    "shortlog",
    printsWith({
      short: String.raw`-[cens]+|-\d+`,
      long: `${COMMITS} numbered summary email group`,
      valued: COMMITS_VALUED,
    }),
  ],
];
