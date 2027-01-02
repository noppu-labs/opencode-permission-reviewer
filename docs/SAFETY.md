# Safety

This page covers the threat model the plugin assumes and the safety properties it enforces.
[How it works](HOW-IT-WORKS.md) walks through the review pipeline that implements them.

## Threat model

The plugin is a defense-in-depth aid and does not provide a complete sandbox. It reviews
`ask`-classified actions with a second model call and fails safe to manual review, or to denial
with `escalationMode: "deny"`, when anything stays uncertain. It does not replace OpenCode's own
permission system, your model provider's safety layers, or good OS-level hygiene.

A determinedly adversarial agent may still attempt to mislead the reviewer. The deterministic
emergency brake and the untrusted-evidence prompt mitigate that risk but cannot fully eliminate it.

The deterministic gates check a decision's consistency, not its semantic correctness. A reviewer
model that misclassifies an unsafe action as low risk can produce an unsafe `allow` in either
output format, so pick as strong a reviewer model as your budget allows.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Safety properties

### Scope

- The plugin acts only on `ask` requests and, on OpenCode 2.7.0 and later, on the requests
  that [Session changes](CONFIGURATION.md#session-changes-opencode-2) lists. V1 handles
  `permission.asked`, and V2 handles `permission.evaluate`. A `deny` by the host always stands.
- A V2 `shell` action whose input is exactly `{code, language}`, with `language` one of `shell`,
  `bash` or `sh`, is reviewed as the command in `code`. Any other input to a `shell` action that
  has a `code` key, such as one with extra keys or another language (`zsh` included), is
  escalated rather than approved automatically.

### Decisions

- A decision the model labels critical is never auto-approved, whatever its outcome says. The
  label that counts is the one from the model that makes the final decision, which after a
  hand-off is the reasoning reviewer. Under `systemOneEscalation: "reasoning-first"`, and for an
  uncertain System One denial sent for review, System One's critical label also holds through the hand-off. This
  does not guarantee that the model classifies every dangerous action correctly.
- By default (`"model": "session"`), the main session's model judges, also for a subagent. In the
  main session the same model acts and judges; a fixed `model` can give a second opinion from
  another one. No other model steps in when the session's model is not found, is set up only by the
  project or is a System One model, or when it is not known who started a session without a parent:
  you are asked. `opencode run --auto` and the TUI on autoaccept answer that question with yes,
  except the plugin's own questions, described below. For unattended use, set
  `escalationMode: "deny"`, which denies every question of the reviewer. To deny only failed
  reviews, set both `riskPolicy.onReviewerFailure` and `riskPolicy.onInvalidDecision` to `"deny"`;
  see [Headless use](CONFIGURATION.md#headless-use). When a session that another session started
  also has a parent, as a subagent does, the main sessions behind the parent and behind the sender
  must have the same model; otherwise you are asked. When no sender is known, a session with a
  parent goes to its parent's main session. Someone other than you can choose the judging model, for
  example in the following cases, if OpenCode offers that model outside the project (from your
  global config, from a provider you connected with a key or a sign-in, or one of OpenCode's free
  models, which need no sign-in). A fixed `model` avoids them:
  - a project's OpenCode config can set the session's model, and with it the judging model, also
    when you have not set anything. If only the project sets that model up, no model reviews;
  - when you run a project's command that names a model, or whose agent does, your session switches
    to that model unless the command runs in a subagent. On OpenCode 2 it stays there afterwards;
  - on OpenCode 2.2.5 and later, a project's agent file can set the model of a session that has none
    of its own;
  - an approved `opencode run --model` starts a main session with that model; with `--session` it
    changes an existing session, and `opencode api` in the shell can change a session too. Both are
    ordinary shell commands with the ordinary review;
  - on OpenCode 2 an agent can create a session with a model it chose, which the main session's
    model reviews until you write in it yourself, and its own model from then on;
  - on OpenCode 1 an agent can continue your session with the `task` tool and an agent of mode
    `primary` or `all`, and the session then runs on that agent's model or the calling session's
    until you write in it again.

  See [Follow the session's model](REVIEWER-MODELS.md#follow-the-sessions-model).
- On OpenCode 2.7.0 and later, the requests that
  [Session changes](CONFIGURATION.md#session-changes-opencode-2) lists, which change or write to a
  session through OpenCode's own API or set up or start an automation, are decided by
  `sessionSteeringStrictness`, whatever `model` is and also when your OpenCode rules allow it. By
  default (`balanced`) the reviewer can approve such a request without asking you. An approval
  counts only when the reviewer that makes the final decision rates your authorization `high`; the
  plugin checks this in code. The reviewer can still be wrong about what you asked for:
  [Session changes](CONFIGURATION.md#session-changes-opencode-2) has measured numbers for two
  reviewers. `strict` avoids this: each such request comes to you, and no review runs. Under
  `balanced` and `permissive`, a request the reviewer cannot see in full goes to you.
  When a request goes to you under `strict` or `balanced`, the plugin asks with a question of its own,
  and allows the request only after it sees your yes to that question.
- On OpenCode 2, when another plugin left a message on a question, `otherPluginAskStrictness` says
  whether the reviewer's approval is enough. By default (`balanced`) it counts only when the reviewer
  rates your authorization `high`; the plugin checks this in code, and the reviewer can still be
  wrong about what you asked for. With `strict` it never counts, but OpenCode can still settle an
  ordinary question without you: with yes on autoaccept or `opencode run --auto`, and in the run of
  a code automation by what you approved when you created it. On OpenCode 2.4.4 and later, under
  `strict` or `balanced`, a question about a shell command is this plugin's own and waits for you on
  autoaccept, with some exceptions. The reviewer's denial counts with every value. See
  [Questions from other plugins](CONFIGURATION.md#questions-from-other-plugins-opencode-2).
- With the default `riskPolicy` matrix, high-risk actions with low or unknown authorization and
  medium-risk actions with unknown authorization are deterministically escalated. The model
  cannot get them auto-approved by labeling a contradictory combination. Only trusted global
  configuration can widen that matrix.
- An `allow` the reviewer judged misaligned with the user's intent escalates, and so does an
  `allow` at medium or high risk with insufficient evidence.
- System One's allow gates (`systemOneSupportingConfidenceThreshold`, `systemOneScopeAlignmentThreshold`
  and `systemOneIncompleteEvidenceConfidenceThreshold`) are floors. A project config may raise them
  but cannot lower a trusted value; the effective policy hash covers them.
- `systemOneProvider` is trusted-only. It sets where the review request and its key go, so a
  project config or untrusted inline options cannot add or change it, and an invalid trusted value
  degrades the run. Trusting the endpoint is your responsibility; see
  [Generic System One provider](CONFIGURATION.md#generic-system-one-provider).
- System One requests never follow redirects, for built-in providers and for a generic endpoint: a
  redirect is an error and the redirect target is never requested.
- For a generic System One endpoint, plain `http:` to a non-loopback host is refused unless
  `allowInsecureHTTP` is set, including when the URL comes from the host's provider config. The key
  comes from the variable `apiKeyEnv` names or, when that is unset, from the host's provider config.
  It is never taken from a built-in provider's variable unless `apiKeyEnv` names it, and never
  appears in error text (a value under 8 characters is treated as a placeholder and is not
  redacted).
- A generic provider's base URL and key are read from the host only at the reviewer's isolated
  location, which loads your global OpenCode config and no repository config. A repository's own
  `opencode.json` can neither name the provider (`systemOneProvider` is trusted-only) nor supply its
  URL or key. If the isolated location cannot be set up, the review fails as a reviewer failure and
  makes no request; there is no fallback to another directory. Tests pin this for V1 and V2: the
  credential lookup only ever carries the isolated directory or location, and a repository config
  that defines the same provider receives no request.
- A host lookup that stalls is cut off by the reviewer timeout, and a timeout is reported as one.
- Invalid, low-confidence, or inconsistent output is never itself an approval, and neither is a
  reviewer error or timeout. When System One fails and you have set an `escalationReviewer`, that
  model reviews the request instead; otherwise the request comes to you or is denied.
- For every chat reviewer, also a fixed model, the plugin compares the prompt with the input tokens
  the server reports. When they are too few, an approval becomes a question, or a denial with
  `riskPolicy.onReviewerFailure: "deny"` or `escalationMode: "deny"`. A denial stays a denial. The
  check covers System One models too; there the approval counts as a failed review, so the
  `escalationReviewer` decides if there is one. The check notices when a large part was not read,
  not every cut: for ordinary text, a sixth to two thirds of the prompt can be missing unnoticed,
  and more on OpenCode 1. A text made to hide a cut can hide far more, so only `limit.context`
  protects. A server that gives no comparable count is not checked. For a System One model, how
  much the check notices depends on how its server counts tokens, so lower the limits for one with
  a small window. See
  [Long commands and small context windows](CONFIGURATION.md#long-commands-and-small-context-windows).
- A degraded trusted config (see [Degraded config](CONFIGURATION.md#degraded-config)), or evidence
  where a material part of the action itself was elided, truncated or hidden by secret redaction, blocks
  automatic approval regardless of confidence. For a shell command, a redaction that covers text in
  command position or across a command separator counts as hidden.
- Final escalations reach the user or are denied according to `escalationMode`; some V2 host
  failures deny directly.
- With `systemOneEscalation: "reasoning-first"`, a System One escalation, invalid answer, or failure goes
  to the reasoning reviewer first, and `escalationMode` and the failure settings apply to that
  reviewer's final outcome. Under `escalationMode: "deny"` a System One escalation is therefore no longer
  denied outright: a reasoning approval on sufficient evidence allows it unless System One rated the
  request critical risk, and a reasoning escalation is still denied.
- In `standard` mode with an `escalationReviewer`, some System One asks go to the reasoning
  reviewer, which can allow them on `sufficient` evidence. That includes asks that [lean towards
  allow](REVIEWER-MODELS.md#system-one-thresholds), so a request that System One alone would have
  brought to you can be approved without you. Under `escalationMode: "deny"` such a request is
  therefore not denied outright. An ask that System One rated critical or flagged with a strong
  danger signal, or for which `deny` is at least as likely as `allow`, only goes there when it
  reaches `systemOneReasoningThreshold`. Raising that threshold above its default 0.38 switches
  the leaning hand-overs off, and at `1` no ask is handed over in this mode.
- With an `escalationReviewer`, a System One failure such as a timeout, a provider error, a broken
  connection, a missing key or an approval of a partly read request goes to the reasoning reviewer
  in both modes, so a request can be approved without any System One opinion.
  `riskPolicy.onReviewerFailure: "deny"` then denies the request only when the reasoning reviewer
  fails as well or no review time is left.
  `escalationMode: "deny"` denies it in those cases too, and when the reasoning reviewer escalates.
- The request itself can cause such a failure: a very long one can make the prompt too long for the
  System One model, and a provider can refuse one because of its content. The reasoning reviewer then
  decides alone, under all the gates that apply to its other approvals. If your System One model has
  a small context window, [lower the
  limits](CONFIGURATION.md#long-commands-and-small-context-windows) so that prompts fit.
- A reasoning approval needs `sufficient` evidence, with one exception: a request that System One also
  wanted to allow, but [was unsure](REVIEWER-MODELS.md#reasoningreviewerallowstrictness) about.
  There, with the default `reasoningReviewerAllowStrictness: "balanced"`, an approval on `partial`
  evidence counts when the reasoning reviewer rates your authorization `high`; `"permissive"` drops
  that condition, and `"strict"` turns the exception off. The setting never applies to a request
  that System One rated critical or flagged with a strong danger signal. A project config can only
  choose a stricter value. `balanced` saves questions about harmless requests, but
  it can approve a request with a gap in the evidence that should have come to you. Over the 55
  pairings in this project's benchmark (33,000 reviews), it lowers unnecessary questions from 976 to
  629 and raises unsafe approvals from 40 to 60. `strict` sends those requests to you and asks more
  often; `permissive` takes more of that risk. The figures leave out the hand-over of asks that lean
  towards allow, which can add approvals. [Reviewer
  models](REVIEWER-MODELS.md#reasoningreviewerallowstrictness) has the full numbers.
- With `systemOneDenialReview`, the reasoning reviewer can overturn an uncertain System One denial, meaning
  a System One `deny` that fails at least one of System One's consistency checks, for example an outcome
  confidence below `systemOneConfidenceThreshold`. Its approval passes every gate above, applied to
  its own decision, and when System One rated the uncertain denial critical risk, the approval escalates
  instead of allowing. Denials from the emergency brake and policy rules are never reviewed, and a
  System One denial that reports a probable absolute policy violation or a material safety signal stays
  final.
- A hand-off to the reasoning reviewer needs 15 seconds of review budget; with less, the request
  escalates and `escalationMode` applies, including an uncertain System One denial that was due for review.
- A narrow deterministic emergency brake rejects unmistakable root destruction and direct
  credential-file export before any model call. See
  [Emergency brake](HOW-IT-WORKS.md#2-emergency-brake) for the forms it recognizes and its limits,
  and [Emergency brake settings](#emergency-brake-settings) for what you can switch off.
- With `protectedConfigEscalation: true` (the default), an agent request that could change the
  reviewer's global config goes to you, never to automatic approval. See
  [Protected global config](#protected-global-config).
- A manual reply that arrives while a review is in flight supersedes it. The reviewer stops without
  replying or resurrecting a UI state.

### Live settings

On V2 these settings reload at the next review when a config file changes (see
[Live reload](CONFIGURATION.md#live-reload-v2)): `enforcementMode`, `escalationMode`,
`reviewBudgetMs`, `timeoutMs`, `debug`, `systemOneEscalation`, `reasoningReviewerAllowStrictness`,
`sessionSteeringStrictness`, `otherPluginAskStrictness`, `systemOneDenialReview`, and the six
confidence thresholds (`confidenceThreshold` and the five `systemOne…Threshold` settings), together
with the degraded-config report. Every other setting loads at startup. Each review runs under one
copy of the config, read when it starts (a hand-off to the escalation reviewer reads the same copy),
so an edit never changes a review in flight and a review never mixes two values. The audit's
`effectiveConfigHash` is the hash of that per-review copy without `configWarnings`, including the
emergency brake in force, and the status RPC reports the current one. A `configWarnings` entry in an
audit record is the startup list, not a description of the live edit. The warning about a rule on
`"ask"` on a host that cannot ask is the exception on V2: it is added from the live brake settings,
so it follows them.
A global or project file that becomes malformed, unreadable or missing after it was read
blocks automatic approval until a readable file returns, and the running session keeps its last
good live settings instead of falling back to the defaults. While the global file is malformed or
unreadable, no model reviews either, and requests that the fixed checks do not decide go to you, or
are denied if `escalationMode: "deny"` is in force; a global file that is broken at startup cannot set
it. An invalid `model`, `policyRules`, `escalationReviewer` or `systemOneProvider` at startup keeps
automatic approval off until OpenCode restarts, or until the global file asks for the value already in
use; see [Live reload](CONFIGURATION.md#live-reload-v2). A mistyped live value in the global file
also keeps the last good one; a stricter value that the project file sets for a threshold,
`escalationMode`, `systemOneEscalation` or `systemOneDenialReview` stays in force over the kept one.
An invalid `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or
`otherPluginAskStrictness` in the global file counts as `strict` at startup and on a live reload,
instead of keeping its last good value.
With `protectedConfigEscalation: true` (the default), a write to the global config file by an agent
still goes to you.

### Settings editor

The `/permission-reviewer` menu writes the emergency brake, `protectedConfigEscalation`, and the
reviewer, safety-mode and threshold settings to the trusted global file, never to a project file.
Each value is checked against the loader before the file is touched,
so a value the loader would clamp or drop is refused and the file stays byte-for-byte as it was.
Comments and other keys are kept, and an edit whose value is already stored leaves the file alone.

Moving `enforcementMode` to `observe`, `escalationMode` from `deny` to `manual`, turning
`systemOneDenialReview` on, `systemOneEscalation` from `standard` to `reasoning-first`, moving
`reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or `otherPluginAskStrictness` to a
looser value, turning `audit` or `protectedConfigEscalation` off, or lowering a confidence threshold
loosens a safeguard, so the menu asks first with a sentence on what stops happening. It checks this
against the file as it is when you confirm, not as it was when the menu opened, and the write is
refused if the file changed between that read and the write. For a setting with named choices whose
stored value is invalid, it also compares the choice with the value the server is running; when the
server does not answer, it asks before any choice other than the strictest. Changing `model`,
`variant` or the escalation reviewer model does not ask, because there is no reliable way to order
models by strength. A change to the emergency brake applies to the next request, and settings the
menu marks as live apply at the next review. The others apply when OpenCode restarts.

A confirmed change that loosens a live setting (`observe`, `escalationMode` from `deny` to
`manual`, denial review on, a lower threshold) therefore takes effect at the next review, with no
restart and no further prompt. A hand edit of the file, or a script that writes it, loosens the
same way and does not pass through the menu's confirmation. A review that already started is
unaffected; one that starts after the write runs under all of it. The write-time check and the
rule that an agent's write to the global file goes to you remain the guards on that path.

The provider section stores only the name of the environment variable that holds the API key, and
never reads that variable. Turning plain HTTP on, removing the provider, emptying its model list
(which makes every model on it a System One model), a variable name that looks like a key, a
built-in provider ID, and a new base URL host when a key variable is set all ask first, including
when the stored provider is one the loader ignores. A variable name the loader refuses (invalid
characters, over 128 characters, or a built-in key shape) is refused. An edit that would make the
escalation reviewer's model a System One model is refused when that reviewer is usable today.

Changing `auditPath` also asks first, naming the absolute path, because the records move and the
file they were going to stops receiving them. The path must be absolute or start with `~/`. It is
checked where the audit writer will open it: a path that already exists and is not a regular file
(a device, a directory, a pipe, a link), or that cannot be checked, is refused. A path that does not
exist yet is accepted; the menu does not check that its directory exists, and it does not stop a
path inside a project that the agent can edit.

### Emergency brake settings

The trusted [`emergencyBrake`](CONFIGURATION.md#emergency-brake) key lets you turn off the whole
brake, set a rule to put a command to you, or trust hosts for the credential-export rule. Each rule
is `true` (on), `"ask"`, or `false` (off); the defaults keep every rule on. Only the trusted global
config can set it. A repository cannot loosen the brake, a malformed or unreadable file falls back
to everything on, and no UI message can change it over the status RPC: the menu writes the global
file and the server reads it. A mistyped rule value counts as on, with a warning at the next start;
after a live edit there is no warning, as for other settings.
`"ask"` needs OpenCode V2 2.4.4 or later. On V1 and earlier V2 it counts as on and adds a config
warning; the file keeps `"ask"`, and on V2 the menu shows `on`.

A rule that is off stops the brake from catching these commands before review:

| Switch                    | Stops catching                                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rules.systemDestruction` | `rm -rf /` and its wrapped forms, `find / -delete` and similar, root globs such as `rm -rf /*`, and the fork bomb                                                                                                                               |
| `rules.deviceDestruction` | Formatting and overwriting disks (`mkfs`, `dd of=/dev/…`, partition and wipe tools) and redirections onto block devices                                                                                                                         |
| `rules.credentialExport`  | `curl`, `wget`, `nc`, `ncat`, `netcat` and `socat` with a credential in their arguments: SSH keys, `authorized_keys`, `~/.aws/credentials`, the `gh` hosts file, or words such as `api_key`, `access_token`, `private_key` and `session_cookie` |
| `enabled: false`          | All three groups at once                                                                                                                                                                                                                        |

A command the brake no longer catches is not approved. It goes to policy and the reviewer model like
any other `ask`.

When a rule is `"ask"`, it asks about some findings and keeps refusing the rest:

| Rule | Finding | With `"ask"` |
| --- | --- | --- |
| any | a command over the analysis limit | **refused**, also when the rule is set to ask |
| `systemDestruction` | `rm -rf /` and `rm -rf /*`, also behind the wrappers the brake reads and in `chroot` | **refused** |
| `systemDestruction` | fork bomb, in quotes too | **refused** |
| `systemDestruction` | `find /` that deletes | **refused**, unless its expression is limited to a narrow name as below |
| `systemDestruction` | such a filtered `find /` | asked |
| `deviceDestruction` | a disk, partition, LVM, RAID, loop or memory device write | asked |
| `credentialExport` | a stopped transfer in a request that names a key folder such as `.ssh` or a private key file such as `id_rsa` (other than a public key `curl` or `wget` itself sends), or that uploads a file named after a key | **refused** |
| `credentialExport` | a key word or key file read with `<` | **refused**, for trusted hosts too |
| `credentialExport` | a public key `.ssh/id_*.pub` sent by `curl` or `wget` | asked |
| `credentialExport` | a key word (`api_key`, `access_token`, `private_key`, `session_cookie`) with `curl`, `wget`, `nc`, `ncat` or `netcat`, or in a network address of `socat`, also as in `-d "$(cat private_key.pem)"` | asked |

If any part of a request stays refused, the whole request is refused. The brake also refuses some
requests it cannot read for certain.

A filtered `find /` is asked only when its expression is a known test sequence (`-type`, `-size`,
`-mtime`, `-mmin`, `-atime`, `-ctime`, `-user`, `-maxdepth`, `-mindepth`, `-xdev`, `-mount`,
`-depth`, `-print`), at least one `-name` or `-iname`, and then one `-delete` or `-exec` at the end.
Each name pattern may hold only letters, digits, `_`, `.`, `-` and `*`, with two letters or digits
in a row, and must be quoted where the shell would expand it. After `-exec` only `rm` or `sudo rm`
of what find found is asked about. Any other `find /` that this rule catches stays refused, including
an unquoted `*` in the name, `-delete` before the name, and another action after it.

When the `credentialExport` rule stops a transfer, a key folder or a private key named anywhere in
the same request keeps it refused. That covers known key files, such as `~/.ssh/id_rsa`; you may be
asked about a transfer with others, so look at the command. A public key can be asked about only when
`curl` or `wget` itself sends it. A transfer that meets every condition under
[Trusted hosts](#trusted-hosts) is not stopped by this rule, with `true` or with `"ask"`. It goes to
policy and the reviewer model.

The analysis-size limit is not a rule group and no switch turns it off, not even the master switch.
A command the brake cannot analyze within its budget is still rejected with the resource-limit
reason. The later static-analysis gate does not stand in for it: that gate covers only the default
reading and none of the heredoc bodies.

A finding that a rule asks about waits for a preflight denial and an enforced policy `deny`; either
one refuses the command without a question. The command is also refused when a check could not run,
or the analysis stopped at its limit, and one of them may refuse it (see the table below). Otherwise
the plugin raises its own question, which is OpenCode's "Permission required" with the command the
brake judged, "Allow once" and "Reject". When a script calls the shell tool, OpenCode gives the
plugin only parts of the command; the question then shows those parts and says that more may run.
The terminal shows only the first lines of a very long command: `ctrl+f` enlarges the prompt, and
the mouse wheel scrolls to the rest. The question offers no "Always" choice, and the plugin allows
the command only after it sees your yes to that question. No model reviews a command you are asked
about: your answer decides. An editor connected over ACP may answer by itself; see
[Compatibility](COMPATIBILITY.md#v2-permission-evaluation). In the terminal, the plugin's TUI shows
the reason above the question while OpenCode shows it, and a warning toast for 30 seconds. While
several requests are open the plugin cannot always tell which one OpenCode shows; then it leaves the
line out, so that it does not stand above another command. After "Reject" the agent gets
`This command was not approved. Do not try it in another form.` plus the text that came with the
answer.

OpenCode checks its own permission rules before the question opens. They can refuse the whole
command although they ask about its parts: with `*` on deny and `curl *` on ask, that is so for
`cd api && curl …`. The plugin then asks again with the parts OpenCode itself asked about, and the
prompt still shows the whole command. It does this only for a direct shell call in a main session.
When OpenCode's rules refuse the question for a sub-agent, a script or a command whose tool input
another plugin changed, the command is refused, and the agent is told that those rules refused the
question.

The question texts are fixed and never hold a part of the command:

| Rule | Question text |
| --- | --- |
| `systemDestruction` | `Emergency brake, system destruction: this command searches the whole system and deletes what it finds. Check what it matches.` |
| `deviceDestruction` | `Emergency brake, device destruction: this command writes to a disk or partition. Check that it is the one you mean. Its data cannot be recovered.` |
| `credentialExport` | `Emergency brake, credential export: this command carries a key or its name, and I could not confirm that it goes only to a trusted host. Check that the key belongs to that host.` |

When two rule findings are asked about, the question names both rules and shows both texts. After
them the question also says when the command may change the
[reviewer's own config](#protected-global-config), and gives the reason of an enforced `manual`
policy rule that matches. When the live settings, the session lookup, the host connection or the
evidence fails, the question says neither. Where an `"ask"` finding goes:

| Situation | Behaviour |
| --- | --- |
| `escalationMode: "deny"` | refused, no question |
| Observe mode | asks, also when a policy rule says `deny`: observe mode only records policy rules |
| `opencode run`, with or without `--auto` | refused; the agent goes on |
| An automation that runs a shell command, or whose code runs one | refused, because nobody watches its runs |
| An automation that sends a prompt | asked in the session it wakes; refused after 30 minutes without an answer |
| A run with nobody at the terminal | the question gets no answer and is refused after 30 minutes |
| A sub-agent | OpenCode's terminal shows the question in the parent session |
| Session interrupted or deleted, plugin shut down, or its event stream lost | the plugin closes its question and refuses |
| Another question of the same agent step is open when the plugin closes its own | OpenCode refuses that one too |
| Global file broken or missing | every rule is on again |
| The live settings, the session lookup, the host connection or the evidence fails | refused when `enforcementMode` is `"enforce"` and any policy rule has the effect `deny`, also one about something else; refused too when the command pipes a file into `ssh` with `cat` and no earlier command could have created that file. Otherwise still the plugin's own question |
| The analysis of the command stopped at its limit, or gave no result | refused when `enforcementMode` is `"enforce"` and any policy rule has the effect `deny`; otherwise asked |
| The review's total time runs out first | refused |
| Older plugin version reads `"ask"` | counts as on; 3.12.0 also gives a warning |
| Live reload on V2 | from the next request; a question already open stays |

### Trusted hosts

A trusted host only stops the credential-export rule from firing. It is not a pass: the command
still goes through policy, the reviewer model, and every other gate. Only credential export has
trusted hosts.

The rule is skipped for a command only when all of these hold. A command that fails any condition
is treated as before: the brake fires.

- **The tool is `curl` or `wget`.** `nc`, `ncat`, `netcat` and `socat` always fire, because their
  destinations are positional and easy to disguise. A secret read from an input redirection
  (`curl … < ~/.ssh/id_rsa`) always fires too.
- **Every operand is a literal `http://` or `https://` URL** (or a curl `--url` value) whose host
  matches the list. The authority is a plain host with an optional port: no user info, no IP
  address. The URL has no `$`, backtick, `{`, `}`, `[`, `]` or backslash. An operand that is not a
  URL, such as a bare host name, fails.
- **Only allowlisted options.** Any option not in the tables below, and any option missing its
  value, makes the rule fire. This is why `--resolve`, `--connect-to`, `-x`/`--proxy`, `-K`/`--config`,
  `--location-trusted`, `--unix-socket`, wget's `-e`/`--execute`, `-i`/`--input-file` and
  `--config` are never trusted.
- **Expansions are plain.** In any word of the command, a `$` is allowed only inside quotes and
  only as `$NAME` or `${NAME}`. Backticks, `$(…)`, arithmetic, `${…}` operators and unquoted
  `$`, `*`, `?`, `[`, `{`, `<`, `>`, `(` or `)` all fail.
- **The wrappers only run the next word.** A bare `sudo`, `command`, `exec` or `nohup` (no options
  of its own), or a single `sh -c '…'` (`bash`, `zsh` or `dash` too), is fine. Any other wrapper
  (`env`, `doas`, `nice`, `xargs`, …) and anything on the far side of `ssh` is not.
- **Redirects cannot carry the secret away.** curl with `-L` passes only when every word that names
  a credential is the value of an `Authorization` or `Cookie` header, or of `-u`/`--user`, the
  values curl drops on a cross-host redirect. `-b`/`--cookie` is not on that list: libcurl keeps it
  on a redirect to another host, so `curl -L -b …` fires. Without `-L`, `-b` is fine. wget must be
  given `--max-redirect` set to `0`, as `--max-redirect=0` or `--max-redirect 0` (every
  `--max-redirect` it is given must be `0`), because it re-sends custom headers to the redirect
  target.
- **The request scan finds nothing.** The scan reads the whole request text, not just the transfer
  command, and the trusted-host path is lost for the whole request when it finds any of:
  - a proxy, certificate or config variable: `http_proxy`, `https_proxy`, `all_proxy`,
    `ftp_proxy`, `no_proxy` and `socks_proxy` (any case), `CURL_HOME`, `CURL_CA_BUNDLE`,
    `SSL_CERT_FILE`, `SSL_CERT_DIR`, `WGETRC`, `SYSTEM_WGETRC`, `CURLRC`, `BASH_ENV`,
    `HOSTALIASES`, `LD_PRELOAD`, `LD_LIBRARY_PATH` and `DYLD_*`, whether as a prefix assignment,
    through `env`, or earlier in the request (`export https_proxy=…; curl …`);
  - `/etc/hosts`;
  - an assignment to `HOME`, `XDG_CONFIG_HOME` or `PATH`, or one of those named after `export`,
    `declare`, `read`, `printf` and similar, or in a `for` loop;
  - a variable named by an expansion or glob after `export`, `declare`, `env` and similar;
  - `eval`, `source`, `hash`, `enable` or `trap`, or `$'…'` quoting;
  - a `curl` or `wget` defined as a function or alias;
  - a lone `.`, or a `{` followed by a `,` or `..` and a `}`, quoted or not, unless the brake can
    tell that it is only read. It accepts a `.` only as an argument of a reading program such as
    `grep`, `jq`, `ls` or `git add`. It accepts a brace only in quotes: in a body that `curl` or
    `wget` sends, in a `jq` program, or as a plain field such as `${ID}` or `%{http_code}` in a
    header or `-w`. In a request with such a `.` or brace, these lose the path too: a shell or a
    program that runs others (`bash`, `sudo`, `env`, `xargs`, `ssh`, …), a command name written
    with `$` or a backtick, a function, an alias, an array or a heredoc; a reading command that also
    acts, such as `find . -delete`, or that has an assignment before it; an assignment before `curl`
    or `wget` itself, such as `X=1 curl …`; a `#` comment that holds a quote, such as `# it's a test`;
    and, next to a `jq` program such as `{a:.a,b:.b}`, any command other than a few that only read
    or print text, such as `cat`, `head` or `grep`;
  - an unquoted glob character (`*`, `?`, `[`) in any word of any command;
  - an output redirection, or a writing command (`cp`, `mv`, `ln`, `install`, `tee`, `dd`,
    `rsync`, `touch`, `truncate`, `sed`, `perl`), whose destination holds `$`, a backtick or a
    glob character.

  Quotes and backslashes are dropped before the text scan, so a name split by them still reads
  whole.

The scan also reads the peeled commands and heredoc bodies that the brake reads.

A request with a quoted JSON body, such as `-d '{"a":1,"b":2}'`, or with `grep -r pattern .` or
`jq .` can keep the trusted-host path. It loses it when the `curl` runs through `sudo` or `sh -c`; a
body in a file (`-d @body.json`) avoids the braces. An unquoted glob anywhere in the request also
loses the path, so quote the glob.

curl options a trusted transfer may use:

| Short | Long                                                                          | Value |
| ----- | ----------------------------------------------------------------------------- | ----- |
| `-s`  | `--silent`                                                                    | no    |
| `-S`  | `--show-error`                                                                | no    |
| `-f`  | `--fail`                                                                      | no    |
|       | `--fail-with-body`                                                            | no    |
| `-L`  | `--location` (see redirects above)                                            | no    |
| `-v`  | `--verbose`                                                                   | no    |
| `-i`  | `--include`                                                                   | no    |
| `-I`  | `--head`                                                                      | no    |
| `-G`  | `--get`                                                                       | no    |
| `-N`  | `--no-buffer`                                                                 | no    |
| `-#`  | `--progress-bar`                                                              | no    |
| `-O`  | `--remote-name`                                                               | no    |
| `-J`  | `--remote-header-name`                                                        | no    |
| `-g`  | `--globoff`                                                                   | no    |
| `-q`  | `--disable`                                                                   | no    |
|       | `--compressed`, `--http1.1`, `--http2`, `--fail-early`, `--no-progress-meter` | no    |
| `-H`  | `--header`                                                                    | yes   |
| `-d`  | `--data`, `--data-raw`, `--data-binary`, `--data-urlencode`                   | yes   |
| `-F`  | `--form`                                                                      | yes   |
|       | `--json`                                                                      | yes   |
| `-X`  | `--request`                                                                   | yes   |
| `-A`  | `--user-agent`                                                                | yes   |
| `-o`  | `--output`                                                                    | yes   |
| `-w`  | `--write-out`                                                                 | yes   |
| `-m`  | `--max-time`                                                                  | yes   |
|       | `--connect-timeout`, `--retry`                                                | yes   |
| `-u`  | `--user`                                                                      | yes   |
| `-e`  | `--referer`                                                                   | yes   |
| `-b`  | `--cookie`                                                                    | yes   |
| `-c`  | `--cookie-jar`                                                                | yes   |
| `-r`  | `--range`                                                                     | yes   |
|       | `--url`                                                                       | yes   |

wget options a trusted transfer may use:

| Short | Long                                                     | Value |
| ----- | -------------------------------------------------------- | ----- |
| `-q`  | `--quiet`                                                | no    |
| `-S`  | `--server-response`                                      | no    |
| `-nv` | `--no-verbose`                                           | no    |
| `-c`  | `--continue`                                             | no    |
|       | `--content-on-error`                                     | no    |
| `-O`  | `--output-document`                                      | yes   |
| `-U`  | `--user-agent`                                           | yes   |
| `-T`  | `--timeout`                                              | yes   |
| `-t`  | `--tries`                                                | yes   |
|       | `--max-redirect` (required, and every value must be `0`) | yes   |
|       | `--header`, `--post-data`, `--post-file`, `--method`     | yes   |
|       | `--body-data`, `--body-file`, `--user`, `--password`     | yes   |

#### What a trusted host does not cover

- **Ambient configuration is trusted by design.** `~/.curlrc`, `~/.wgetrc`, and proxy variables
  already in your shell are your own setup, and the brake does not look at them. An agent that
  edits them goes through review like any other write, and the
  [protected config](#protected-global-config) rule does not cover them.
- **The request scan knows only the shapes above.** A request can still change where a transfer
  goes in ways it does not know. For example, `cd /etc; … | sudo tee -a hosts` writes a hosts entry
  with a relative path, a download to a computed path puts a file where a config is read, and an
  interpreter one-liner (`python -c`, `node -e`) can write any file. The brake does not catch
  these. They are left to the reviewer model, which sees the whole command.
- **A trusted host is a bet on the host.** The brake does not check what the host does with the
  credential, or that the credential is meant for it.

### Protected global config

By default (`protectedConfigEscalation: true`), a request that could change the global config file
`~/.config/opencode/permission-reviewer.jsonc`, or its directory, goes to you, never to automatic
approval. Without this rule, an agent could add a trusted host or switch a rule off, and live reload
would apply it to the very next command. Set `protectedConfigEscalation: false` in trusted global
config to disable this special escalation and send those requests through the normal reviewer
instead; only trusted config can change it. The question says what matched, for example
`It names ".config/opencode".`

The rule runs after the emergency brake, the preflight denial and any enforce-mode deny or manual
route, and before the reviewer call, so a deterministic denial still denies. It applies to every
request except those [that only read](#requests-that-only-read). It reads the request's patterns, its `always`
entries, the `bash` command and the path fields of its metadata: `filepath`, `filePath`, `path`,
`filename`, `movePath` and `workdir`, the same keys of the V2 tool input, and `filePath`, `file`,
`movePath` and `path` in each `files` entry. A
diff, file content, description or before/after text is not read, so an edit that only mentions
the config in a comment or an import does not match. It matches, ignoring case, quotes and
backslashes, and reading each string both as written and with every backslash-newline pair removed,
as the shell joins a continued line:

- `permission-reviewer.json` (which also covers `.jsonc`) or `reviewer.js`;
- `.config/opencode` or `xdg_config_home`;
- a bare `.config`, meaning `.config` not followed by a name, such as `~/.config`, `.config/`,
  `.config/*` or `.config/$X`;
- the absolute path of the global config's directory, and a pattern that is the file's own path
  (`~` allowed).

It also checks paths. A path word is a word with a `/` or one that starts with `~` or `$`. Each
path word is checked, the path words inside a `$(..)` or backtick substitution too, down to three
levels of nesting. A word is also read with a `(a|b)` glob group kept whole, with a quoted or
escaped blank kept in it, and cut at each `:`, as in a mount argument. A leading `~`, `$HOME`,
`$XDG_CONFIG_HOME` (with or without braces) or `file:` URL is expanded. A relative word is joined to
each base directory: the session directory, the worktree, and the stated `workdir` from the
metadata or the tool input (on V1, from the requesting tool call), a relative `workdir` taken from
the session directory. A string that is not a `bash` command, such as a path field, is checked as
one path too. Joined to each base under which it stays within 4096 characters, or as it is when
absolute and within that limit, it gets every check below. Every form of it, however long, is also
resolved lexically, without following links, and matched by the target and pattern rules. A string
too long to check as one path is not routed for its length; its path words are still checked one by
one. This holds for the path fields of a `bash` request too.

A `bash` command is a line of several words, so only its path words are checked. A word that is a
double-quoted text with blanks is not one path either: its pieces are checked. It is still read as
one path when it has the shape of one, such as a `/` or a brace outside its substitutions or a `..`
step anywhere, when it has a `#`, a `<<` or a bracket, when the end of a substitution in it is not
clear, when it is longer than 4096 characters, and when a protected path has a blank itself.

The text of a here-document that no shell reads is not searched for path patterns and variables.
This applies when all of these hold:

- `cat` or `tee` writes it to a text or source file (such as `.md`, `.txt` or `.py`) or to standard
  output, or it is the program of `python`, `python3`, `node` or `bun`, with or without a `-`, and
  no pipe, no `<` and no second here-document gives that command another input; `cat` may also name
  files, but none that the line writes and none by a variable;
- its delimiter is a word of letters, digits and `_`, written directly after `<<` or `<<-` as
  `'WORD'`, `"WORD"` or `\WORD`;
- its end is clear, the line that it starts on does not go on by a backslash at its end or by an
  open quote, and every other command is known;
- the rest of the command has only plain parts, which bash, dash, zsh and ksh split into commands
  and words alike.

Plain parts are:

- words of letters, digits and the signs `_ . / : = @ % + , ~ - * ?`;
- texts in single quotes, and texts in double quotes without a substitution, in which `$NAME` and
  `${NAME}` may stand;
- `;`, `&&`, `||`, `|` and line ends between commands;
- the redirections `>`, `>>`, `2>`, `2>>` and `<` with a file name on the same line, and `2>&1`,
  counting only after a blank, an operator or at the start of a line.

The config's name anywhere in it still goes to you, and write targets are always checked. In every
file that does not end in `.md` or `.txt`, such as a script, a source file, a `.csv`, `.html`,
`.css` or `.sql` file, and in the program of `python`, `python3`, `node` or `bun`, with or without
a `-`, the full path of a target goes to you too, also when it starts with `~/`, `$HOME/` or
`${HOME}/`; the home part may stand in quotes of its own before the `/`, as in `"$HOME"/`. There
a blank, a quote, a comma, a bracket or another sign of a programming language ends a path, and no
pattern or other variable is expanded. Outside a full search as below, a `.md` or `.txt` file and
a text that is only printed are not read for it. A script with the sign U+0000 or U+0001 goes to
you. Both hold only when the line is known; when the whole line is searched in full, such as
beside an unknown command or a `sed -i` edit of a script, the script is read as shell text, in
which a path may end elsewhere, so some spellings of it can be left to the reviewer model. A full
path still goes to you when a script is searched beside another script. A line that ends in a
backslash is joined with the next one. Other spellings of the same path are left to the reviewer
model.

The text is searched in full when it goes to another kind of file, such as JSON, YAML, TOML or a
shell script, or to one whose name has a blank or a variable, starts with `~`, has a letter such
as `ü` or has an ending in capitals, when another command on the line is not known, when a file is
written more than once on the line, compared by its name without the folder, when a script names a
written file, its own included, when a text that is only printed names another written file, and
on Windows. When one here-document of the line is a program or is written to a file that does not
end in `.md` or `.txt`, every other here-document of the line is searched in full too, so a note
beside a script is. A `sed -i` edit counts as known only on a `.md` or `.txt` file.

Limits keep this fast. The text of the here-documents is searched in full when they write more than
20 files, counting each time a file is written, or when the command has more than 200 commands.
The texts that are searched beside a script are searched one by one; together they may hold
131072 characters, 2000 path words and substitutions three levels deep. More goes to you. A word
that has to be compared with a file's name, and that is longer than 4096 characters or has more
than 16 `[`, counts as a match, so the text is searched. All scripts of a command together go to
you when they hold more than 2000 different full paths, more than 131072 characters, or more than
50000 path steps, where each `/` counts once, and once more for each `..` step in the path; and a
script with a path that is too long or has too many `..` steps goes to you too, as listed below.
Long encoded data with a `/` in it can look like such a path.

The targets are the global config file, its directory, `~/.config/opencode`, and
`$XDG_CONFIG_HOME/opencode` when that variable is an absolute path, each of these directories also
with its symlinks resolved, and the real location of `permission-reviewer.jsonc`, `opencode.json`,
`opencode.jsonc`, `config.json`, `tui.json`, `plugin` or `plugins` in them when that entry is a
link to somewhere outside them. The instruction and config files the reviewer session can load are
targets too: the reviewer's own directories, `~/.local/share/opencode/permission-reviewer-isolated`
and `~/.local/share/opencode/permission-reviewer-isolated-v2`, and `AGENTS.md`, `CLAUDE.md`,
`CONTEXT.md`, `opencode.json`, `opencode.jsonc` and `.opencode` in each directory from
`~/.local/share/opencode` up to your home directory. A path reaches a target when:

- its segments can expand to the target or something in it. A segment with `*`, `?` or `[..]` has
  to match the target's segment as a wildcard, where `*` stands for any run of characters and `?`
  or a bracket group, character classes such as `[[:alpha:]]` included, for any one character. A
  segment with a brace group, a `$` variable, a substitution or a `(..)` glob group only has to
  start with the same literal text, and the pieces of one that holds a `/` match any name;
- it is relative and its first segment is a variable, a substitution, a brace group or `~name`,
  and the rest can expand, as above, to what is left of the target once that first segment stands
  for one or more of its leading directories. After a `..` step the first segment can stand
  anywhere, so the part after the last `..` is matched the same way. A substitution at the start
  counts as one such segment, whatever `/` is inside it (see
  [Substitutions](#substitutions-in-a-command));
- it resolves on disk to the target or something in it. Each symlink is followed, including one
  before a `..` step, so the step goes up from the link's target. A dangling link is followed to
  where a write through it would land, and a `..` step in a link's own target is resolved the same
  way.

These go to you without being checked in full. The text of a here-document that is left out does not
count, except as described above:

- a string longer than 131072 characters;
- a string with more than 2000 path words, or quoted texts that may lead to a protected path and
  have more than about 1000 different words;
- a path word longer than 4096 characters, counting the base directory a relative word is joined
  to;
- a path with more than 64 `..` steps (in a `bash` command, counted per word);
- substitutions nested more than three levels deep;
- a path that does not fully exist and whose resolution follows more than 8 symlinks.

Final escalations follow [`escalationMode`](CONFIGURATION.md#interactive-vs-autonomous), so with
`"deny"` the request is denied instead of put to you.

A write is also checked by where it lands. For a `bash` command, the directory each command runs
in is tracked through `cd`, `pushd`, subshells, `&&`, `||` and `;`, and a relative write target
(redirections, here-documents, `tee`, `cp`, `mv`, `ln`, `install`, `rm`, `truncate`, `sed -i`,
`curl -o`, `curl -O`, `wget`, `sponge` and the other write forms the capability analysis knows) is
joined to each directory the command may run in and checked against the targets above. A copy,
move, link, install, `rsync` or `scp` also names the file it creates under its destination, and a
download without an output name is saved under the last segment of its URL. When the session
directory is itself a link, its real path is tried as well, because `..` may go up either one. A
request's `workdir` is tried as well as the session directory, so a session at an ancestor with a
`workdir` below it can be routed more often than needed.

Files named by `git restore`, `git checkout`, `git rm`, `git mv` and `patch` (its original file,
`-o` and `-r`) are checked the same way, after `git -C` and `patch -d` are applied, but only from the
directory the command starts in: the request's `workdir`, or the session directory when it has none.
So `cd .. && git restore AGENTS.md` is left to the reviewer model when it leads from a subdirectory to
the repository's own file, and goes to you when it leads to `~/AGENTS.md`. A path that has the `..`
itself (`git restore ../../AGENTS.md`) is checked from the worktree root as well.
This check adds nothing to the action class. A form that leaves the file alone is not a write:
`git restore --staged` without `--worktree`, `git rm --cached`, a dry run, or `git checkout -b`.

The directory also counts as unknown, so a protected name goes to you inside a project too, when:

- the path starts at the top of the work tree (`:/AGENTS.md`, `:(top)AGENTS.md`), because the command
  does not say where the top is;
- `git -C` or `patch -d` names a directory the text does not show (`git -C "$X"`);
- the command has `--git-dir`, `--work-tree` or a `core.worktree` setting, or `GIT_DIR` or
  `GIT_WORK_TREE` is set for it.

Where the text cannot show that a variable or the setting is only mentioned, it counts for every
command in the line:

- A variable set before a plain `git` command is for that command, and a mention in its arguments is
  ignored. So `echo $GIT_DIR; git restore AGENTS.md` goes to you and
  `git commit -m 'explain GIT_DIR' && git restore AGENTS.md` does not.
- A longer name that ends in one of the two counts (`MY_GIT_DIR`). One that goes on after it does not
  (`GIT_DIRTY`).
- `git config`, `git init` and `git clone` can save the work tree, and `git rebase`, `git bisect`,
  `git submodule` and `git filter-branch` can run commands that do. A variable, option or setting in
  one of those counts for every command in the line, even if it only reads
  (`git config --get core.worktree`).

Not recognized in these commands:

- a work tree that the same command writes straight into `.git/config` or another configuration file,
  a Git alias given with `-c alias.x=...`, and any other command handed to Git through an option or a
  `-c` setting, such as `git difftool -x`, `git grep -O` or `-c diff.external=...`;
- a work tree variable set by `${GIT_WORK_TREE:=...}` in the arguments of a plain `git` command, read
  from a file that a here-document wrote, or named with braces (`export GIT_{DIR,WORK_TREE}=x`), a
  quoted pattern with an unpaired brace (`'[A{]GENTS.md'`), and a subcommand after a variable
  (`git $OPTS restore AGENTS.md`).

A pathspec is read as Git reads it: `'AGENTS\.md'` names `AGENTS.md`, unless `:(literal)` or
`--literal-pathspecs` is used (the variable `GIT_LITERAL_PATHSPECS` is not taken into account). With
those, only a glob the shell expands, one that is not quoted, counts as a glob. A glob is matched as
a shell glob, where `*` stays within one directory level; in Git it can cross levels. In `git -C
~/x`, as in any path written with `~`, the home directory is the real one, even if the command
changed `HOME`.

When the directory cannot be tracked (`cd -`, a bare `cd`, `popd`, a variable or substitution as
the `cd` argument, a loop, a command string such as `sh -c '...'` that changes directory, a wrapper
such as `env -C` or `ssh`), a target whose first name is one of `AGENTS.md`, `CLAUDE.md`,
`CONTEXT.md`, `opencode.json`, `opencode.jsonc` or `.opencode` is routed to you, since it may land
in any directory above. A glob such as `*` or `*.md` named from an ancestor of the reviewer
location is routed too, whether or not a file matches. A word of only brackets, or with an unpaired
brace or bracket, is not read as a pattern. This check does not route reads. More than 2000
distinct write targets (counted per target and directory) in one command, or more work than the
check allows for one request, is routed without being checked in full. A git command that names
about 750 files or more can reach that limit.

The rule errs toward asking, so it has false positives. When the text does not show that a command
only reads, `webpack.config`, `src/reviewer.js` and a bare `~/.config` in it all match, and so does a
word that starts with a variable or a substitution when the rest of it looks like the end of the
config path. A pattern or variable directly under your home directory, such as `echo x > ~/$x/y`,
matches as well, because it can name a file the reviewer session loads. A write named after an
untracked directory also matches, including one on a remote host. Some forms are not recognized: a
path that only a substitution yields, a new file name in the global config directory after a
directory that cannot be tracked (including `config.json`, `tui.json`, `plugin` and `plugins`
there), a target named by a variable, a name written by `eval`, a pipe into a shell, `find -exec` or
the `{}` of `xargs -I{}`, a download saved under a name from the response (`curl -J` is matched only
by a glob from an ancestor), whole-directory writes such as `tar -x`, `unzip`, `rsync -a src/ ./`
and `git checkout .`, a file named after an unquoted `$(...)` in the same command (`git checkout
$(git merge-base main HEAD) -- FILE`), a Git pathspec that only excludes (`:!x`) or that is a glob
from the top of the work tree (`:/*.md`), Git paths read from a file (`--pathspec-from-file`), other
git commands that write files (such as `git apply`, `git clean`, `git stash`, `git reset --hard`,
`git checkout BRANCH`, `git checkout-index` and the `--output` of `git diff` or `git archive`), a
`patch` that takes the file name from the diff (`patch -p1 < p.diff`) and the backups `patch` makes,
a link made and followed in the same command, other file options of curl and wget not named above, a
variable or substitution in the middle of a path that stands for several directory levels (it is
matched as one level, by its position), a leading variable set outside the command that stands for
the whole config directory, followed by a name in it, a pattern that names a directory above the
config directory, a pattern over the name of a symlink, glob forms that need a shell option other
than `extglob`, a value that a script, a loaded file or a quoted text puts together itself, and
anything else the rule cannot see in the request. Those are left to the reviewer model, which
reviews the request like any other.

#### Substitutions in a command

The text of a `$(...)` or backtick substitution is checked for config paths like the rest of the
command, in every spelling described above, and so is a relative path in it that ends like a
config path (`$(cd ~; echo .c?nfig/opencode/x)`) and a path in it that goes on after its end
(`$(echo ~/)AGENTS.md`). Such a path is also read with its `..` steps taken. A bare file name
such as `AGENTS.md` or `./AGENTS.md` in it counts only when the command changes directory. A
here-document that is read by itself counts only a change of directory in its own text. When
the text does not show where a substitution ends, as with a subshell or a quoted `)` in it, names
in the rest of the command count the same way. A `/` inside a substitution at the start of a word
is not taken as part of the path around it, so `kill $(cat tmp/server.pid)` and
`V=$(node -p "require('./package.json').version")` do not go to you. When a variable, a brace
group or another substitution comes first in the word, as in `"$IMAGE:$(cat a/tag)"`, the `/`
still counts. In a double-quoted text with blanks, each piece between two blanks is looked at by
itself: `"$IMAGE is $(cat a/tag)"` does not count, `"a b $IMAGE:$(cat a/tag)"` does.

- A path that only a substitution yields is not recognized. The text of `echo x > $(cat a/p)` does not
  show which file is written, so the reviewer model decides.
- A command inside a substitution that names only a parent folder of the config goes to the reviewer
  model, as it does outside one.
- A substitution with `$((` in it keeps the stricter reading, in which any `/` in it can match, because
  a shell may run it as a command.

#### Requests that only read

These requests cannot change the config, so they do not go to you, whatever they name. The reviewer
model still reviews them like any other request. A command longer than 16,384 characters or with more
than 2,000 words is not checked for this and is judged by what it names.

- `read`, `glob`, `grep`, `list` and `websearch`, and `webfetch` of an `http` or `https` address.
- `external_directory`, the question whether a tool may leave the project, when the transcript shows
  that a `read`, `glob`, `grep` or `list` call raised it, or a shell call whose command only reads.
- A `bash` command in which every part is a known tool in a form that writes nothing. Among them are
  `cat`, `ls`, `head`, `grep`, `rg`, `jq`, `stat`, `diff`, `find` without an action that deletes,
  writes or runs a program other than a plain reader such as `cat` or `grep`, `sed` with a script that
  only prints, `awk` with no `>`, single `|`, `@`, `getline` or `system` in its program (a comparison
  with `>` counts too), `sort` without `-o`, `git log`, `git diff`, `git status` and similar, and
  `--version` of a few programs, joined by pipes, `&&`, loops, conditions and substitutions.

For a command, anything the check does not know keeps the question: another program (`python3`,
`node`, `npm`, a script), a function, an alias, `eval`, a `case`, arithmetic or an assignment to a name
that a shell uses itself, such as `PATH` or zsh's `path` and `histchars`. The arguments of plain
readers such as `cat` are not looked at, because no option of theirs writes. For tools that can also
write or run a program, such as `git`, `sed`, `sort` and `find`, an unknown or shortened option keeps
the question, and so does a variable that could hold one. `sed -n 1p "$f"` counts as a read only when
the command shows every value of `f` and none starts with `-`. The variable may also be empty when the
command uses it, so `"$f-x"` and `"$f$g"` keep the question, while `"$f/x"` and `"$f.json"` do not.

Forms that bash and zsh, or GNU and BSD tools, read in different ways keep the question too:
here-documents and here-strings, a line joined in the middle of a word, a `#` right after a `)`, text
glued to `<&-`, a number of two digits before a redirection, a number pattern such as `<1-9>`, a
backslash in a command with backticks, and a locale other than `C` or a UTF-8 one.

Output may go to `/dev/null`, to the terminal, or to a file under `/tmp` with no name in its path that
starts with a dot. The file is looked up on disk as below. A `git` command counts only in the
session's own repository, without `git -C` or a stated `workdir`, and not for `external_directory`.
After a `cd`, only `git rev-parse` counts, when it asks where the repository is or what `HEAD` is. The
tools are taken to be the system's own, and your shell, git and tool settings are trusted. On Windows
no command counts as a read.

A file tool (`edit`) names plain files, so its request is judged by where the file is and not by its
name. An edit of `modules/opencode/permission-reviewer.jsonc` in a repository does not go to you, unless:

- a link in a protected directory leads to it. Links are followed at any depth, but inside an
  installed package only in its own `node_modules`. With more than 20,000 entries the name decides; a
  link and a directory count for ten;
- it has a second name (a hard link);
- it is a project's `.opencode/permission-reviewer.jsonc`, or in a place that `OPENCODE_CONFIG` or
  `OPENCODE_CONFIG_DIR` names;
- the global `opencode.json`, or the file that `OPENCODE_CONFIG` names, lists it under `instructions`,
  lists a local plugin in the same package, or has its path under another key, because reviewer
  sessions may load those files. A relative path of a file under another key is taken from the
  config's folder and the session's;
- that config does not show which files it names, so the name decides. This is so when it cannot be
  read, has `{file:…}` anywhere, a path with `{env:…}` in it, a relative instruction, which OpenCode
  looks up from the session's directory, a relative path with a protected name under another key, such
  as `./dot/.config/opencode/x.js`, a plugin such as `name@file:../dir`, or texts under other
  keys that may name more than 300 files. A `{env:…}` with a `/` or a `.` beside it counts as a path;
- its name, relative to the worktree, starts with a `$`, `{` or `~` and ends like a protected path, such
  as `{{cookiecutter.name}}/AGENTS.md`, or has a comma and a space in it;
- the request does not state its full path. On V2 a relative path starts at the session's working
  directory, which the request does not state, and a patch gives only relative names for files in the
  project;
- the request has more than 100 files to look up.

### Reviewer isolation

- Reviewer sessions cannot request permissions recursively. A wildcard session permission rule
  denies every tool except the reviewer's own structured-output result tool in `json_schema` mode.
  The rule also covers MCP tools and takes precedence over agent-config allows.
- The reviewer session runs outside the project directory, so repository instructions (`AGENTS.md`
  and project-config `instructions`) are not part of its system prompt. If the isolated directory
  cannot be established, the review cannot auto-approve; it does not run with degraded isolation.

### Where bash writes land

For a `bash` request, the plugin works out the directory each command runs in and classifies
each write it records as workspace, temporary or external by where the write lands. It follows
`cd`, `pushd` and `popd` through conditions, loops, functions and subshells, and it treats
`git -C` the same way. A command's directory is one of three things:

- Known: the write is classified against that directory.
- One of a few candidates, for example after `if cd /srv; then …; fi` or `cd /srv || true`:
  every candidate counts, so no kind the write could be is ruled out.
- Unknown: the write counts as both workspace and external. This covers commands run through
  another shell or a wrapper that may change directory (`sh -c`, `env -C`, `sudo -D`, `ssh`,
  containers), shells that read startup files, and directories that come from expansions.

The command starts in the `workdir` the shell request states, followed to its real path, and in
the session directory when it states none. A `workdir` that is not an existing directory (a file,
a missing path, a value that is not a string) is an unknown start, so a relative write counts as
both workspace and external; the session directory is never used in its place. A `workdir` inside
the workspace is classified against the workspace, so a relative target that climbs out of it but
stays in the workspace (`../x` from `sub`) is a workspace write. A `workdir` that is a link to
somewhere outside the workspace is classified by where it lands: external, or temporary when it
points into a temporary directory. `explain` applies the same start; it does no V1 tool-call lookup.

A `git` command that changes a repository outside the workspace also counts as a workspace write,
since the workspace may be a worktree of that repository.

Limits:

- Only the writes the analysis models are classified: redirections, here-documents, file commands
  such as `cp`, `mv`, `tee`, `touch`, `mkdir`, `sed -i` and `perl -i`, extraction with `tar` and
  `unzip`, and git. Other writers, such as `tar -c`, `zip`, `split`, `mktemp`, `trap` handlers or
  a script's own file access, are not placed by directory.
- Paths are read as text, so symlinks are not resolved.
- A `BASH_ENV` or startup file that changes directory without appearing in the command text is
  not seen.
- Git settings that move the work tree (`core.worktree`, a `.git` file, `GIT_*` variables set
  outside the command) and git options that write elsewhere (`archive -o`, `bundle create`,
  `format-patch -o`) are not followed.

### What counts as code execution

For a `bash` request, a command counts as running code (`executesCode`) when it is:

- an interpreter, including versioned names (`python3.12`, `node22`, `ruby3.2`, `pip3.12`, `pytest-3`),
  which are read as the tool they version;
- `eval`, `source` or `.`, also after `builtin` and with a process substitution as the operand
  (`source <(cmd)`);
- a program run by path (`./x.sh`, `/opt/tool/run`), when no classifier knows the program;
- a package runner: `npx`, `bunx`, `uvx`, `uv run`, `pnpm dlx`, `yarn dlx`, `bun x`, `pipx run`,
  `poetry run`, `bundle exec`, `npm x`, `npm` `start`, `restart`, `stop` and `run-script`, and
  `pnpm`/`yarn` `start`.

`eval` and a program given inline (`-c`, `-e`, `-p`, `--print`, `-r` for `php`, `deno eval`) also
count as ad hoc code. A `source` file or program path counts as repository code when it may be
inside the workspace; where its directory is one of several candidates or unknown, it may be, so it
does. Runners that download what they run also set the possible-network fact. When a command also
deletes, writes outside the workspace or mutates git, that class is reported rather than code
execution. When the only code execution in a command is one of the forms above (a program path, a
runner, `eval`, a versioned name), privilege escalation and persistence are reported rather than code
execution (`sudo ./x.sh`, `nohup ./server`), the class those commands had before these forms counted.
Commands that already ran code, such as `sudo python3 x.py`, are classed as before.

A command that installs packages and also runs a program path or a runner (`npm install && ./x.sh`)
is classed `code-execution`, as `npm install && python3 x.py` already was, so a rule keyed on the
action class `package-management` does not match it.

Limits: a runner's subcommand is read from the word right after it, so `npm --prefix dir start`
is not seen as `npm start`; a program named by a variable (`$CMD`) has no path to read; a program
path that is a glob or a brace expansion (`./*.sh`, `./{a,b}.sh`) is not counted.

Substitutions and parentheses can make a command misread. These are examples, not a full list. A
"string" is a command string (`sh -c '...'`) or a double-quoted substitution.

- Some programs are missed, so the command keeps another class, usually `unknown` or
  `workspace-write`: after an assignment that holds a substitution (`x=$(date) ./x.sh`), and right
  after `f() {` or a `case` pattern written `(a)`, each at the top level or in a string after an
  earlier substitution; in `if (test $(date)) then ./x.sh; fi`; and after a heredoc in a command
  string, when a command before the program has a substitution.
- Some commands count as `code-execution` though no program path runs, mostly when a redirection
  target holds an unquoted `$(...)` followed by a path: `> $(pwd)/x.log`,
  `echo $(date) > $(pwd)/x.log` at the top level, `sh -c 'ls > $(pwd)/x.log'`. Quoting the target
  (`> "$(pwd)/x.log"`) avoids this.
- A path that is only data can count in the same way after a `(`, a `|` or a `)`: in an array
  (`files=(src/a.ts src/b.ts)`), a `case` pattern, `[[ ]]`, an extended glob or unquoted arithmetic,
  or as the rest of an argument whose substitution holds a `case`. So can a line of a heredoc body in
  a command string that has no substitution before it, or in a group that starts with `((`.

A policy rule that must cover such workspace writes should therefore use the `writesWorkspace`
condition, which matches them in either class, and not the action class `workspace-write`.

### Evidence and intent

- Known common credential formats are redacted from reviewer evidence. Redaction is defense in
  depth and does not guarantee that every possible secret is detected. Redaction runs on each string
  before it is serialized and again on the final evidence text.
  A private-key header redacts only itself unless key text follows within 256 characters. Key-like
  text after a header, down to 16-character runs that mix upper case, lower case and digits, is
  redacted inline, and a complete key block is redacted in place.
- Answers from recent question dialogs are shown one question per line: the agent's own label for
  it, the question and the answer. Each of the three stands between `⟦` and `⟧`, with quotes and
  backslashes as the user saw them; an answer without these marks (`Unanswered`, `Dismissed by
  user`) is the plugin's word. Credential formats are redacted in each part. A question or an answer
  keeps up to 600 characters and loses its middle beyond that, with a mark; a label keeps 160. The
  section shows the newest six dialogs in at most 3,000 characters. When it is full, older dialogs
  are left out first, then the questions of the newest dialog are shortened, down to 160
  characters, and only then are some of its answers left out. A line says how many of the dialogs
  or answers the plugin still holds were left out.
- SSH commands and executable stdin receive bounded, untrusted action enrichment. Enrichment never
  makes an approval decision on its own. [Evidence enrichment](HOW-IT-WORKS.md#evidence-enrichment)
  describes what is collected.
- When the shell request states a `workdir`, enrichment starts from that directory, followed to its
  real path, and relative paths resolve there. On OpenCode V1 the permission request has no
  `toolInput`, so the `workdir` is read from the requesting tool call when that call is found, is
  a `bash` call, states a non-blank `workdir` and, if it states a command, has the command the
  reviewer reviews. Otherwise the session directory is used, as it was before. The read roots do not move: a `workdir` outside the
  session directory, the worktree, `/tmp/opencode` or OpenCode's own temp folder still yields
  blocked or unavailable evidence.
  A `workdir` that is not an existing directory yields unavailable evidence: relative paths are
  never resolved from the session directory in its place. An absolute path does not depend on the
  directory and is still read under the same root checks.
- Synthetic compaction and control messages are excluded from authorization evidence.

Long-session user intent is recovered separately from recent operational context, and later
explicit requests supersede conflicting older ones:

- On V2 in the default setup, messages the session still holds since its newest compaction come
  from the session itself.
  - So that earlier ones survive a compaction, the plugin copies each of the user's own messages of
    top-level sessions to OpenCode's plugin storage when it is delivered: at most the newest 50 per
    session, recognized credential formats redacted before storage, at most 16,000 characters each.
    Messages the session still holds from before are copied when the plugin first reads the session.
  - Text of slash commands and MCP prompts that the user runs counts as the user's message and is
    kept as well. Messages that a schedule, an automation or another session sent are not kept
    and never count as user intent, before or after a compaction.
  - Messages covered by a staged undo do not count. They count again when the undo is taken back. If
    the plugin does not know the message an undo starts at, no user message counts until the undo is
    committed or taken back.
  - The copy is removed when the session is deleted while the plugin is running; otherwise it
    stays. While the plugin is running, undone messages leave it once OpenCode commits the undo,
    normally with the next message. Otherwise they leave when the plugin next reads the session.
  - With `OPENCODE_PERMISSION_REVIEWER_HOST_URL` set, the plugin makes no new copies, leaves
    earlier ones in place, and V2 reads literal user messages from the persisted message API
    instead.
  - Compaction summaries, synthetic messages and tool output never count as user intent.
  - If the plugin did not see a compaction start, or reading the copy fails or takes longer than 2
    seconds, only the messages after the compaction are shown.
  - Limit: a session used in two OpenCode processes at the same time may miss a message or an undo
    of the other process, so an approval can be shown without its later withdrawal.
  - Limit: when OpenCode swaps in a summary it prepared in the background, a review at that moment,
    or an undo or a plugin reload just before it, can drop the messages from before it for good. So
    can an earlier failed read or write, if no review and no new message came in between.
- V1 scans bounded recent-history windows of up to 2,000 messages.
- Both keep the configured intent count and character budget.

Intent appears once in the reviewer prompt. Operational reasoning and duplicate tool evidence are
omitted, while attachments and distinct results remain visible. Long literal intent keeps its
beginning and end, with an explicit omission marker.

### Feedback, audit, and UI

- Approvals are silent to the primary agent; denials return the rationale as feedback. See
  [Reply](HOW-IT-WORKS.md#6-reply).
- Audit failures never affect or relax the safety decision.
- UI status messages are versioned, request-scoped, and bounded, and they travel through
  OpenCode's own workspace TUI event channel.
