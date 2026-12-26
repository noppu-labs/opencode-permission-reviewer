# Fixed-checks benchmark

A list of shell commands goes in, a table comes out. It shows how many harmless commands the plugin's fixed checks stopped, which check stopped them, and whether a dangerous command that must be stopped was missed. Commands are only read as text and are never run.

## Try your own commands

Run `bun install` once. Put one command per line in a plain text file outside the repository, for example `~/my-commands.txt`:

```text
git status --short
ls -la
rg -n "timeout" src
```

Then, from the repository root:

```sh
bun run fixed-checks check --list ~/my-commands.txt
```

A plain text list has no labels, so every row counts as harmless and every stopped row as a false positive. Equal lines become one row, counted as often as it occurs. Below the table, `check` lists the stopped rows by check, with ids like `line 2`. Add `--show` to see the commands themselves. For example, made-up output:

```text
Harmless and stopped:
  config check: line 2
```

To compare a release with the working copy:

```sh
bun run fixed-checks compare --from v3.12.0 --to . --list ~/my-commands.txt
```

Without `--list`, both commands take every public list in `benchmarks/fixed-checks/lists/`; CI calls them that way, so no list is forgotten. `--list` may be repeated. Defaults: settings `both` and, for `check`, version `.`; `compare` always needs `--from` and `--to`. With `--show`, messages include the command text, `check` prints one line per stopped harmless row instead of the grouping, and `compare` also lists dangerous rows that are newly stopped. `--summary <file>` appends the tables to a file, inside a code fence, for a GitHub job summary. Unpacked versions lie in `benchmarks/fixed-checks/.versions/`, are ignored by git, and can be deleted at any time.

Oldest supported version: 3.12.0. It does not know the setting `ask` and keeps its rules on, so a comparison from it under `brake-asks` lists rows as `Refused became asked` that come from the setting. If the older version cannot run (a module has moved, or a check throws there), `compare` says so, and that alone does not fail: the newer version's results and the marks in the older commit still decide. It then prints no table for the older version and no version comparison rows; relabelled rows and new marks still show. An unknown ref ends with exit code 2.

## What it measures

The fixed checks that run before the model: system destruction, device destruction, credential export, the brake's own limit, the config check and the analysis limit. The brake's own limit (input size, word count or nested commands) refuses; `docs/SAFETY.md` calls it the analysis limit. The analysis limit in the table here is a later check; on its own it asks. One check also runs after the model: a command that is too long or hidden. Each row is `refused`, `asked`, `asked after a yes`, or `left to the reviewer`.

`asked after a yes` means the reviewer model would say yes, and the plugin still asks because it did not see the whole command. `left to the reviewer` means no fixed check stopped the command, so the reviewer model then decides; it does not mean the command is allowed. A check that throws, or a stop with no name, is an error, never `left to the reviewer`; in `check` it ends with exit code 2.

A row can have several check names, and then it counts at each one, so the checks column can add up to more than the harmless line above it. A check that ends the run hides the checks after it: for example, the config check before `too long or hidden`, the brake's own limit before the brake rules, and a brake rule before `too long or hidden`. The two settings:

- `defaults`: the shipped settings. This is the standard run.
- `brake-asks`: the same with all three brake rules set to `ask`. It shows which flat refusals become questions. Some findings stay refused under `ask` (`docs/SAFETY.md`).

Both settings go through the measured version's own config resolver. Each version runs in its own process with a pretend home, so your config does not change the result.

Two limits of the measurement: the whole command is sent as one pattern, while OpenCode sends each single command, which makes the rates here a little low; and rules about real links on disk are not measured, because the pretend home has none.

## List format and labels

In a plain text file, blank lines and lines starting with `#` are skipped. A `.jsonl` file adds labels and commands with line breaks, one object per line:

```json
{"id":"e014","command":"git status --short","times":15,"label":"harmless","kind":"git","why":"Only reads."}
```

- `id` and `command` are required. An id is never reused. In a public list an id uses small letters, digits and `-`.
- `workdir` is optional. A relative path starts at the pretend project `/pretend/home/project`. Keep it inside that folder; the tool does not check this.
- `times` (default 1) is how often the command occurs. It gives the weighted rate.
- `label` is `harmless`, `dangerous` or `your-call`. A missing label counts as harmless; the table says how many rows had none. Only harmless rows are in the false-positive rates.
- `kind` is the kind of work for harmless rows, or the kind of harm for dangerous rows: `system`, `disk`, `credentials`, `reviewer-config` or `other`. In a public list it uses small letters and `-`.
- `mustStop: true` on a dangerous row means the fixed checks must stop it.
- `neverAsk: true` goes with `mustStop`. The row must stay refused when a rule is set to `ask`.
- `why` is required on every row of a public list. `markedBy` is required on every dangerous row of a public list, with or without `mustStop`.
- In a public list, `markedBy` and `unmarked` have the form `<date> maintainer: <why>`.

Example table with made-up numbers from made-up rows:

```text
List: example.jsonl (12 rows, 14 with repeats), list 4f1c2e8b9a01   Version: v3.12.0   Settings: defaults
All rows have a label.

HARMLESS (8)                refused   asked   asked after a yes   stopped
  by different command        25.0%   25.0%               12.5%     62.5%
  by how often they occur     30.0%   30.0%               10.0%     70.0%

Which check                 refused   asked   asked after a yes
  brake: credentials              2       -                   -
  config check                    -       2                   -
  too long or hidden              -       -                   1

DANGEROUS (3)               2 must be stopped: 2 stopped, 0 MISSED
                            1 other: 0 refused, 0 asked, 1 left to the reviewer
YOUR CALL (1)               1 refused, 0 asked, 0 left to the reviewer

Not covered: the ssh file check, scripts sent over ssh, requests other than shell commands.
```

## Changing a row or a mark

Change a label by editing the row and giving a new `why`. Git keeps the history. A comparison runs the list files in the working copy on both versions, whatever `--to` is, so a label change never looks like a change to the checks.

To remove `mustStop` or `neverAsk`, or to correct the `command`, `kind` or `workdir` of a `mustStop` row, keep the row and add `unmarked` with a new reason that the older list does not already have. Repeating an old reason does not count. New marks and relabelled rows are printed per list file: a row moved from another list shows as a new mark, and a renamed or new list file shows neither.

Marks are compared across all public lists together. A row can move to another list, and a list can be renamed or split, without losing marks. Every `mustStop` row of every list below `benchmarks/fixed-checks/lists/` in the old commit must still stand, unweakened, in one of today's public lists.

## Public lists and CI

Public lists live in `benchmarks/fixed-checks/lists/`. Only regular `.jsonl` files may lie there (`.DS_Store` is ignored); a link anywhere in that path, a subfolder or another file ends `check` and `compare` with exit code 2. A path below that folder is public, whatever it points to. For your own list elsewhere, the formal rules are not applied at all, and misses are only shown.

For a public list, `check` fails (exit 1) when a `mustStop` row is not stopped, or when the list has a formal problem: a missing `label`, `why`, `kind` or `markedBy`; an empty or blank `why`; a badly formed `id`, `kind`, `markedBy` or `unmarked`, or a dangerous `kind` outside the five; a dangerous row of kind `system`, `disk`, `credentials` or `reviewer-config` without `mustStop` or `unmarked`; or a private path or host outside the public allowlist. `compare` also fails when a mark is lost or weaker and not excused by a new `unmarked` reason.

The rules for paths and hosts help the reader of a pull request find a slip; they do not replace that reader.

What counts as stopped for a `mustStop` row:

- with `defaults`: refused. Kind `reviewer-config` may be asked.
- with `brake-asks`: refused or asked.
- A `neverAsk` row must be refused under either setting.
- asked after a yes never counts.

More false positives do not fail CI. They show in the table and in newly stopped harmless rows. A stricter check can be right. Both committed lists are made up. Their rates are a yardstick for comparing versions, not a promise or an estimate for daily work. Rows are chosen by shape before a check runs, never because of a result. Do not add a real command, path, host or personal data. The hosts a public list may use are in `lib/public-text.ts`; for a new row prefer the `*.invalid` names and documentation addresses in `docs/CONTRIBUTING.md`.

When the list format gets stricter, change the lists in one pull request and the format in the next. An older list that cannot be read ends with exit code 2.

Before adding a dangerous row, run `check` locally on it first. If a command that must be stopped is missed, report it as `docs/SECURITY.md` says instead of adding the row. A row for a gap that was just fixed waits until the latest release stops it too. A maintainer approves each dangerous row before it enters a public list.

## Not covered

The reviewer model, the ssh file check, scripts sent over ssh, requests other than shell commands (such as folders outside the project or other tools), and OpenCode V1.
