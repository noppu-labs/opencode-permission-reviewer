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
this permission", the reviewer model (the last segment of its ID) and reasoning variant, the elapsed
time, and the action. A command too long for the terminal is shortened in the middle, not at the
end: the strip keeps the first command and as many of the last ones as fit, with a muted
`⋯ 3 more ⋯` for the commands in between, and a heredoc body the server can match shows as its line
count instead of its contents. When even the first and last commands do not fit, it shows the start
of the first command and the end of the last around a muted `⋯`, which counts the commands in
between when there is room. A cut falls between words unless that would leave a side less than half
used, as with a long URL. A command that fits is shown as sent, except that a matched heredoc body
still shows as its line count. V1 keeps its larger overlay, which covers the native approval
controls, includes the text "No action needed", and wraps the action over at most three rows,
shortened the same way.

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
`escalationReviewer`, raises one toast per entry per TUI session and keeps a line in the sidebar,
for example `⚠ reviewer: reasoning-first inactive (no escalationReviewer)`. A degraded config raises
an error toast and an `✕` line, since automatic approval stays off until it is fixed. With several
warnings the line shows the count and the first; `doctor` lists them all. A healthy config shows no
line. V2 reads these lists from the reviewer's `status` RPC each time the TUI connects or the
directory changes, so they appear before the first review. V1 reads them from each review status, so
they first appear when a review starts.

## The review pipeline

### 1. Permission request

OpenCode V1 emits `permission.asked` for an `ask`-classified action. V2 calls the
`permission.evaluate` hook; there, the plugin preserves decisions already made by the host or other
plugins and reviews only requests that remain `ask`.

### 2. Emergency brake

A deterministic emergency brake rejects unmistakable root destruction and direct credential export
before any model call.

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

A live root glob (`rm -rf /*`) and redirections onto real block devices (`> /dev/sda`,
`tee /dev/sda`) count as root destruction.

Past a fixed analysis budget (input size, wrapper nesting, total commands, or re-lexed text), the
brake denies the command before any model call. Its reason names the resource limit, not a
detected destruction, and tells the agent to split the command into smaller steps.

#### Rule groups and switches

The brake's checks fall into three groups, and the trusted
[`emergencyBrake`](CONFIGURATION.md#emergency-brake) key can turn each one off, or all of them with
the master switch:

| Group               | What it catches                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `systemDestruction` | `rm -rf /`, `find / -delete` and similar, root globs, the fork bomb                         |
| `deviceDestruction` | `mkfs`, `dd of=/dev/…`, and other writes onto block devices                                 |
| `credentialExport`  | `curl`, `wget`, `nc`, `ncat`, `netcat` or `socat` with credential material in the arguments |

A group that is off skips only its own detectors. The readings and the heredoc-body walk still run
for the groups that remain on, and they still run with every group off: the analysis limit above is
not a group, so even with the brake off a command too large to analyze is denied. What each switch
stops catching is in [Safety](SAFETY.md#emergency-brake-settings).

On V2 the server re-reads the setting when the global config changes, so a change applies to the
next request. V1 reads it at startup.

#### Trusted hosts

The credential-export group can skip a `curl` or `wget` that sends a credential only to a host in
`trustedHosts`. The brake does this for one command only when its options are all on a short
allowlist, every operand is a literal `http(s)` URL with a clean host, its wrappers only run the next
word, curl redirects and wget `--max-redirect` cannot carry the secret to another host, and the
whole request text holds no proxy or config variable, `eval`, `source`, function or alias for
`curl`/`wget`, brace expansion, `$'…'`, or unquoted glob. `nc`, `ncat`, `netcat` and `socat` always
fire. A trusted host only stops the brake from firing: the command still goes through policy and
the reviewer. [Safety](SAFETY.md#trusted-hosts) has the full conditions, the option tables, and
the cases the scan leaves to the reviewer. `~/.curlrc`, `~/.wgetrc` and proxies already in your
shell are trusted by design.

#### Protected global config

After the brake, the preflight denial and any enforce-mode deny or manual route, and before the
reviewer call, a request that touches the reviewer's global config file or its directory (any
permission but `read`, `glob`, `grep` and `list`) is escalated, so it reaches you or, under
`escalationMode: "deny"`, is denied. Set `protectedConfigEscalation: false` in the global config to
send these requests through the normal reviewer instead. Only its patterns, the command and its
path fields are read, not diffs or file content. It matches the text, expands shell patterns in
path words, and resolves symlinks on disk. It has known false positives, such as `webpack.config`
and `src/reviewer.js`, sends input too long or too deeply nested to check in full to you, and
leaves forms it cannot see to the reviewer model. See [Safety](SAFETY.md#protected-global-config).

### 3. Evidence

The plugin builds bounded evidence: the recent transcript, recovered user intent, and optional
read-only enrichment for SSH commands, local interpreter scripts, and Git state (see
[Evidence enrichment](#evidence-enrichment)).

Intent attribution uses a single origin rule:

- Synthetic or host-flagged parts are never human intent.
- In a delegated (subagent) session, no user-role message counts as human authorization. The
  initial briefing and every later `task_id` follow-up are agent-authored, and they appear only as
  labeled delegation context.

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

System One receives trusted policy and untrusted evidence as typed System One state plus fixed questions.
Its response is reconciled in code. Valid difficult decisions can be delegated to the optional
reasoning reviewer; in the default mode provider failures never are. With
`systemOneEscalation: "reasoning-first"`, every System One escalation, invalid answer, and failure goes to
the reasoning reviewer before it reaches you (unless less than 15 seconds of the review budget
remain), and `systemOneDenialReview` lets that reviewer re-examine an uncertain System One denial. A review
hands off at most once.
[Reviewer models](REVIEWER-MODELS.md#how-system-one-decisions-are-handled) covers both backends and the
routing.

### 5. Enforcement

Code then enforces the invariants listed in [Safety](SAFETY.md#decisions). A single enforcement
boundary disposes of every internal `escalate` according to
[`escalationMode`](CONFIGURATION.md#interactive-vs-autonomous): `manual` sends it to a human, and
`deny` rejects it with the original reason. V2 also denies requests invalidated by cancellation,
the review deadline, or loss of the host event connection, in either mode.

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
and `ssh ... python - < script` patterns. Sensitive paths, credential-like literal content, binary
files, unresolved shell expressions, and symlinks escaping approved roots are excluded.

When ssh has both a pipe and a redirection, or several redirections, which of them it gets depends on the
shell: bash and sh use the last redirection, and zsh sends the pipe and then every redirected file. The
reviewer does not know the shell, so the evidence shows every file that may reach ssh: `stdin` in the
record of an ssh holds what the pipe gives it, and the redirected files follow after the last record and
a short note, each in an entry with its own signals. They cover all the text that was read, except that
the list of URLs, and then the other signals, are left out when space is short. A URL in the signals is
as redacted as in the content. The `call` of an entry is the `call` in the record of its ssh, which also
gives the number of its `redirections`, not counting heredocs and here-strings. A source with no file to
read (`< <(cmd)`, another producer than one `cat`) is listed as unresolved. `< /dev/null` and `<&-` add
nothing and remove nothing. A source that several redirections of one ssh write in the same way is listed
once, at the last place, with their number in `times`. When text (a heredoc or here-string) is the last
redirection of an ssh, the note says so. The audit keeps the files of a call together: the first in the
entry of the call, the rest in `otherStdin`. The content shown is what is on disk at review time, and a
part of the command that runs before ssh may change it.

The note, the entries and the two fields in the records get only the space that the records leave without
them, so they never displace or shorten a piped file or a record. At most 64 redirected sources are shown
for one request, in the order of the command. A file that does not fit is cut after redaction, with the
number of characters left out, and has the status `truncated`. That number counts only the part that was
read, and `size` gives the full length. A file longer than the evidence limit is read up to that limit,
and the last word that was read, or a quoted value that is not closed there, is left out, since it may be
part of a longer one. Once a source is cut to fit or does not fit, no more are shown, and a last line,
`ssh_redirections_not_shown`, gives the number of redirections left out. So the last redirection of an
ssh, the one bash uses, may be among those that are only counted. When none fits, that line is all that
is added. The audit holds that number too. Each path is read once for a request.

When a private key header or end marker is in the command, in a record or in one of the first 64
redirected files, no redirected file of the request is shown with its content, size, hash or signals: the
rest of the key may be in one of them, and in a separate file it is not always recognised as part of a
key. This check comes before anything is shown, so it covers the files that do not fit and those on a
line that may run elsewhere. The same goes for a piped or redirected file that is blocked as a possible
literal credential or private key, since the evidence does not tell the two apart. A file blocked for its
path or location, or as binary, does not count. A file that would have been shown has the status
`blocked`, with the reason that a private key or credential may be involved, and any other keeps its own.
When a record holds a header and a part of the key, the redaction runs to the end of the evidence, so the
redirections are only counted.

A redirected file is shown only when the line with the redirection is known to run in the local shell. In
every other case the file is listed with the reason that the line may run elsewhere, and without its
content. A line of a heredoc is known to run here only when a plain local shell reads the heredoc:
`bash`, `sh`, `zsh`, `dash` or `ksh`, with no other words than options without a value (`bash -s <<E`,
`/bin/sh -eu <<E`). For any other command the line may run on another machine, in a container or in
another directory, or not at all. That goes for `ssh h bash <<E`, `docker exec -i app bash <<E`,
`sudo bash <<E`, `cat <<E | bash`, `bash deploy.sh <<E` and `{ bash; } <<E`, and for a `$(...)` in the
shell's own command (`bash <<E > $(log)`). In a heredoc in another one, the outer one decides first. A
`$(...)` that the local shell expands in an unquoted heredoc runs here, so an absolute path in it is
read; a relative one is `unavailable`, because the working directory there is not known. A line that also
stands where it runs here counts as such in both places. No heredoc is taken to run here in a command
that defines a function or an alias, since that may have the name of the shell. Text inside a quoted
`"$(...)"` that the analysis takes for a command is not known to run here. The same goes for all lines
next to a `<<` that is not read as a heredoc, so in a command of several lines `echo "a << b"` has that
effect, and for those next to a quoted backtick or `${...}` that is split at a space.

A redirection is read only when ssh is the command and uses its stdin. When ssh may be an operand
(`grep ssh hosts < hosts`), or follows a wrapper that the analysis does not know
(`flock lock ssh h bash < p.sh`) or that may keep stdin for itself (`xargs`, `watch`), the evidence has
one unresolved source and the file is not read.

The `executesStdin` signal says that the remote side runs what may arrive on ssh's stdin. It needs
something that may supply that stdin: a pipe, or a redirection into ssh from a file, a heredoc, a
here-string, a process substitution or a copied descriptor (`<&3`). The signal is set for a shell,
Python, Node, Ruby or Perl that has no script of its own (`bash`, `bash -s`, `python3 -`), for
`source /dev/stdin`, and for a shell with both `-c` and `-s`, where `sh` may read stdin after its command
string. It is also set for these after `sudo`, `runuser -u app --` and similar wrappers or inside
`docker exec`, `podman exec` and `kubectl exec`, and for a login shell: an ssh with no remote command,
`sudo -i`, `sudo -s` or `su`. Those `exec` commands count with or without `-i` (`--stdin` for kubectl)
and `-d`: a variable among the options may hold `-i`, and a signal that is set without need costs less
than one that is missing. In `docker exec $OPTS app bash` the variable is taken for the container's name
and `app` for the command, so the signal is not set, and the same goes for `kubectl exec $O pod -- bash`.
`exec` must be the subcommand: in `docker run -i img bundle exec ruby -` it is not. For another
subcommand, or with an option that the analysis does not know, only a command that ends in an interpreter
and `-` counts, and so it does after a variable (`docker exec $OPTS app python -`). The signal is not set
when another command or a redirection inside the remote command supplies the interpreter's stdin, unless
that remote command ends in an interpreter and `-` (`cat x | python3 -`), or when ssh does not pass its
stdin on (`-n`, `-f`, `-N` and the `-o` settings `StdinNull`, `ForkAfterAuthentication` and
`SessionType=none`). The ssh modes that run nothing on the remote side (`-G`, `-V`, `-O` and `-Q`) leave
it off too. Only an option that is written out turns it off: what a variable or a substitution holds is
not known (`ssh -v$OPTS h bash`). Variables and unquoted substitutions in the place of the host may hold
options, so in `ssh $OPTS $KEY h bash` the signal is set when it would be for any reading, and so it is
for `ssh $HOST wc`, where `wc` could be the host. With a backtick or a quoted `"$(cmd)"` among ssh's
options, their values or the destination, or with `$[…]` or a `${…}` other than `${NAME}`, the place of
the host is not known and the signal is always set. It is also set when the command that reads stdin is
itself a variable or a substitution (`ssh h '$CMD'`). An ssh inside the remote command is read by the
same rules, after `sshpass` too.

Some forms are not read: a nested command string with several commands (`sh -c 'cd /srv && bash'`), a
remote interpreter that takes a process substitution (`bash -s <(cmd)`), a pipe or a redirection into a
group or loop around ssh (`cat p.sh | (ssh h bash)`, `{ ssh h bash; } < p.sh`), and a redirection of a
group or loop inside the remote command (`{ bash; } < /srv/x`), where the signal is set although the
interpreter reads something else. A redirection that an earlier `exec` makes for the whole shell
(`exec < p.sh; ssh h bash`) is not read either. The lines of a heredoc that no shell runs (`cat > f <<E`)
get records as if they ran. The general rule for a remote command without such an expansion: when the
analysis cannot tell whether it runs its stdin, it counts only if it ends in an interpreter and `-`.

An unquoted `$(...)` in the local command is not always read. Before ssh it loses the pipe
(`cat p.sh | env X=$(y) ssh h bash`). In the host, the record shows no remote command, so one that counts
only because it ends in an interpreter and `-` is not marked (`ssh $(cat host) 'cat x | python3 -'`). In
the value of an option it leaves no record (`ssh -i $(pwd)/key h bash`). In the target of a redirection,
the word after it may belong to the target or to the remote command, and the signal is set when it would
be for any reading. With more than three such words it is always set.

### Verified remote shell scripts

Verified remote shell scripts have an opt-in command form. Stage the exact script locally inside
the workspace or `/tmp/opencode`, then generate the command with the CLI instead of hand-writing
its hash guard:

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

The audit stores the hash and inspection status, never the script body. When an opaque or truncated
SSH script is rejected, the agent receives guidance to stage a local copy and generate this form.
The CLI and the plugin must use the same installed package version.

### Local interpreter commands

Local interpreter commands (Python, Node, Bun, shell, Ruby, Perl, and compound commands that first
activate an environment) get the same bounded inspection when they name an explicit script. Inline
code, modules, stdin programs, dynamic paths, and remote-only SSH arguments are not misidentified as
local files. Versioned names such as `python3.12` or `node22` count as their interpreter. Shell and
Node options are followed using each interpreter's own option rules, so an option value such as
`bash -o pipefail` is not taken as the script, and local files preloaded with
`node -r`/`--require`/`--import` or `bun`/`deno --preload`, the `node --test-global-setup` file, and
the files passed to `node --test` or `tsx --test` are inspected too. Preloads named as packages, and
`node --test` glob patterns, are not. When the scripts together exceed the evidence limit, every
script keeps its record: a long script is shortened to its head, after redaction, and marked with
how many characters were left out. Only when the records alone are over the limit are middle records
replaced by a count, keeping the first and the last.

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
timeout, and bounded output. The repository is never modified.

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

Only regular text files inside the working directory, the worktree, or `/tmp/opencode` can be
included. A `cd` inside the reviewed command can move the resolution base for relative paths, but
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
A missing file that is redirected into ssh (`ssh host bash < script`) is reported and not rejected.
The primary agent gets an actionable instruction to create the file and retry. Every other SSH
case (sensitive, binary, blocked, or truncated evidence) remains a reviewer decision.
