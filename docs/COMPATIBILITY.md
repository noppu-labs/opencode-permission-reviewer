# Compatibility and troubleshooting

Supported host, SDK, runtime, and OS versions, how the plugin adapts to each OpenCode generation,
and fixes for common problems.

## Supported versions

| Component             | Supported                   | Notes                                                         |
| --------------------- | --------------------------- | ------------------------------------------------------------- |
| OpenCode V1           | `>=1.18.29 <2`              | Dual object entrypoint; verified up to 1.19.6                 |
| OpenCode V2           | `>=2.0.22 <3`               | Compatibility layer; verified up to 2.6.6                     |
| `@opencode-ai/plugin` | `>=1.18.29 <2`              | Optional V1 peer dependency                                   |
| `@opencode/plugin`    | `>=2.0.22 <3`               | Optional V2 peer dependency                                   |
| Bun                   | `>=1.3.14`                  | Declared in `engines.bun` (OpenTUI 0.9 floor); CI runs 1.3.14 |
| TUI overlay           | OpenCode V1 and V2          | Separate host adapters, shared raw TSX presentation           |
| OS                    | Linux, macOS arm64, Windows | CI on Linux; macOS and Windows checked on real hosts locally  |

The real-host matrix in CI runs the minimum and the latest release of each line: V1 1.18.29 and
1.19.6, and V2 2.0.22 and 2.6.6. V2 also runs 2.2.5, the pinned host on OpenTUI 0.8. The pinned
versions and their package integrities are in
[`tests/compatibility/host-contracts.json`](../tests/compatibility/host-contracts.json).

Run `opencode-permission-reviewer doctor` to compare the installed versions against these
ranges.

## TUI overlay

The TUI overlay ships as raw TSX (`dist/tui/tui.tsx`). The host compiles it with its own
Solid/OpenTUI pipeline and rewrites `solid-js` and `@opentui/*` imports onto the host runtime;
[Development](DEVELOPMENT.md#build-output-dist) explains why it must stay unbundled. The server
half does not depend on the overlay.

## V1 reply transport

On OpenCode V1, the server half replies through an isolated transport chosen once at startup. It
tries these in order and uses the first that is available:

1. The public SDK reply with a feedback `message`.
2. The public reply plus a separate feedback channel.
3. Authenticated raw HTTP (`/permission/{requestID}/reply` via `input.client._client.post`).
4. If none of the above is available, the plugin refuses to start.

On OpenCode 1.18.x the message-bearing reply is only reachable through the raw transport, so the
chain resolves at step 3. That raw field is not part of OpenCode's public plugin API and can
change without notice. If startup fails, see
[Troubleshooting](#startup-error-authenticated-sdk-transport).

## V2 permission evaluation

V2 evaluates pending permissions through `permission.evaluate`. `shell` and `subagent` map to the
shared internal `bash` and `task` labels. Input that is already marked allow or deny is neither
elevated nor reviewed. On OpenCode 2.7.0 and later there is one exception: the allowed requests
that [Session changes](CONFIGURATION.md#session-changes-opencode-2) lists, which change or write
to a session, or set up or start an automation, go to the reviewer, and to you when it is not
sure that you asked for it.

An `emergencyBrake` rule set to `"ask"` needs OpenCode V2 2.4.4 or later, where the plugin raises
its own question with `Allow once` and `Reject`. On V1 and earlier V2 it counts as on and gives a
config warning. An editor connected over ACP that approves everything by itself also approves the
plugin's own questions (the brake's, about a session change and, on OpenCode 2.4.4 and later, about
a shell command another plugin asked about), without showing them to you.

Questions from other plugins are handled by `otherPluginAskStrictness`; see
[Questions from other plugins](CONFIGURATION.md#questions-from-other-plugins-opencode-2). OpenCode
runs plugins in `.opencode/plugins/` before those in `plugins`, and the last one to set the effect
wins. This also holds for this plugin's own question about a shell command: when a plugin listed
later allows it, you are not asked and the command runs, after a wait of about two seconds. For
plugin authors:

- Set `effect = "ask"` **and** a `message` that says why. Without the message, this plugin cannot
  tell your question from a rule's `ask`.
- Leave an existing `deny` alone (`if (event.effect === "deny") return;`). A guard listed after this
  plugin can also turn a denial into a question.
- Use `deny` when nobody may approve the action. If a person must always confirm it, the firmest way
  is an OpenCode policy with the action `experimental.tool.auto` and the effect `deny` (OpenCode
  2.4.4 and later, experimental). With that policy OpenCode asks once more after you answered this
  plugin's own question.

## Platform notes

Full enrichment assumes a Unix-like system (macOS or Linux). On Windows, SSH and Git enrichment
degrade toward fail-safe manual review.

## Launchers and wrappers

Custom profile launchers work in normal installs when they select a supported runtime and provide
coherent config, data, state, and cache locations. The isolated compatibility matrix needs the
underlying executable instead; see [Development](./DEVELOPMENT.md#3-compatibility-matrix).

## Troubleshooting

### Every `ask` escalates

With a fixed `model`, the reviewer model is not found, or its provider is not configured. Check the
model ID in the global `permission-reviewer.jsonc`. On V2, the plugin looks the model up in the
host's catalog before each review, so a missing model, or a `variant` a fixed model does not offer,
fails at once; `default` and a missing `medium` use the model's default. On V1, the review fails
when the host rejects the prompt or `timeoutMs` expires.

By default, and with `"model": "session"`, a variant the model does not offer is left out. You are
asked when the session's model is not known or OpenCode does not offer it outside the project (from
your global config, from a provider you connected with a key or a sign-in, or one of OpenCode's
free models, which need no sign-in). When the model rejects structured output, set
`"outputFormat": "text"` and restart OpenCode.
[When the session's model cannot review](REVIEWER-MODELS.md#when-the-sessions-model-cannot-review)
lists all cases.

### The plugin does nothing

The host permission policy has no `ask` rule. Set a V1 `"bash": "ask"` rule or a V2 shell
permission with `effect: "ask"`.

### The TUI overlay never appears

The TUI config is wrong, a stale process is running, or the host has no Solid/OpenTUI pipeline.
Check the V1 `tui.json` or the V2 global `cli.json`, and fully restart OpenCode after rebuilds.

### Startup error: "authenticated SDK transport…"

OpenCode V1 is outside `>=1.18.29 <2`, or an SDK change hides the raw transport. Upgrade OpenCode
and `@opencode-ai/plugin` into the supported range, and report the version in an issue.

### Reviewer host connection unavailable

An independent V2 server has no registered endpoint. Configure the trusted server URL and
authentication, then restart.

### Reviews always time out

`timeoutMs` is too low for the model. On OpenCode 2, the reason contains
`Reviewer timed out after 120000 ms (timeoutMs; the maximum is 600000)`. Raise `timeoutMs` (up to
600000); for an `escalationReviewer`, raise `escalationReviewer.timeoutMs`.

If you set `reviewBudgetMs` and the reason contains `all that reviewBudgetMs left`, raise or remove
`reviewBudgetMs`; raising `timeoutMs` alone does not help.

### `GIT_STATE_ANALYSIS` shows `spawn git ENOENT`

`git` is not on `PATH`. Install `git`; Git enrichment degrades safely until then.

### Turning the plugin off

Remove the plugin from the host config and, if installed, from the V1 `tui.json` or V2 global
`cli.json`.

### Logs

Enable `"debug": true` for verbose stderr logs while investigating. TUI load errors
(`[tui.plugin] …`) are printed on the TUI process console, not in
`~/.local/share/opencode/log/opencode.log`.
