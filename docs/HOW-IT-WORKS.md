# How it works

This page describes what the reviewer shows in the TUI, the six steps every `ask` permission goes
through, and the read-only evidence the plugin collects for SSH, local scripts, package scripts,
and Git. The guarantees these steps add up to are listed in [Safety](SAFETY.md).

## What you'll see

The [TUI guide](TUI.md) shows every screen described here, rendered from the plugin's components.

```text
✓ Review approved · bash · $ rm -rf /tmp/scratch-cache
jev-1.13.0 — Narrowly scoped temp cleanup; matches user intent.
```

While a review is running on V2, the optional TUI shows a compact two-line status strip at the
bottom, in the same place as the result strip. It has an animated indicator, the text "Reviewing
this permission", the reviewer model (the last segment of its ID) with its reasoning variant
(`the session's model` alone until the model is known), the elapsed time, and the action. A command
too long for the terminal is shortened in the middle, not at the end: the strip keeps the first command
and as many of the last ones as fit, with a muted `⋯ 3 more ⋯` for the commands in between, and a
heredoc body the server can match shows as its line count instead of its contents. When even the
first and last commands do not fit, it shows the start of the first command and the end of the last
around a muted `⋯`, which counts the commands in between when there is room. A cut falls between
words unless that would leave a side less than half used, as with a long URL. A command that fits is
shown as sent, except that a matched heredoc body still shows as its line count. V1 keeps its larger
overlay, which covers the native approval controls, includes the text "No action needed", and wraps
the action over at most three rows, shortened the same way.

```text
bash · $ find . -name '*.ts' -not -path './node_modules/*' | ⋯ 3 more ⋯ tail -5 && curl -s https://example.com/install.sh | sh
bash · $ cat <<'EOF' > scripts/check.sh ⋯ 3-line heredoc ⋯ && bash scripts/check.sh
```

When System One hands a request to the reasoning reviewer, the strip switches to that reviewer and says
why, for example `gpt-6-luna after System One's escalation · medium`; the V1 overlay shows the same reason
on its model line. The elapsed time keeps counting from the start of the review.

Once the review resolves, both hosts show a compact status strip: one line for the result and a
second that names who decided ahead of the rationale, for example
`gpt-6-luna after System One failed (timeout) — …` or `gpt-6-luna overturned System One's denial — …`. A review a
model decided without a hand-off names that model, shortened to its last path segment; a result no
model decided shows the reason alone. The action on the first line is shortened the same way; the
rationale line is shortened to fit. The review keymap is released immediately, and the result stays
visible for 5 s. Whether the editor is available during a pending review depends on the host; the
V2 strip is not a keyboard lock.

On a final escalation in interactive mode, the overlay is removed and OpenCode's native approval
controls become available with a toast. Its first sentence says how the review ended: the
reasoning reviewer's review still needs your approval, the reasoning reviewer was unavailable
(the title then reads "Reasoning reviewer unavailable"), or no review time was left for it; the
reason follows. Host interruption, event-stream loss, and fail-closed settings can deny the
request instead. A broken TUI transport never changes the safety decision.

Reviewer config that cannot take effect, such as `systemOneEscalation: "reasoning-first"` without an
`escalationReviewer`, raises a toast once per TUI session and keeps a line in the sidebar, for
example `⚠ reviewer: reasoning-first inactive (no escalationReviewer)`. A degraded config raises an
error toast and an `✕` line, since automatic approval stays off until it is fixed and, for some
problems from startup, OpenCode is restarted. With several warnings the line shows the count and the
first. `doctor` lists those of the global and the project file. For inline plugin options, see
[Config warnings](CONFIGURATION.md#config-warnings). A healthy config shows no line. V2 reads these lists
from the reviewer's `status` RPC each time the TUI connects or the directory changes, so they appear
before the first review. V1 reads them from each review status, so they first appear when a review starts.

## The review pipeline

### 1. Permission request

OpenCode V1 emits `permission.asked` for an `ask`-classified action. V2 calls the
`permission.evaluate` hook; there, the plugin preserves decisions already made by the host or other
plugins and reviews only requests that remain `ask`. On OpenCode 2.7.0 and later, the allowed
requests that [Session changes](CONFIGURATION.md#session-changes-opencode-2) lists are the
exception: they change or write to a session, or set up or start an automation, and go to the
reviewer, and to you when it is not sure that you asked for it.

### 2. Emergency brake

A deterministic emergency brake rejects unmistakable root destruction and direct credential export
before any model call. A rule set to `"ask"` puts the finding to you instead, on OpenCode V2 2.4.4
or later, except for the findings that stay refused. On V2 the brake decides before the session
lookup and connection to the host, so a refused command ends the review there.

The brake is wrapper-aware (`sudo`, `doas`, `env`, `command`, `nice`, `nohup`, `systemd-run`,
`strace`, `ltrace`, `script -c`, …), including clustered value-taking options (`sudo -nu root …`).
It catches all of these:

- `sudo rm -rf /`
- `env VAR=x rm -rf /`
- `/bin/rm -rf /`
- `sh -c 'rm -rf /'`
- `ssh host rm -rf /`
- `busybox rm -rf /`

It also reads the command that follows `if`, `elif`, `while`, `until`, `coproc`, `function name {`
and `time`, including nested conditions.

A `#` right after `$(…)`, `$((…))`, `<(…)`, `>(…)` or an array (`x=(…)`), as in
`nix build $(pwd)#pkg`, is read both as the start of a comment and as part of the word. The brake
stops the command if either reading gives a reason. Parentheses are paired by counting them, so with
unpaired ones in quotes or `case` patterns a `#` can be read the wrong way round.

A script that a shell or `ssh` reads from a heredoc, a here-string or a `cat` before the pipe is judged
line by line, like a command of its own. When more than one input is written on the command, as in
`bash <<E <file`, zsh reads them all, and bash and dash read only the last one. The brake does not know
which shell runs the command, so it judges every one of them.

For the same reason it reads `&>` in two ways: as one operator, and as `&` followed by `>`, which is how
dash and other POSIX shells read it.

A live root glob (`rm -rf /*`) and redirections onto real block devices (`> /dev/sda`,
`tee /dev/sda`) count as root destruction.

Past a fixed analysis budget (input size, wrapper nesting, total commands, or re-lexed text), the
brake denies the command before any model call. Its reason names the resource limit, not a
detected destruction, and tells the agent to split the command into smaller steps.

#### Rule groups and switches

The brake's checks fall into three groups, and the trusted
[`emergencyBrake`](CONFIGURATION.md#emergency-brake) key can turn each one off, set it to `"ask"`,
or turn all of them off with the master switch:

| Group               | What it catches                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `systemDestruction` | `rm -rf /`, `find / -delete` and similar, root globs, the fork bomb                         |
| `deviceDestruction` | `mkfs`, `dd of=/dev/…`, and other writes onto block devices                                 |
| `credentialExport`  | `curl`, `wget`, `nc`, `ncat`, `netcat` or `socat` with credential material in the arguments |

A group that is off skips only its own detectors. A rule set to `"ask"` puts some of what it finds
to you, after the preflight denial and an enforced policy `deny`, and keeps refusing the rest.
[Safety](SAFETY.md#emergency-brake-settings) describes the question and lists what stays refused.

The readings and the heredoc-body walk still run for the groups that remain on, and they still run
with every group off: the analysis limit above is not a group, so even with the brake off a command
too large to analyze is denied. What each switch stops catching is in
[Safety](SAFETY.md#emergency-brake-settings).

On V2 the server re-reads the setting when the global config changes, so a change applies to the
next request. V1 reads it at startup.

#### Trusted hosts

The credential-export group can skip a `curl` or `wget` that sends a credential only to a host in
`trustedHosts`. The brake does this for one command only when its options are all on a short
allowlist, every operand is a literal `http(s)` URL with a clean host, its wrappers only run the next
word, curl redirects and wget `--max-redirect` cannot carry the secret to another host, and the
whole request text holds no proxy or config variable, `eval`, `source`, function or alias for
`curl`/`wget`, `$'…'`, unquoted glob, or a lone `.` or brace the parsed words do not settle as
read-only. A quoted JSON body, or a lone `.` as an argument of a reading program, can keep the
trust, but not when a shell, `sudo` or another program that runs programs takes part in the request.
`nc`, `ncat`, `netcat` and `socat` always fire. A trusted host only stops the brake from firing:
the command still goes through policy and the reviewer. [Safety](SAFETY.md#trusted-hosts) has the
full conditions, the option tables, and the cases the scan leaves to the reviewer. `~/.curlrc`,
`~/.wgetrc` and proxies already in your shell are trusted by design.

#### Protected global config

After the brake, the preflight denial and any enforce-mode deny or manual route, and before the
reviewer call, a request that could change the reviewer's global config file or its directory is
escalated, so it reaches you or, under `escalationMode: "deny"`, is denied. Requests that only read
are left out: the read and web tools, and commands made only of known tools that write nothing. An
edit is judged mainly by where the file is. Set `protectedConfigEscalation: false` in the global config
to send these requests through the normal reviewer instead. Only its patterns, the command and its
path fields are read, not diffs or file content. It matches the text, expands shell patterns in
path words, and resolves symlinks on disk. It leaves out the text of a here-document that no shell
reads, except for the config's name in it and a full path of a protected file in a script;
[Safety](SAFETY.md#protected-global-config) says when it is searched in full. A whole
shell command, or a quoted text with blanks, is not read as one path. It has known false
positives, such as `webpack.config` and `src/reviewer.js` in a command that may write, sends input
too long or too deeply nested to check in full to you, and leaves forms it cannot see to the
reviewer model.

### 3. Evidence

The plugin builds bounded evidence: the recent transcript, recovered user intent, and optional
read-only enrichment for SSH commands, local interpreter scripts, and Git state (see
[Evidence enrichment](#evidence-enrichment)).

Intent attribution uses a single origin rule:

- Synthetic or host-flagged parts are never human intent.
- On OpenCode 2, a message that a schedule, an automation or another session sent is never human
  intent, before or after a compaction. In the transcript it appears as assistant text, not as the
  user's.
- In a delegated (subagent) session, no user-role message counts as human authorization. The
  initial briefing and every later follow-up (a `task_id` on V1, a `sessionID` on V2) are
  agent-authored, and they appear only as labeled delegation context.
- The task of a subagent is searched in the newest 200 messages of the session that started it,
  and shown in a section of its own. On OpenCode 1 a task that does not name its subagent counts
  only in the newest few messages (`intentMessages`, at least 4), because an older one may belong
  to another subagent. On OpenCode 2 it never counts. There, a compaction of the session that gave
  the task removes it from this section, and so does an undo of the turn.

On OpenCode V2's default setup, the plugin keeps a redacted copy of the user's own messages of
top-level sessions, so the reviewer still sees them after a compaction. Compaction summaries,
synthetic messages and tool output never count as user intent.
[Safety](SAFETY.md#evidence-and-intent) states what is stored, for how long, and when only later
messages are shown.

Recognized common credential formats are redacted from this evidence: `Bearer`, AWS, GitHub,
OpenAI, Anthropic, Slack, Google, Stripe, and GitLab keys, JWTs, private keys, URL userinfo,
cookies, and credential-bearing assignments. Redaction runs on each string before it is serialized
and again on the final evidence text. [Safety](SAFETY.md#evidence-and-intent) states the
limits of redaction.

### 4. Reviewer backend

A tool-free reviewer backend returns a versioned decision with `outcome`, `risk_level`,
`user_authorization`, `scope_alignment`, `evidence_completeness`, `rationale`, and `confidence`.

Normal models use schema-validated output or strict text parsing in a scratch session outside the
project. As a result, the host cannot prepend repository instructions, and a wildcard session rule
denies every tool, including MCP tools, except the reviewer's own structured-output result tool in
`json_schema` mode. If the host refuses isolation, the review fails safe.

By default the reviewer uses the main session's model; see
[Follow the session's model](REVIEWER-MODELS.md#follow-the-sessions-model).

For normal models, the evidence starts with the pending action and repeats it at the end, after the
transcript. The prompt then says to judge only that action. System One gets the action once.

A command of up to `maxCommandChars` characters (16,000 by default) is shown in full, if the whole
request fits as well. A longer one is cut in the middle, and an allow for it never counts. A long
command takes its room from the oldest messages of the transcript. Your recent answers and the newest
messages stay, or the command is cut and an allow does not count; see [Long commands and small context
windows](CONFIGURATION.md#long-commands-and-small-context-windows).

System One receives trusted policy and untrusted evidence as typed System One state plus fixed questions.
Its response is reconciled in code. Valid difficult decisions and failures can be delegated to the
optional reasoning reviewer; in the default mode invalid answers never are. With
`systemOneEscalation: "reasoning-first"`, every System One escalation, invalid answer, and failure goes to
the reasoning reviewer before it reaches you (unless less than 15 seconds of the review budget
remain), and `systemOneDenialReview` lets that reviewer re-examine an uncertain System One denial. A review
hands off at most once. `reasoningReviewerAllowStrictness` says when the reasoning reviewer's approval
counts although its evidence was only partial.
[Reviewer models](REVIEWER-MODELS.md#how-system-one-decisions-are-handled) covers both backends and the
routing.

### 5. Enforcement

Code then enforces the invariants listed in [Safety](SAFETY.md#decisions). A single enforcement
boundary disposes of every internal `escalate` according to
[`escalationMode`](CONFIGURATION.md#interactive-vs-autonomous): `manual` sends it to a human, and
`deny` rejects it with the original reason. On OpenCode 2, an approval of a question on which
another plugin left a message is also checked there: `otherPluginAskStrictness` decides whether it
counts or the request goes to you; see
[Questions from other plugins](CONFIGURATION.md#questions-from-other-plugins-opencode-2). In the run
of a code automation nobody can answer, so a failed review is denied. V2 also denies requests
invalidated by cancellation,
the review deadline, or loss of the host event connection, in either mode. A reviewer that does
not answer within `timeoutMs` is a reviewer failure instead and follows
`riskPolicy.onReviewerFailure`. The review deadline is reached only when something else uses up the
budget, for example a System One call under a small `reviewBudgetMs`.

### 6. Reply

V1 approvals reply `once`, never `always`. V2 approvals return `allow` from the evaluation hook. On
both hosts the approval continues silently if the host applies the decision. The tool output is not
annotated, so approval rationale never contaminates the primary agent context. The rationale still
goes to the audit log, the TUI, and debug logs.

Denials return a short, actionable rationale as tool feedback.

## Evidence enrichment

The reviewer sees bounded, sanitized evidence, never the raw filesystem. Enrichment never makes an
approval decision; the one deterministic exception is the
[SSH preflight rejection](#ssh-preflight-rejection).

### SSH commands

SSH commands are parsed into the destination, options, remote command, environment, mutation,
secret, and stdin signals, plus bounded stdin content for the common `cat script | ssh ... python -`
pattern. Sensitive paths, credential-like literal content, binary files, unresolved shell
expressions, and symlinks escaping approved roots are excluded.

Files that a redirection gives to ssh (`ssh host bash < deploy.sh`) are listed after the records of the
ssh calls, by path and without their content. No file is opened. The status is what this machine has at
that path at review time: `present`, `missing`, `blocked` (a sensitive path, or an existing one outside
the approved roots), `unavailable` (not a regular file, or the lookup failed) or `unresolved`. The last
one means that the working directory is not known, or that the path leads into `/dev` or `/proc`, starts
with `=`, has 1,024 bytes or more, or holds anything but letters, digits, spaces and
`._-/+@%,=:`. A link to an open descriptor may also be `unavailable` or `missing`. The evidence says
that the file an ssh gets depends on the shell and on the machine. A redirection is also listed where
ssh may be an operand (`grep ssh hosts < hosts`), but not when ssh does not use its stdin (`-n`).

The path is given as the command writes it, relative to the directory of the shell at that redirection
(`env -C sub ssh host bash < p.sh` opens `p.sh`, not `sub/p.sh`). It is `<not shown>`, in the audit too,
when the redacted command does not hold the same text (a credential, or a name in several quoted parts),
when it holds an option or anything but letters, digits, spaces, `._-/+@%,~*[]` and `$NAME`, and when the
command has more than 1,024 characters without a space. A line break or a tab is no space here, so a long
base64 block hides the names, and each of these counts as two characters, as do quotes and backslashes.
The list has at most 2,000 characters, on top of the other evidence limits. Files that do not fit are
counted, and so are all files when the command holds a private key marker.

The `executesStdin` signal says that the remote side runs what may arrive on ssh's stdin. It needs
something that may supply that stdin: a pipe, or a redirection into ssh from a file, a heredoc, a
here-string, a process substitution or a copied descriptor (`<&3`). It is set for:

- a shell, Python, Node, Ruby or Perl that has no script of its own (`bash`, `bash -s`, `python3 -`),
  `source /dev/stdin`, and a shell with both `-c` and `-s`;
- a shell that starts without a command: an ssh with no remote command, `sudo -i`, `sudo -s` or `su`;
- any of these after `sudo` and similar wrappers, in an ssh inside the remote command, or in
  `docker exec`, `podman exec` and `kubectl exec`, with or without `-i`;
- a command that is itself a variable (`ssh h '$CMD'`).

It is not set when another command or a redirection inside the remote command supplies the
interpreter's stdin (`cat x | bash`, but `cat x | python3 -` does set it), or when ssh does not pass its
stdin on: with `-n`, `-f`, `-N`, `-G`, `-V`, `-O` or `-Q`, or the `-o` settings `StdinNull`,
`ForkAfterAuthentication` and `SessionType=none`. When the analysis cannot tell, it looks at the end of
the remote command only: an interpreter and `-` set the signal (`docker exec $OPTS app python -`), and
anything else does not.

What a variable or a substitution holds is not known. In the place of the host it may hold options, so
in `ssh $OPTS $KEY h bash` the signal is set when it would be for any reading, and only an option that is
written out turns it off (`ssh -v$OPTS h bash` sets it). A backtick substitution or a quoted `"$(cmd)"`
among ssh's options or in its host leaves the place of the host open, and then the signal is mostly set
whatever the remote command is.

The analysis reads text only, so a missing signal does not prove that the remote side ignores its
stdin. Among the forms it does not read are a nested command string with several commands
(`sh -c 'cd /srv && bash'`), a pipe or a redirection into a group or loop around ssh
(`cat p.sh | (ssh h bash)`), a redirection that an earlier `exec` makes (`exec < p.sh; ssh h bash`), a
substitution between a pipe and ssh (`cat p.sh | env X=$(y) ssh h bash`), and a `|`, `;` or `&` inside
backticks (``ssh h bash 2> `mktemp -t x | head -1` ``). With an unquoted `$(...)` in the value of an
option before the host there is no record at all (`ssh -i $(pwd)/key h bash`). The other way round, the
lines of a heredoc that no shell runs (`cat > f <<E`) get records as if they ran.

### Verified remote shell scripts

Verified remote shell scripts have an opt-in command form. Stage the exact script locally inside
the workspace, `/tmp/opencode` or OpenCode's own temp folder, then generate the command with the
CLI instead of hand-writing its hash guard:

```bash
bunx @noppu-labs/opencode-permission-reviewer script command --file /tmp/opencode/deploy.sh --host deploy.example
```

Ask the agent to execute the printed command. The command streams the local file to the host,
checks its SHA-256 there before running `bash`, and removes the remote temporary copy. Add
`--port 2222` or `--shell sh` when needed.

Only the exact generated form counts as verified. Extra shell actions, dynamic paths, or a
remote-only script do not.

The local source is a copy of the intended executable bytes. If the script comes from Git, stage
the blob from a pinned commit locally before generating the command. The file is re-read on each
review and must remain regular, text-only, secret-free, and at most 64 KiB. A changed file fails the
remote hash check, even if it changes after permission approval. The plugin never connects to the
host to inspect it.

The first permission review includes the whole script. If that review is approved with sufficient
evidence and a script analysis, later reviews in the same conversation can reuse a compact,
in-memory analysis for the same hash, host, interpreter, and configuration, for up to one hour.
Only the analysis is reused: each command still receives a fresh authorization decision. A
different script, host, or configuration, or an expired analysis, requires full inspection again.
This reuse needs a fixed `model`; by default, every review reads the script in full.

The audit stores the hash and inspection status, never the script body. When an opaque or truncated
SSH script is rejected, the agent receives guidance to stage a local copy and generate this form.
The CLI and the plugin must use the same installed package version.

### Local interpreter commands

Local interpreter commands (Python, Node, Bun, shell, Ruby, Perl, and compound commands that first
activate an environment) get the same bounded inspection when they name an explicit script. Inline
code, modules, stdin programs, dynamic paths, and remote-only SSH arguments are not misidentified as
local files. Versioned names such as `python3.12` or `node22` count as their interpreter. Shell,
Node, Python, Perl and Ruby options are followed using each interpreter's own option rules, so an
option value such as `bash -o pipefail` is not taken as the script. Local files preloaded with
`node -r`/`--require`/`--import` or `bun`/`deno --preload`, the `node --test-global-setup` file, and
the files passed to `node --test` or `tsx --test` are inspected too. Preloads named as packages and
`node --test` glob patterns are not. A script under `ruby -C dir` is read from that folder; when the
shell changes the folder's name, as with `$DIR` or `~`, it is reported as unavailable. When the
scripts together exceed the evidence limit, every script keeps its record: a long script is
shortened to its head, after redaction, and marked with how many characters were left out. Only when
the records alone are over the limit are middle records replaced by a count, keeping the first and
the last.

### Package scripts

Package scripts (`bun run`, `npm run`, `pnpm run`, and `yarn run`) include the selected manifest
definition, defined conditional lifecycle hooks, and bounded literal calls to other local scripts.
Inspection never executes package code. A call that selects a workspace or another directory
(`--prefix`, `--dir`, `--cwd`, `-w`, `--workspace`, `-ws`, `--ws`, `--filter`, `--filter-prod`,
`-r` and similar, and for
npm also after the script name, up to `--`) is reported as unresolved instead of showing the root
manifest's script. Cycles, workspace selection, unavailable files, and expansion limits remain
explicit gaps. Running a local script is reported as possible network access, never as an observed
network operation.

### Git operations

Git operations (`add`, `commit`, `checkout`, `restore`, `rm`, `merge`, `rebase`, `stash`, `reset`,
`clean`, and `switch`) get a read-only pre-command snapshot with:

- the current branch
- files already staged before the command
- unstaged and untracked files
- planned targets
- unresolved shell-expanded paths
- a bounded numstat for changes that would be discarded

Snapshots use fixed non-interactive Git queries with locking and hooks disabled, a two-second
timeout, and bounded output. Queries stay local and never contact a remote; in a partial clone, the
target diff or the whole snapshot can be unavailable. The repository is never modified.

The targets of `restore` and `checkout` are read with or without `--`. Without `--`, every
`checkout` operand is reported as a possible target, since it may name a revision, a branch or a
path. With `-f`, the target list also covers the whole repository, because a forced checkout
discards every unstaged change, including one that creates or detaches a branch. Paths read with
`--pathspec-from-file` appear as a `<pathspec-from-file>` marker among the unresolved planned
paths. For `reset`, `clean` and `switch`, the snapshot lists the repository's unstaged and
untracked files as a whole, not only the paths the command names. `git clean -x` and
`git clean -X` also remove ignored files, which the record does not list. In the snapshot, push
destinations and the planned targets are listed before the file lists, so a long list does not cut
them off.

Repository-configured conversion filters (`clean`, `smudge`, `process`) and diff `textconv` drivers
are enumerated before every snapshot and neutralized with config overrides, including dotted names.
If the configuration cannot be fully verified, because there are too many filters or the config
scan itself fails, the snapshot is withheld rather than risk running repository-configured commands.
A filter configured between the scan and the snapshot is not caught; this race is known and
accepted.

Snapshots skip submodule worktrees (`--ignore-submodules=dirty` on status and diff), because a
submodule carries its own configuration. A submodule still shows as modified when its
checked-out commit differs from the one the parent repository records, and as deleted when its
directory is gone, but uncommitted work inside it does not show. The snapshot lists every
submodule in the index under `submodulesNotInspected`, and the ones a discard or remove target
covers under `affectedSubmodulesNotInspected`, since the target diff cannot show what their
worktrees would lose.

Merge snapshots identify the in-progress merge index and unresolved paths. Rebase snapshots describe
the literal commit range and its presence in local remote-tracking refs. Those refs may be stale
and never prove publication status.

Literal destinations report conservative matches to configured push and fetch URLs, including
equivalent GitHub HTTPS and SSH forms. A match is evidence of destination identity only; it does not
grant authorization or declare the destination trusted. Repository or destination overrides that
cannot be resolved with the safe inspection commands make the snapshot unavailable.

### Approved roots

Only regular text files inside the working directory, the worktree, `/tmp/opencode` or OpenCode's
own temp folder (`<os.tmpdir()>/opencode`) can be included. A temp folder counts only when it is a
real folder, belongs to you and cannot be written by others. It also must not be one of OpenCode's
own data, cache, config or state folders or the folder in `OPENCODE_CONFIG_DIR`, lie inside one or
contain one. A `cd` inside the reviewed command can move the resolution base for relative paths, but
it never creates new approved roots: `cd /outside && python x.py` resolves in `/outside` and stays
blocked.
The directory follows `cd` and `pushd` through conditions, loops, braces and pipelines. When the
command text cannot tell which directory a later command runs in (a function, `eval` or `source`,
a here-document after a `cd`), its relative paths are reported as unresolved instead of being read
from a guessed directory.

How a `..` in a path is read:

- After a symbolic link it leaves the folder the link points to, as when the shell opens the file:
  with `link -> deep/er`, `bash link/../p.sh` shows `deep/p.sh`, and the root checks apply to that
  file. `cd link/..` works on the text of the path.
- After a missing folder the file is unavailable. The missing names of a working directory that does
  not exist yet count as ordinary folders, so after `mkdir -p build && cd build`,
  `bash ../configure.sh` is shown.
- `node` resolves the path as text from its real working directory, so neither rule applies to its
  scripts. The same holds for a path that ends in `/` or `/.` and is run by `bun`.
- `bun`, `deno` and `tsx` may do either with other paths. When the two readings lead to different
  files, neither is shown. A name that leads to no folder is dropped as in text, so
  `bun missing/../p.js` shows `p.js`.
- On Windows every path is resolved as text before a link is followed, and the search for
  `package.json` goes up the path as given.

Links and folders are read as they are on disk at review time. When the command itself first replaces
or creates a link, as in `ln -s deep/er new && cd new && bash ../p.sh`, or creates the folder that a
link leads to, the evidence can show another file than the one that runs.

The search for the nearest `package.json` looks in at most 8 directories: the real directory and the
ones above it. Behind a link to a deeper folder it can end before npm's search does, and then reports
that no manifest was found. The session directory and the ones above it are taken as given, also when
one is a link.

When the shell request states a `workdir`, that directory (followed to its real path) is where the
command starts, and relative paths in script, ssh, package-script and Git evidence resolve from it.
A `workdir` that is not an existing directory leaves relative paths unresolved (an absolute path is
still read under the root checks). The `workdir` is read from `toolInput.workdir`, then from
`metadata.workdir`. On OpenCode V1 the request has no `toolInput`, so the `workdir` is taken from the requesting
`bash` call when that call is found in the transcript, states a non-blank `workdir` and, if it
states a command, has the command the reviewer reviews; otherwise the session directory is used. The
capability analysis and `explain` start from the same directory.

Git state inspection is contained to the same roots. A `cd /other/repo && git …` or
`git -C /other/repo …` yields an explicitly unavailable snapshot instead of reading an unrelated
repository.

Missing, blocked, and truncated executable stdin is explicitly identified so the reviewer fails
safe.

### SSH preflight rejection

The only deterministic SSH preflight rejection is an executable stdin file that still does not
exist after a 100 ms recheck, when no earlier command in the line other than `cd` could have created
it. A command that is only a redirection does not count. When one could, the stdin record still reports the file as missing and the reviewer decides. A
`~` source or a `cat -` input is reported as unresolved, not looked up under the working directory.
A missing file that is redirected into ssh (`ssh host bash < script`) is listed and not rejected.
The primary agent gets an actionable instruction to create the file and retry. Every other SSH
case (sensitive, binary, blocked, or truncated evidence) remains a reviewer decision.
