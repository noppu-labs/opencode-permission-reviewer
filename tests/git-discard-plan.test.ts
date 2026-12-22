import { describe, expect, test } from "bun:test";
import {
  type PlannedGitActions,
  plannedActions,
} from "../src/modules/evidence/git/git-command-plan.ts";

const EMPTY: PlannedGitActions = {
  relevant: false,
  commit: false,
  plannedAdd: [],
  discardTargets: [],
  removeTargets: [],
  commands: [],
  rewriteBases: [],
  remoteCandidates: [],
  needsDefaultRemote: [],
};

// Each row is a `checkout` or `restore` command planned from /work/repo and the
// discard targets its plan reports.
const ROWS: Array<[string, string, string[]]> = [
  ["git checkout main -- a.txt b.txt", "checkout", ["a.txt", "b.txt"]],
  ["git restore a.txt b.txt", "restore", ["a.txt", "b.txt"]],
  ["git restore --source HEAD~1 a.txt", "restore", ["a.txt"]],
  ["git restore --source=HEAD~1 a.txt", "restore", ["a.txt"]],
  ["git restore --staged a.txt", "restore", []],
  ["git restore --staged --worktree a.txt", "restore", ["a.txt"]],
  ["git checkout HEAD a.txt", "checkout", ["HEAD", "a.txt"]],
  ["git checkout .", "checkout", ["."]],
  ["git checkout main", "checkout", ["main"]],
  ["git checkout a.txt", "checkout", ["a.txt"]],
  ["git checkout src/a.txt", "checkout", ["src/a.txt"]],
  ["git checkout -f main", "checkout", ["main", ":/"]],
  ["git checkout -b topic", "checkout", []],
  ["git restore --staged -- a.txt", "restore", []],
  ["git restore -S a.txt", "restore", []],
  ["git restore -S -W a.txt", "restore", ["a.txt"]],
  ["git restore -W a.txt", "restore", ["a.txt"]],
  [
    "git restore --pathspec-from-file=list.txt",
    "restore",
    ["<pathspec-from-file>"],
  ],
  [
    "git restore --pathspec-from-file list.txt",
    "restore",
    ["<pathspec-from-file>"],
  ],
  ["git restore --staged --work a.txt", "restore", ["a.txt"]],
  ["git restore --pathspec-from=list.txt", "restore", ["<pathspec-from-file>"]],
  ["git restore --pathspec-fr list.txt", "restore", ["<pathspec-from-file>"]],
  ["git restore --stag a.txt", "restore", []],
  ["git checkout -d HEAD~1", "checkout", []],
  ["git restore -p --inter-hunk-context 3 a.txt", "restore", ["a.txt"]],
  ["git checkout -f", "checkout", [":/"]],
  ["git checkout --force main", "checkout", ["main", ":/"]],
  ["git checkout a.txt b.txt", "checkout", ["a.txt", "b.txt"]],
  ["git checkout -f main -- a.txt", "checkout", ["a.txt"]],
  ["git checkout --fo main", "checkout", ["main", ":/"]],
  ["git checkout -fq main", "checkout", ["main", ":/"]],
  ["git checkout -qf main", "checkout", ["main", ":/"]],
  ["git checkout --f main", "checkout", ["main", ":/"]],
  ["git checkout -qf", "checkout", [":/"]],
  ["git checkout -q main", "checkout", ["main"]],
  ["git checkout -Uf a.txt", "checkout", ["a.txt"]],
  ["git checkout main -- a.txt", "checkout", ["a.txt"]],
  ["git restore -- a.txt", "restore", ["a.txt"]],
  ["git checkout -tf main", "checkout", ["main"]],
  ["git checkout -f -b topic", "checkout", ["topic", ":/"]],
  ["git checkout -B topic -f", "checkout", ["topic", ":/"]],
  ["git checkout -fb topic", "checkout", ["topic", ":/"]],
  ["git checkout -f --detach", "checkout", [":/"]],
  ["git checkout --force --orphan topic", "checkout", ["topic", ":/"]],
];

describe("Git discard planning", () => {
  test.each(ROWS)("plans %p", (command, subcommand, discardTargets) => {
    expect(plannedActions(command, "/work/repo")).toStrictEqual({
      ...EMPTY,
      relevant: true,
      commands: [subcommand],
      discardTargets,
      executionDirectory: "/work/repo",
    });
  });
});
