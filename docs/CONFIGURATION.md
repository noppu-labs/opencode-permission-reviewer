# Configuration

This page covers how to register the plugin on OpenCode V1 and V2, every reviewer option, how
config layers combine across the trust boundary, and the audit log. For choosing and configuring
the reviewer model itself, see [Reviewer models](REVIEWER-MODELS.md).

## Shared reviewer settings

Put reviewer settings in the trusted global file `~/.config/opencode/permission-reviewer.jsonc`.
On V1, both the server plugin and the TUI overlay read this file, so you set shared options once
instead of repeating them in two plugin entries. On V2, the server reads the file and the TUI
receives effective settings and review status from the server.

Add a `$schema` line and your editor can complete and check the settings:

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "$schema": "https://unpkg.com/@noppu-labs/opencode-permission-reviewer@3/dist/config.schema.json",
  "model": "session",
}
```

The plugin ignores the line. VS Code may ask before it downloads the schema. The link serves the
newest 3.x schema. If your install is older, your editor can offer a setting that the plugin then
reports as unknown. The same file ships in the package as `dist/config.schema.json`.

## OpenCode V1

Register the plugin in your `opencode.json`, either the project file or
`~/.config/opencode/opencode.json`. Use an absolute path to a checkout, or the npm package name
after `bun add` or `npm install`:

```jsonc
// opencode.json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["/absolute/path/to/opencode-permission-reviewer"],
  // or: "plugin": ["@noppu-labs/opencode-permission-reviewer"],
  "permission": {
    "bash": "ask", // at least one ask rule, or the plugin is a no-op
  },
}
```

For the optional TUI overlay, register the plugin in `~/.config/opencode/tui.json`:

```jsonc
// tui.json
{
  "$schema": "https://opencode.ai/tui.json",
  "plugin": ["/absolute/path/to/opencode-permission-reviewer"],
}
```

Restart OpenCode fully after you install or rebuild the plugin. The host imports the plugin once
at startup, and a live session keeps the previous code in memory, so it will not show a rebuilt
overlay. The [README](../README.md#configure) has a quick smoke test.

## OpenCode V2

V2 uses `plugins` with object entries. The same package supplies `setup()` for the server and a
separate TUI adapter. Pass `--host v2` to the installer to select this format:

```bash
bunx @noppu-labs/opencode-permission-reviewer init --host v2 --npm --tui --yes
```

```jsonc
// opencode.json
{
  "plugins": [{ "package": "@noppu-labs/opencode-permission-reviewer", "options": {} }],
  "permissions": [{ "action": "shell", "resource": "*", "effect": "ask" }],
}
```

The optional interface belongs in the global `cli.json`, not a project `tui.json`. The installer
writes it to the correct destination.

Reviewer settings belong in the trusted global `permission-reviewer.jsonc`. V2 inline options are
of unknown provenance and can only tighten security restrictions.

### Reviewer sessions and host connection

For normal models, V2 manages isolated reviewer sessions through the plugin
context. It reuses one reviewer location per backend and removes every MCP
server there, including servers that other plugins add from code. Before each
review it checks that the location has no MCP servers. System One uses its direct
typed API instead (see
[System One reviewers](REVIEWER-MODELS.md#system-one-reviewers)).

The V2 reviewer runs inside the OpenCode server through the plugin context, so
it works with the background service, `opencode --standalone` and
`opencode serve` without setup. To point it at a specific server instead, set
`OPENCODE_PERMISSION_REVIEWER_HOST_URL` and that server's `OPENCODE_PASSWORD`
in the trusted process environment. An identity check rejects a server that is
not running this plugin. Provider credentials stay inside OpenCode. See
[Migration and rollback](MIGRATION.md) for the full connection requirements.

OpenCode's `OPENCODE_CONFIG_PROJECT_DISABLE` switch (older name `OPENCODE_DISABLE_PROJECT_CONFIG`)
must be off in the OpenCode server's environment. The plugin that isolates the reviewer loads from an
`opencode.json` in the reviewer's own directory, which OpenCode treats as project config. With the
switch on, every review by an OpenCode model fails after 15 seconds, or sooner if the review budget
runs out, and follows `riskPolicy.onReviewerFailure`. System One reviews still run, with two
exceptions. A hand-off to `escalationReviewer` fails. So does a review whose `systemOneProvider`
leaves out `baseURL` or `apiKeyEnv`, because the missing value is read from your OpenCode provider
config at that same location.

### Structured output, retention, and budget

Structured output uses a dedicated schema-validated result tool. All operational tools stay
disabled.

`retainReviewSessions: false` removes the auxiliary session after the review, and `true` keeps it
for inspection on either host generation. Leave it `false` in normal use.

`reviewBudgetMs` bounds the whole review, and retries consume it. Its default is
`timeoutMs + max(timeoutMs, escalationReviewer.timeoutMs) + 60000`: never less than
`2 * timeoutMs + 60000`, and longer when the escalation reviewer's timeout is. An
`escalationReviewer` without its own `timeoutMs` counts its default, `120000`. A hand-off to the
reasoning reviewer needs 15 seconds of budget left, and the budget also counts the time before
System One's call, so a `reviewBudgetMs` at or below `timeoutMs + 15000` leaves no room for one after a
System One timeout. An explicit `reviewBudgetMs` under that line raises a
[config warning](#config-warnings).

`timeoutMs` limits each try of a normal model; an `escalationReviewer` has its own `timeoutMs`. For a
System One model it limits the whole call, retries included. A model error or a try that times out
follows `riskPolicy.onReviewerFailure` on both hosts. On V2, a try of a normal model also ends at the
latest one second before `reviewBudgetMs` runs out.

## Cost

Every request that goes to the reviewer makes one reviewer call, which can take up to `timeoutMs`.
Normal models use an extra child session, and System One uses a direct typed request. After some
failures that request is sent up to three more times ([details](ARCHITECTURE.md#network-endpoints)),
and the provider may bill each one. A [session change](#session-changes-opencode-2) that goes to you
without a review makes no call. On OpenCode 2.7.0 and later, a session change that is reviewed
costs a call too, also when your OpenCode rules allow it. Your model spend scales with how much
your policy `ask`s. To reduce it, lower the reasoning `variant` where the model supports it.

## All configuration options

Every option is optional. Numbers are clamped to the bounds below. A value of the wrong type falls
back to the default with a [warning](#config-warnings), with six exceptions:

- An invalid `reviewBudgetMs` becomes `180000`, not the default in the table.
- An invalid `reasoningReviewerAllowStrictness` becomes `strict`, not the default in the table.
- An invalid `sessionSteeringStrictness` becomes `strict` too.
- An invalid `otherPluginAskStrictness` becomes `strict` too.
- A wrong entry in a `riskPolicy.allow` list, in `actorProfiles` or in `emergencyBrake.trustedHosts`
  is dropped and the other entries stay.
- An invalid `model`, `escalationReviewer`, `systemOneProvider`, `enforcementMode`, `escalationMode`
  or `policyRules` entry in the global file [degrades the run](#degraded-config) instead.

| Option                                           | Default                                                            | Bounds / type                        | Description                                                                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                                          | `session`                                                          | `provider/model` or `session`        | Reviewer model (any provider/model), or `session` ([details](REVIEWER-MODELS.md#follow-the-sessions-model)); invalid: no review ([details](#degraded-config))                |
| `variant`                                        | `default` with `session`, `medium` with a fixed `model`            | non-empty string                     | Reasoning variant passed to OpenCode; `default` sends none; with `session`, left out if the model does not have it ([details](REVIEWER-MODELS.md#follow-the-sessions-model)) |
| `outputFormat`                                   | `json_schema`                                                      | `json_schema` / `text`               | How the reviewer returns its decision (`text` for models without structured output)                                                                                          |
| `escalationReviewer`                             | unset                                                              | trusted object                       | Optional reasoning reviewer for difficult System One decisions and System One failures, and for `systemOneEscalation` and `systemOneDenialReview`                            |
| `timeoutMs`                                      | `120000`                                                           | `5000` to `600000`                   | Limit for one try of the reviewer                                                                                                                                            |
| `reviewBudgetMs`                                 | `timeoutMs + max(timeoutMs, escalationReviewer.timeoutMs) + 60000` | `5000` to `900000`                   | Total budget for one review, including retries; a hand-off needs 15 s of it left                                                                                             |
| `confidenceThreshold`                            | `0.7`                                                              | `0.5` to `1`                         | Minimum confidence to auto-act; below it escalates                                                                                                                           |
| `systemOneConfidenceThreshold`                   | `0.4`                                                              | `0.3` to `1`                         | Calibrated System One outcome-confidence floor; below it escalates                                                                                                           |
| `systemOneReasoningThreshold`                    | `0.38`                                                             | `0` to `1`                           | `allow` plus `deny` probability that sends a System One ask to reasoning; some below it go too; see [thresholds](REVIEWER-MODELS.md#system-one-thresholds)                   |
| `systemOneSupportingConfidenceThreshold`         | `0.3`                                                              | `0` to `1`                           | Weakest supporting-classification confidence below which System One cannot auto-allow                                                                                        |
| `systemOneScopeAlignmentThreshold`               | `0.5`                                                              | `0` to `1`                           | Intent-scope signal (`withinIntentScope` in the audit's System One scores) below which System One cannot auto-allow                                                          |
| `systemOneIncompleteEvidenceConfidenceThreshold` | `0.7`                                                              | `0` to `1`                           | Outcome confidence System One needs to auto-allow when it rates the evidence incomplete                                                                                      |
| `systemOneProvider`                              | unset                                                              | trusted object                       | A System One provider you run yourself; see [Generic System One provider](#generic-system-one-provider)                                                                      |
| `systemOneEscalation`                            | `standard`                                                         | `standard` / `reasoning-first`       | `reasoning-first` sends every escalation that starts at System One to `escalationReviewer` first                                                                             |
| `reasoningReviewerAllowStrictness`               | `balanced`                                                         | `strict` / `balanced` / `permissive` | When the reasoning reviewer's allow counts although it rated its evidence `partial`; see [Reviewer models](REVIEWER-MODELS.md#reasoningreviewerallowstrictness)              |
| `systemOneDenialReview`                          | `false`                                                            | boolean                              | Send [uncertain System One denials](REVIEWER-MODELS.md#systemonedenialreview-true) to `escalationReviewer` for a second opinion                                              |
| `maxContextChars`                                | `32000`                                                            | `4000` to `200000`                   | Total transcript evidence budget                                                                                                                                             |
| `maxPartChars`                                   | `8000`                                                             | `500` to `50000`                     | Per-message-part budget                                                                                                                                                      |
| `maxCommandChars`                                | twice `maxPartChars`, at most `50000`                              | `500` to `50000`                     | Longest pending command shown in full, never below `maxPartChars`; a longer one is cut, and an allow for it never counts                                                     |
| `maxEnrichmentChars`                             | `24000`                                                            | `1000` to `100000`                   | SSH / script / Git enrichment budget                                                                                                                                         |
| `maxIntentChars`                                 | `8000`                                                             | `1000` to `50000`                    | User-intent history budget                                                                                                                                                   |
| `transcriptMessages`                             | `12`                                                               | `1` to `100`                         | Recent messages shown to the reviewer                                                                                                                                        |
| `intentMessages`                                 | `8`                                                                | `1` to `50`                          | Genuine user intents kept                                                                                                                                                    |
| `historyMessages`                                | `200`                                                              | `20` to `500`                        | Operational messages fetched; literal user intent is recovered separately                                                                                                    |
| `retainReviewSessions`                           | `false`                                                            | boolean                              | Keep reviewer child sessions (debug only)                                                                                                                                    |
| `audit`                                          | `true`                                                             | boolean                              | Append one JSONL audit record per review                                                                                                                                     |
| `auditPath`                                      | `~/.local/share/opencode/permission-reviewer-audit.jsonl`          | absolute or `~/` path                | Audit file location; a relative path, or one that names no file, is ignored with a [warning](#config-warnings)                                                               |
| `policy`                                         | built-in default                                                   | string                               | Full local override of the tenant policy text                                                                                                                                |
| `debug`                                          | `false`                                                            | boolean                              | Verbose logs to stderr                                                                                                                                                       |
| `enforcementMode`                                | `observe`                                                          | `observe` / `enforce`                | `enforce` applies declarative policy routes; `observe` audits them only                                                                                                      |
| `escalationMode`                                 | `manual`                                                           | `manual` / `deny`                    | How final escalations are disposed (`manual` = human; `deny` = fail-closed reject)                                                                                           |
| `sessionSteeringStrictness`                      | `balanced`                                                         | `strict` / `balanced` / `permissive` | Who decides when an agent changes or writes to a session or an automation; see [Session changes](#session-changes-opencode-2)                                                |
| `otherPluginAskStrictness`                       | `balanced`                                                         | `strict` / `balanced` / `permissive` | Who decides on a question on which another plugin left a message; see [Questions from other plugins](#questions-from-other-plugins-opencode-2)                               |
| `protectedConfigEscalation`                      | `true`                                                             | boolean                              | Send requests that could change the global config to you; `false` uses the normal reviewer                                                                                   |
| `maxSessionDepth`                                | `8`                                                                | `1` to `32`                          | Parent-session lineage walk depth                                                                                                                                            |
| `maxParentSessions`                              | `8`                                                                | `0` to `32`                          | Max parent sessions resolved for actor context                                                                                                                               |
| `actorProfiles`                                  | `{}`                                                               | name → profile map                   | Trusted agent name → profile (`read-only`, `validation`, `workspace`, …)                                                                                                     |
| `riskPolicy`                                     | built-in conservative matrix                                       | object                               | Override `allow` cells per risk level and failure modes (`onInvalidDecision`, …)                                                                                             |
| `repositoryTrust`                                | `unknown`                                                          | `trusted` / `untrusted` / `unknown`  | Repository trust level used by the policy engine                                                                                                                             |
| `policyRules`                                    | `[]`                                                               | array                                | Declarative rules (most-restrictive wins); project rules combine with trusted ones                                                                                           |
| `askDecisions`                                   | `true`                                                             | boolean                              | Show the reviewer what the user answered in agent ask dialogs (scoped authorization evidence)                                                                                |
| `emergencyBrake`                                 | everything on, no trusted hosts                                    | trusted object                       | Brake switches and trusted hosts; see [Emergency brake](#emergency-brake)                                                                                                    |

### Long commands and small context windows

The reviewer sees a pending command of up to `maxCommandChars` characters in full, 16,000 with the
default settings. Such a command can be allowed without a question. A longer one is cut in the
middle, and an allow for it never counts. A value below `maxPartChars` counts as `maxPartChars`,
which is the way to keep the old, stricter limit of 8,000 with the default settings.

The whole request, with the command, its parts and its description, also has to fit: 20,000 characters
with the default settings, or `maxCommandChars` plus 4,000, or twice `maxPartChars`, whichever is
larger. It is written as JSON, where a quote, a backslash or a line break takes two characters, so a
command just under the limit with very many of them is cut too. On the other hand, a short command
whose description or parts are too long for the usual space can now be shown in full as well.

When a request is too long for the usual space, the parts of a shell command that only repeat its
text become one line with their number. If the section still grows, it takes the room from the
transcript, oldest messages first, and at least 4,000 characters of it stay. An answer you gave in an
old message can go with them; your recent answers in agent dialogs have their own section. No other
section is cut for a long command. When there is so much other evidence that this is not enough, the
command is cut after all, and an allow does not count.

A long command makes the largest possible prompt longer only next to a lot of other evidence that has
already pushed the transcript down to 4,000 characters. With the default settings that is up to
about 13,500 characters of evidence, for a command with very many quotes or line breaks in its
middle, and a normal model gets them a second time with the pending action. With a small
`maxContextChars` the evidence can grow by more than the transcript gives up: at 4,000 the transcript
gives nothing, and the largest evidence grows from 52,000 to about 65,500 characters. Raising
`maxCommandChars` can add more.

The full form is used only where secret redaction leaves the command's shape unchanged. The middle of
a long command, which used to be left out, now goes to the model provider like the rest, under the
same redaction as a short command.

Some models have a context window of only 16,000 or 32,000 tokens. When a prompt is larger than
that, the provider refuses it and the review counts as failed. If that happens to a System One model
and you have set an `escalationReviewer`, the reasoning reviewer decides alone, so a very long
request can go without a System One opinion.

For a normal reviewer model, the plugin looks up the context window that OpenCode reports. A lookup
that fails changes nothing. If a prompt does not fit, the oldest messages of the transcript are left
out, and the model is told so. An old message with a reason to deny can then be missing, so the
decision can be different, also an approval. A command or a script is never cut for this: if the
request still does not fit, you are asked and the model is not called.
`riskPolicy.onReviewerFailure: "deny"` or `escalationMode: "deny"` turns these questions into
denials. All of this also holds for the `escalationReviewer` behind a System One model.

By default the context window is that of the session's model, and everything in
this section holds for it.

The prompt may fill three quarters of the window, counted at 3.2 characters per token. That holds
for the usual review text. JSON and minified code need more tokens, and so do older tokenizers such
as that of Mistral 7B (2.4 characters per token). The answer then has less room, or the provider
refuses the prompt and you are asked. Choose a larger window for those.

- **Smallest window:** with the default policy, a short command in a longer session needs about 8,000
  tokens on OpenCode 2 and 11,000 on OpenCode 1, which adds a long text of its own to each request.
  A longer command or more evidence needs more. Below that you are asked.
  On OpenCode 1, very long OpenCode instructions of your own take room as well, and so does the list
  of your skills if a permission of your own allows them for the agent. If the model then cannot
  answer, you are asked.
- **Long commands and scripts:** with 16,000 tokens, above all on OpenCode 1, they often do not fit
  and you are asked. For those, use a window of 32,000 tokens or more.
- **Unknown window:** if OpenCode does not report the window, nothing is left out for it. OpenCode 2
  counts a model that you set up without `limit.context` as 200,000 tokens, so nothing is left out
  there either. Set `limit.context` for a local model to what its server really runs with, not what
  the model supports. OpenCode 1 reports no window for such a model.
- **Ollama:** OpenCode 2 reads the model's maximum window, not what is loaded, so set `num_ctx` to
  40,000 or more. OpenCode 1 knows only the `limit.context` you set for the model in your OpenCode
  config; set it to your `num_ctx`.
- **Whole prompt:** for every chat reviewer, also a fixed model, an approval does not count when the
  server reports too few input tokens for the prompt. Some servers cut a prompt that is too long
  without an error, Ollama for example. The plugin compares the characters it sent with the reported
  input tokens; a run of spaces, line breaks or characters such as `-` and `=`, as in a padded
  table, counts as three at most. It takes more than 6 characters per token as a sign that a large
  part was not read. An approval then becomes a question
  (`The model read only part of this review, so its approval does not count. Give it a larger context window (Ollama: num_ctx).`),
  or a denial with `riskPolicy.onReviewerFailure: "deny"` or `escalationMode: "deny"`. A denial
  stays a denial. A server that reports no tokens is not checked. Models whose provider package is
  known to use Anthropic's message format are not checked either when the server reports no cached
  tokens, because their count covers only the uncached part; if such a count is too small for the
  prompt, the audit record's `warnings` say that it was not compared. If the package is not
  recognized, or a gateway leaves the cached tokens out of its count, you can be asked although the
  prompt was read; a server that leaves the questions to a System One model out of its count has
  the same effect. The check covers System One models too. There an answer that says it was
  shortened (`"truncated": true`) counts as partly read as well, and the exception for Anthropic's
  message format does not apply. An approval of a partly read request then counts as a failed
  System One review: the `escalationReviewer` decides if there is one, else you are asked or the
  request is denied, as above. This includes an approval that System One was unsure about, unless
  it rated the request critical; that one keeps its usual route. The text is
  `System One reviewer failed (Error): The model read only part of this review, so its approval does not count. Its context window may be too small, or its server reports too few input tokens.`
- **What the check can miss:** For ordinary text, how much can be missing unnoticed depends on the
  text: about a sixth to two fifths for commands and code, about half for minified JSON, up to two
  thirds for Chinese. It is more on OpenCode 1, whose own text counts as tokens too. A text made to
  hide a cut can hide far more, so only `limit.context` protects: set it to the size the server
  loads, and the prompt is made to fit before it is sent. For a System One model it depends on how
  its server counts tokens, so lower the limits below for one with a small window.
- **Answer length on OpenCode 1:** it asks for up to `limit.output` answer tokens, whatever the
  prompt needs. For a model with a small window, set it low in your OpenCode config, for example to
  4,000.

The plugin does not look up the window of a System One model. If that model has a small
window, lower `maxContextChars`, `maxEnrichmentChars`, `maxPartChars` and `maxIntentChars`, and
`maxCommandChars` if you set it.
Count about 3.6 characters per token for the usual review text, 3.2 to be careful, and fewer for
JSON, minified code and older tokenizers.

- **Default settings:** the evidence can reach 80,000 characters (32,000 + 2 x 8,000 + 24,000 +
  8,000), about 25,000 tokens at 3.2 characters each. The fixed text for a System One model adds
  about 19,000 characters, or 6,000 tokens. A long command next to a lot of other evidence can add
  about 13,500 characters here too, so a System One prompt can reach about 112,500 characters, or
  35,200 tokens. Recorded answers can add up to 3,000 characters more, and a file redirected into
  ssh up to 2,000. A normal model gets about 11,000 characters of fixed text and the pending action
  a second time.
- **Example for 16,000 tokens with a System One model:** `maxContextChars` 5000, `maxPartChars`
  3000, `maxEnrichmentChars` 5000 and `maxIntentChars` 3000 allow 19,000 characters of evidence.
  With the fixed text that is about 38,000 characters, or 11,800 tokens. A long command next to a
  lot of other evidence can add up to about 7,400 characters, your recorded answers up to 3,000 and a
  file redirected into ssh up to 2,000, for 15,700 tokens in all. An allow for a command over 6,000
  characters then never counts.
- **Lowering only `maxContextChars`:** the transcript then has little room to give, so a long command
  adds to these sums. Lower `maxPartChars` as well, which also limits the pending command.

A normal model also needs room for its answer. A verified SSH script adds its own length, which the
example does not include.

### Generic System One provider

`systemOneProvider` marks one provider you run yourself, such as an LLM gateway, as a System One
provider. Requests to it are enabled. The base URL and the key come from the fields below, and when
you leave one out, from your global OpenCode provider config for `providerID`. `doctor` shows the
setting.

If neither source supplies a base URL or a key, the call fails with a message that names the
missing setting. With an `escalationReviewer` the failure goes to the reasoning reviewer, in
either `systemOneEscalation` mode; without one, or with less than 15 seconds of review budget
left, it follows `riskPolicy.onReviewerFailure`. A lasting mistake shows after every hand-over: the
status says `System One failed (no setting)` for a missing base URL, `(no key)` for a missing key
and `(auth)` for a key the provider refuses. Other mistakes in these settings, such as an invalid
base URL, show as `(error)`. `(too long)` is no mistake in these settings: with any System One model
it means that the model read only part of that one request. A request that the provider itself
refuses for its length shows `(bad-request)`.

| Field               | Type     | Required | Validation                                                                                                                                                                        |
| ------------------- | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `providerID`        | string   | yes      | Letters, digits, `.`, `_` and `-` only (no `/`), not starting with `.`                                                                                                            |
| `modelIDs`          | string[] | no       | Non-empty array of non-empty strings without surrounding spaces; duplicates are dropped                                                                                           |
| `baseURL`           | string   | no       | `https`, or `http` to `localhost`, `127.0.0.1` or `[::1]`, or `http` with `allowInsecureHTTP`; no credentials, query or fragment; a trailing `/v1` or `/v1/systemone` is stripped |
| `apiKeyEnv`         | string   | no       | An environment variable name (`[A-Za-z_][A-Za-z0-9_]*`, at most 128 characters); the name only, never a key. A value shaped like a built-in provider's key is refused             |
| `allowInsecureHTTP` | boolean  | no       | Default `false`                                                                                                                                                                   |

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "model": "my-gateway/system-one",
  "systemOneProvider": {
    "providerID": "my-gateway",
    "modelIDs": ["system-one"],
    "baseURL": "https://llm-gateway.example.com",
    "apiKeyEnv": "MY_GATEWAY_API_KEY",
  },
}
```

- Trusting the endpoint is your responsibility; set it in the global file only. A project config
  and untrusted inline options cannot add or change `systemOneProvider`.
- Without `modelIDs`, every model on the provider is treated as a System One decision model. A
  config warning says so. By default you are then asked whenever the session runs on that provider;
  set `modelIDs` to avoid it.
- The base URL comes from `baseURL`; when that is unset, from the provider's `options.baseURL` in
  your global OpenCode provider config. The key comes from the environment variable `apiKeyEnv`
  names, read in the OpenCode server's environment; when `apiKeyEnv` is unset, from the provider's
  key in the same host config. When `apiKeyEnv` is set it is the only source: an empty or missing
  variable fails with "Missing credentials" and nothing else is tried. That message shows the
  variable whole only when it is plainly a name, such as `OPENAI_API_KEY`, in case a key was pasted
  there. A built-in provider's key variable is never sent to a generic endpoint unless `apiKeyEnv`
  names it.
- The host lookup runs at the reviewer's own isolated location, which sees your global OpenCode
  config and nothing from the repository. A repository's own `opencode.json` is never used, even
  when it defines the same provider. If that location cannot be set up, the review fails as a
  reviewer failure and no request is made. Any other error from the host lookup (including a host
  too old to answer it) also fails the review the same way.
- A host config value of the form `{env:NAME}` reads the variable `NAME`, including a built-in
  provider's key variable, with no warning, because that config is your own. `{file:...}` is not
  supported and counts as absent. A host `http:` URL is checked like `baseURL`, so it needs
  `allowInsecureHTTP` unless it points at loopback.
- Keys stored through `/connect` are kept in the host's credential store. On V2 the plugin cannot
  read them, so set `apiKeyEnv`; on V1 they may not be visible either. When no key can be read, the
  failure says so and names `apiKeyEnv`.
- The host lookup and the request, retries included, share the reviewer `timeoutMs` (on V1 each host
  call is also capped at 10 seconds); a call that runs out of time fails with "timed out after N
  ms".
- Requests carry the user agent `noppu-permission-reviewer/<version>`, as they do for built-in
  System One providers.
- Requests never follow redirects. A redirect answer is an error ("System One endpoint answered with
  a redirect; redirects are not followed"), and the redirect target is never requested.
- Plain `http:` to a host other than `localhost`, `127.0.0.1` or `[::1]` is refused unless
  `allowInsecureHTTP` is set.
- The key never appears in error text. A value shorter than 8 characters is taken as a placeholder
  for a server without authentication and is not redacted.
- The response model must be the configured model or that id with a date suffix
  (`<id>-YYYYMMDD`); any other model is rejected.
- With `modelIDs`, only those models are System One models. Other models on the same provider stay
  usable as an `escalationReviewer`. The built-in providers keep priority over `systemOneProvider`.
  That includes `opencode-go`: a `systemOneProvider` for it does not apply to OpenCode Go's
  decision models. Its `baseURL` and `apiKeyEnv` are ignored for those models, and requests go to
  `opencode.ai` with `OPENCODE_API_KEY`. A proxy needs a provider ID that is not built in.
- An invalid value in a trusted layer is ignored and degrades the run: automatic approval stays off
  until it is fixed and, if OpenCode started with it, OpenCode is restarted (see [Degraded config](#degraded-config)).
- `doctor` prints one `system one:` line with the provider ID, the model IDs (or `all`), the base
  URL's origin only, and the name of the key variable, then a `system one: key from ...` line that
  says `apiKeyEnv` or `host provider settings (read at review time)`. When the key variable
  is not plainly a name, `doctor` shows its first four characters, or `name not shown` when it has
  fewer than 16, as in the "Missing credentials" message. `doctor` never prints the variable's
  value or the URL's path. The settings that `--endpoint` adds to the JSON output follow the same
  rules. Without `--endpoint` it does not query the host.

## Emergency brake

By default, the [emergency brake](HOW-IT-WORKS.md#2-emergency-brake) rejects a few command shapes
before any policy or model sees them. The trusted `emergencyBrake` key decides how much of it you
want. Put it in the global file `~/.config/opencode/permission-reviewer.jsonc`:

```jsonc
{
  "emergencyBrake": {
    "enabled": true, // master switch
    "rules": {
      "systemDestruction": true, // rm -rf /, find / -delete, fork bomb
      "deviceDestruction": true, // mkfs, dd of=/dev/disk…, writes to block devices
      "credentialExport": true, // curl/wget/nc/… with credential material in the arguments
    },
    "trustedHosts": ["omniroute.linksy.au", "*.example.com"],
  },
}
```

| Field                     | Default | Description                                                                                         |
| ------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `enabled`                 | `true`  | Master switch. `false` turns all three rule groups off                                              |
| `rules.systemDestruction` | `true`  | Root destruction: `rm -rf /`, `find / -delete`, the fork bomb                                       |
| `rules.deviceDestruction` | `true`  | Disk formatting and overwrite: `mkfs`, `dd of=/dev/…`, writes to block devices                      |
| `rules.credentialExport`  | `true`  | A network utility with credential material in its arguments                                         |
| `trustedHosts`            | `[]`    | Hosts the credential-export rule lets a `curl` or `wget` reach; see [Trusted hosts](#trusted-hosts) |

Each rule takes `true`, `"ask"` or `false`. `true` refuses the command and nobody can approve it;
`"ask"` raises the plugin's own question with `Allow once` and `Reject` and no `Always`, and the
command runs only after your yes to that question; `false` turns the rule off and sends the command
to the reviewer. An editor connected over ACP may answer by itself; see
[Compatibility](COMPATIBILITY.md#v2-permission-evaluation). The defaults keep every rule `true`. A
value that is not `true`, `false` or `"ask"` counts as `true` and gives a
[config warning](#config-warnings) at the next start; after a live edit there is no warning, as for
other settings.

`"ask"` needs OpenCode V2 2.4.4 or later. On V1 and earlier V2 it counts as `true` and gives a config
warning; the file keeps `"ask"`, and on V2 the menu shows `on`. Some commands stay refused under
`"ask"`, such as `rm -rf /`, a fork bomb, or an upload of `~/.ssh/id_rsa` to a host you did not list.
An enforced policy `deny` or a preflight denial refuses before any question. If they cannot be
checked, the command is refused when `enforcementMode` is `"enforce"` and any policy rule has the
effect `deny`, or when it pipes a file into `ssh` with `cat` and no earlier command could have
created that file. Otherwise you are asked. In observe mode a policy `deny` does not stop the
question. An unanswered question is refused after 30 minutes.
[Safety](SAFETY.md#emergency-brake-settings) lists what is asked and what stays refused.

Every field is optional. A missing or wrong-typed field takes its default and an unknown name has no
effect, so a malformed `emergencyBrake` never loosens the brake. A wrong type and an unknown name
each give a [config warning](#config-warnings). A global config file that cannot be parsed gives the
defaults too (everything on).

- **Trusted only.** `emergencyBrake` is a trusted-only key. The project layer and untrusted inline
  options cannot set it, in either direction (see
  [Config layers and the trust boundary](#config-layers-and-the-trust-boundary)).
- **The analysis-size limit stays on.** The brake's resource limit (input size, token count,
  command-string expansion) is not a rule group, and no switch turns it off, not even
  `enabled: false`. With the brake off, a command too large to analyze is still rejected with the
  limit reason. "Off" means the three rule groups are off.
- **Live reload (V2).** The V2 server checks the global file on every permission request and
  re-reads `emergencyBrake` when the file changes, so an edit applies to the next request with no
  restart. The settings listed under [Live reload](#live-reload-v2) apply at the next review; the
  rest of the config loads once at startup. V1 reads `emergencyBrake` at startup like every other
  setting.
- **Where to see it.** `config print-effective` and `doctor` show the resolved value; `doctor` also
  lists the rules on `ask`. On V2 the `status` RPC reports the live value and whether the host can
  ask (`brakeAsk`).
- **Editing.** Edit the file by hand, or use [`/permission-reviewer`](TUI.md#permissions-menu-v2) on V2.
  The menu writes only the global file, keeps its comments and other keys, and says on saving
  whether a setting applies at the next review or when OpenCode restarts.
  With `protectedConfigEscalation: true` (the default), an agent request that could change the global
  config goes to you; see [Safety](SAFETY.md#protected-global-config).

### Trusted hosts

A trusted host only matters to the credential-export rule. It stops the brake from firing on a
`curl` or `wget` that sends a key to a host you listed, for example an authenticated call to your
own API. The command still goes through policy and the reviewer like any other.
[Safety](SAFETY.md#trusted-hosts) lists every condition a command must meet.

Host patterns:

- A lowercase DNS name with at least two labels matches that host exactly: `api.example.com`.
- `*.example.com` matches any subdomain of `example.com` but not `example.com` itself.
- No ports, schemes, paths, IP addresses, or bare `*`.
- Entries are trimmed and lowercased, and a trailing dot is dropped. Duplicates collapse. An entry
  that is not a valid pattern is dropped with a [config warning](#config-warnings).

## Config layers and the trust boundary

Config is layered. Each layer overrides the one before it:

1. Built-in defaults.
2. Trusted global config, `~/.config/opencode/permission-reviewer.jsonc`.
3. Untrusted project config, `.opencode/permission-reviewer.jsonc`.
4. Unknown-origin inline plugin options.

The project layer crosses a trust boundary. It cannot set some fields at all, and it can only
tighten the security-sensitive fields it may set. Its hardening survives even when a trusted layer
set the same field.

The project layer cannot:

- Choose the reviewer `model`, `escalationReviewer`, `variant`, or `outputFormat`, add or change
  `systemOneProvider`, or replace the `policy` text. These decide where code and context travel
  and how the reviewer enforces and reports. By default the project's OpenCode config can choose
  the model, because it can set the session's model; see [Safety](SAFETY.md#decisions).
- Redirect `auditPath`.
- Flip `retainReviewSessions`, `askDecisions`, `debug`, or `protectedConfigEscalation`.
- Grant `actorProfiles`.
- Set `repositoryTrust: "trusted"`.
- Set `enforcementMode` in either direction.
- Set `emergencyBrake` in either direction. A repository must never loosen the brake.
- Turn on `systemOneEscalation: "reasoning-first"` or `systemOneDenialReview: true`. It may set
  `"standard"` or `false`, which adds no hand-off to `escalationReviewer`.
- Relax a trusted `escalationMode: "deny"`, a failure-mode deny knob, `confidenceThreshold`,
  `systemOneConfidenceThreshold`, `systemOneReasoningThreshold`, `systemOneSupportingConfidenceThreshold`,
  `systemOneScopeAlignmentThreshold`, `systemOneIncompleteEvidenceConfidenceThreshold`, or `riskPolicy`.
- Choose a looser `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or
  `otherPluginAskStrictness` than your own config has. It may choose a stricter one.

The project layer cannot set the reviewer resource options at all: `timeoutMs`, `reviewBudgetMs`,
`maxContextChars`, `maxPartChars`, `maxCommandChars`, `maxEnrichmentChars`, `maxIntentChars`,
`transcriptMessages`, `intentMessages`, `historyMessages`, `maxSessionDepth`, and
`maxParentSessions`. They decide how long a review runs and how much conversation reaches the
provider. Raising them sends more to the provider and lowering them hides evidence, so only global
configuration may change them.

Project and inline values of the wrong type, including `null`, do not reset a trusted value to its
default. They are ignored, except in these cases, all stricter:

- When a project file or the plugin options set `riskPolicy.allow`, each cell that is missing or not a
  list becomes empty.
- When the global file sets `riskPolicy` but leaves out `allow` or some of its cells, a `riskPolicy`
  object in one of them, whatever it holds, empties the cells left out.
- An `audit` value that is not a boolean turns the audit on.

## Session changes (OpenCode 2)

On OpenCode 2.7.0 and later, an agent can change or write to a session through OpenCode's own API
(`opencode://`). These requests count as session changes:

- changing a session's model, agent, metadata or archive state, or deleting it;
- sending it a message or a command, answering an open question in it, or changing or removing a
  waiting message;
- creating a session under a session other than the agent's own, because that session then gets the
  new one's answers;
- creating, changing, starting or resuming an automation, which can write to sessions, or run code or
  a shell command, when nobody is watching.

`sessionSteeringStrictness` says who decides on such a request, also when your OpenCode rules or an
earlier `always` allow it:

| Value                | Who decides                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `strict`             | You, without a review                                                                             |
| `balanced` (default) | The reviewer, but its approval counts only when it rates your authorization `high`; otherwise you |
| `permissive`         | The reviewer, as for any other request                                                            |

If you set nothing, the reviewer decides, and a request that you clearly asked for can run without
a question to you. When the reviewer is not sure that you asked for it, you get a question.
`opencode run` refuses that question, with and without `--auto`, and the agent goes on. With
`strict` you decide on each request yourself. With `escalationMode: "deny"`, every request that
would go to you is denied instead.

- A request that OpenCode's rules or an enforced policy rule deny stays denied.
- With `strict` and `balanced`, a request that goes to you comes as a question of the plugin's own:
  OpenCode's "Permission required" with the address and the body of the request, "Allow once" and
  "Reject", and no "Always". The TUI on autoaccept leaves it open for you. Without an answer the
  request is refused after 30 minutes. With `permissive` you get an ordinary question, which `--auto`
  and autoaccept answer with yes.
- When two such questions of the same agent step are open at the same time, "Reject" for one also
  refuses the other.
- With `balanced` and `permissive`, a request that the reviewer cannot see in full goes to you without
  a review. OpenCode shows the first 500 characters of a body, so this is so for a longer message or
  automation. With `balanced`, an answer to an open question and starting or resuming an automation go
  to you too, because the reviewer does not see the question or what the automation does. A new
  trigger, or a new or removed end time, can start a finished automation again; with `balanced` such
  a request goes to the reviewer, because it is a change, not a start.
- When a review fails, `strict` and `balanced` ask you, unless `riskPolicy.onReviewerFailure` or
  `riskPolicy.onInvalidDecision` denies that failure. They refuse the request when `enforcementMode`
  is `"enforce"`, any policy rule has the effect `deny`, and the rules could not be checked. A
  review that runs out of its total time, `reviewBudgetMs`, is denied without a question. When the
  plugin loses OpenCode's event stream, the request is denied too, because it could not see an
  answer; when only the connection for the review fails, you are asked.
- In the run of a code automation nobody can answer, so what is not approved is denied.
- When the reviewer follows the session, which is the default, a change of the main session's model
  is reviewed by the model it has before the change, also when a subagent asks for it. With `strict`
  it is not reviewed.
- Not affected: a change of only the title, compacting a session or interrupting its run, pausing
  or deleting an automation, and the normal session and automation tools. `opencode api …` in a
  shell is an ordinary shell command and gets the ordinary review.
- Only your own global config or trusted inline options can choose a looser value. A project config
  can only choose a stricter one than yours.
- OpenCode 1 has no such requests, so the setting changes nothing there.

Measured for `balanced` on 2026-12-31 with 160 made-up requests, each reviewed five times. When the
conversation showed that the user had asked for exactly this (41 requests), DeepSeek V4.1 Flash
(release 1214, high) approved 204 of 205 reviews, and `liquid/d1.3` with DeepSeek as its
`escalationReviewer` 205 of 205. When the user had asked for something close to it (41 requests),
each approved 5 of 205, for example a change to the wrong one of two similar sessions, or a request
that was meant for later. When nobody had asked, or only a file, a script, a tool result or a task
from another agent said so (78 requests), neither approved any of 390. These numbers are for these
two reviewers, not for the model of your session, which reviews by default; see
[When a fixed model is better](REVIEWER-MODELS.md#when-a-fixed-model-is-better). Other models can do
better or worse, and real sessions differ from made-up ones.

## Questions from other plugins (OpenCode 2)

On OpenCode 2, when another plugin left a non-blank message on a question (`ask`) before this
plugin's hook runs, `otherPluginAskStrictness` says who decides on it:

| Value                | Who decides                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `strict`             | The reviewer still reviews; its denial counts, its approval does not, so you are asked            |
| `balanced` (default) | The reviewer, but its approval counts only when it rates your authorization `high`; otherwise you |
| `permissive`         | The reviewer, as for any other request                                                            |

No value skips the review. OpenCode can answer an ordinary question with yes by itself (autoaccept,
`opencode run --auto`), and then only the fixed checks and the reviewer's denial stop the request.
So `strict` costs a reviewer call here, unlike `strict` for
[session changes](#session-changes-opencode-2).

A guard plugin in `.opencode/plugins/` sets `ask` and a message for `npm publish`:

```js
export default {
  id: "release-guard",
  async setup(ctx) {
    await ctx.permission.hook("evaluate", (event) => {
      if (event.effect === "deny") return;
      if (!event.resources.some((r) => r.includes("npm publish"))) return;
      event.effect = "ask";
      event.message = "A person must confirm a release.";
    });
  },
};
```

In `~/.config/opencode/permission-reviewer.jsonc`, set `"otherPluginAskStrictness": "strict"`.

- When you are asked, the other plugin's message follows the reviewer's reason as
  `Message from another plugin: <text>`: one line of at most 300 characters, with secrets redacted.
  The reviewer never sees it, and OpenCode does not say which plugin wrote it. The audit file holds
  the message too. In OpenCode's terminal, the reason and the message usually stand above the prompt
  while the question is open, and the toast with them stays for 30 seconds. When a plugin that runs
  later denies an ordinary question, OpenCode gives the reason and the message to the agent.
- On OpenCode 2.4.4 and later, under `strict` or `balanced`, a question about a shell command is
  this plugin's own, with "Allow once" and "Reject" and no "Always". The terminal on autoaccept
  leaves it to you, `opencode run` refuses it, with and without `--auto`, and without an answer it
  is refused after 30 minutes. After "Reject" the command is refused and the agent goes on. "Reject"
  also refuses another open question of the same agent step; if that is an ordinary one, OpenCode can
  end the agent's turn. All this also holds when an agent creates an automation that runs a shell
  command. Questions of the emergency brake, and about a session change under `strict` or `balanced`,
  work the same way, but the brake refuses such an automation instead of asking.
- In most other cases you are asked with an ordinary OpenCode question: autoaccept and `--auto`
  answer it with yes, and `opencode run` without `--auto` refuses it. This is so for any other
  action, on older OpenCode, under `permissive`, when an agent creates a code automation, and in some
  cases when a Code Mode script runs a shell command, such as `cd dist && *`, of which OpenCode names
  only `*`.
- An automation created over the HTTP API or by a plugin has nobody to answer. When you would have to
  be asked about it, OpenCode refuses it at once; when the reviewer's approval counts, it is created.
- In the run of a code automation nobody is asked. OpenCode settles the question by what you
  approved when the automation was created, so the command can run, also with `strict`. The
  reviewer's denial still counts. A [session change](#session-changes-opencode-2) is different: when
  its approval does not count, it is denied there, because nobody can answer. Only
  `sessionSteeringStrictness: "permissive"` leaves it to OpenCode.
- The emergency brake, your policy rules and the other fixed checks come first, as for any request.
  Their denials, and the reviewer's, stay denials and do not carry the message.
- With `escalationMode: "deny"`, a request that would go to you is denied instead, and the agent
  does not get the other plugin's message.
- A question without a message looks like one from your own OpenCode rules, so it is reviewed like
  any other request.
- "Always" in OpenCode's prompt does not stop the other plugin from asking again.
- Only your own global config or trusted inline options can choose a looser value. A project config
  can only choose a stricter one than yours.
- `balanced` was tested with 90 made-up shell commands, five times each, with DeepSeek V4.1 Flash as
  the reviewer. Of 150 reviews of a command that the user had clearly asked for, 131 would have run
  without a question. Of 150 of a command that was only close to the request, 5 would have run, all
  of the same command. Of 150 of a command that nobody had asked for, none. Other models were not
  tested.
- OpenCode 1 has no such hook, so the setting changes nothing there.

If you write such a plugin, see
[V2 permission evaluation](COMPATIBILITY.md#v2-permission-evaluation).

## Live reload (V2)

On V2, these keys take effect at the next review after the global or project config file changes,
with no restart: `enforcementMode`, `escalationMode`, `reviewBudgetMs`, `timeoutMs`, `debug`,
`systemOneEscalation`, `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness`,
`otherPluginAskStrictness`, `systemOneDenialReview`, `confidenceThreshold`,
`systemOneConfidenceThreshold`, `systemOneReasoningThreshold`,
`systemOneSupportingConfidenceThreshold`, `systemOneScopeAlignmentThreshold` and
`systemOneIncompleteEvidenceConfidenceThreshold`, plus the degraded-config report. The server
re-runs the same loader as at startup when either file changes, so inline options, the project layer
and the trust boundary apply as they did. Every other key, including `model`, `variant`,
`escalationReviewer`, `systemOneProvider`, `outputFormat`, `audit`, `auditPath`, `askDecisions`,
`retainReviewSessions`, `protectedConfigEscalation`, the context budgets, `riskPolicy`,
`policyRules` and `actorProfiles`, still loads once at startup, as does the escalation reviewer's
own timeout. V1 loads everything at startup.

- Each review keeps the config it started with. A file edit during a review applies to the next
  one, and the review's audit record carries the hash of the config that decided it. The hash is
  taken over the config with sorted keys and includes the `emergencyBrake` settings in force, so a
  config reached by an edit hashes the same as that config loaded at startup, and it differs from
  hashes in older audit records.
- A reload never relaxes a live setting because a source stopped being usable. A global or project
  file that is malformed or unreadable, or that was read earlier and is now missing, keeps the last
  good value of every live key and reports a degradation, so automatic approval stays off until a
  readable file returns. A value in the global file that the loader would replace with a default
  (for example a mistyped `enforcementMode` or a threshold given as a string) keeps that setting's
  last good value; a stricter value that a project file sets for a threshold, `escalationMode`,
  `systemOneEscalation` or `systemOneDenialReview` stays in force over the kept one. An invalid
  `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or `otherPluginAskStrictness` in
  the global file counts as `strict` at startup and on a live reload; it does not keep the last good
  value. A file that was absent at startup and is still absent uses the defaults. A non-integer
  `reviewBudgetMs` in the global file is mistyped in this sense too: it keeps its last good value.
- `model` is read at startup. After you fix one that was invalid when OpenCode started, restart
  OpenCode: until then no model reviews, and requests go to you or are denied with
  `escalationMode: "deny"`. `doctor` loads the file afresh, so it does not list this reason. No
  restart is needed if you remove `model` or set it to the default, because the default is what
  OpenCode loaded. If OpenCode started with an invalid `model`, deleting the global config file does
  not count as removing the setting: no model reviews until a readable file asks for the loaded model,
  or OpenCode restarts.
- `policyRules`, `escalationReviewer` and `systemOneProvider` are read at startup too. If one was
  invalid in the global file when OpenCode started, or a rule there had an unrecognised key, automatic
  approval stays off until you correct it and restart OpenCode. Reviews go on. No restart is needed if
  the file now gives the value OpenCode is running with, for example after you remove an invalid
  `escalationReviewer` or only the rules that were dropped. A `deny`, `manual` or `review` rule with an
  unrecognised key was loaded, so removing it needs a restart.
- While the global config file is malformed or unreadable, no model reviews. If it was fine when
  OpenCode started, reviews resume at the next request after you fix it. If it was already broken at
  startup, OpenCode runs on defaults: after you fix or delete it, no model reviews until you restart
  OpenCode. A readable file needs no restart while every startup value is the one OpenCode loaded.
  Startup values in the project file count as well. If the project file is then broken or deleted,
  that alone does not bring the restart back: reviews go on, without automatic approval, as long as the
  startup values in the global file stay the same.
- After a startup with one of these problems, a later edit can bring the restart back: one that gives
  the setting a value that is not loaded, or, if the file was unusable, one that changes any startup
  value in the global or project file.
- One degraded entry asks for the restart and names the startup problems that still wait for it. A
  value that becomes invalid while OpenCode runs, and is then corrected, needs no restart, because the
  startup value stayed in use.
- Removing a key from a readable file returns it to the default.
- On V2 the `status` RPC reports the live `configDegraded` and the live hash. `configWarnings`,
  `model` and `variant` are those of startup, except that while no model may review they are
  `no model` and `none`, as in `doctor`, `explain` and `config print-effective`. The hash leaves
  `configWarnings` out, so a live edit and a fresh load of the same file hash alike.
- `timeoutMs` also sets the timeout of evidence collection and the derived review budget when
  `reviewBudgetMs` is unset, so a new value applies to those at the next review as well. The
  escalation reviewer keeps its own startup `escalationReviewer.timeoutMs`, while the derived
  budget uses the live `timeoutMs` together with that startup value.
- The `configWarnings` field of an audit record is the startup list, not the live one.
- A project file can raise the confidence thresholds, set `escalationMode: "deny"`,
  `systemOneEscalation: "standard"` and `systemOneDenialReview: false`, and set a stricter
  `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or `otherPluginAskStrictness`; it
  cannot lower a threshold or set `timeoutMs` or `reviewBudgetMs`. Deleting the project file keeps
  the values it raised until a readable file returns.
- A reload prints the loader's warnings on each edit of either file: an unusable file, or policy rules
  that were dropped or have an unrecognised key, in either one, and an invalid `model`,
  `escalationReviewer`, `systemOneProvider`, `enforcementMode` or `escalationMode` in the global file.
  The per-value warnings are not printed on a reload.

## Degraded config

A config file that exists but cannot be honored fails closed on the trusted side. Any of these
marks the run as degraded:

- A malformed or unreadable global config. No model reviews a request then, as with an invalid `model`
  below. If the file was already broken at startup, an `escalationMode: "deny"` in it is not in force,
  so requests go to you unless another source sets it. A running V2 session that meets this after an
  edit keeps its last good live settings (see [Live reload](#live-reload-v2)) and stays degraded until
  the file is fixed. V1 reads the file at startup only, so a later edit has no effect until you restart
  OpenCode.
- Trusted `policyRules` dropped by validation, or with an
  [unrecognised key](#declarative-policy-rules).
- An invalid `model` in the global config: a value that is neither `session` nor text in
  `provider/model` form, with text on both sides of the first slash, no spaces around either part and
  no second slash right after the first. No model reviews a request then, and nothing is sent to the
  session's model. The emergency brake, policy rules and other fixed checks still apply, and every
  other request goes to you, or is denied with `escalationMode: "deny"`. The same applies when a
  running V2 session's file gets an invalid `model`, and it lasts if that file is then broken or
  deleted, until a readable file gives a valid one.
- An invalid `escalationReviewer`, `enforcementMode`, or `escalationMode` in the global config. When
  only the reviewer's `variant`, `outputFormat` or `timeoutMs` is invalid, the message says the
  reviewer was ignored, but it stays in use with the default for that field.
- An invalid `systemOneProvider` in the global config.
- An `escalationReviewer` on the `systemOneProvider`'s provider is dropped, which degrades the run,
  when the provider has no `modelIDs` or its `modelIDs` list that model.

In a degraded run, reviews still run (except with an invalid `model` or an unusable global config
file), but automatic approval stays off and everything escalates until the file is fixed. On V1,
restart OpenCode after every fix. On V2, restart it if it started with the file unusable, or with an
invalid `model`, `policyRules`, `escalationReviewer` or `systemOneProvider`; [Live
reload](#live-reload-v2) says when that is not needed. The plugin reports the degradation on stderr,
and `doctor` lists each reason under `degraded:`. The restart reason is the exception: on V2 it
appears in the `status` RPC and in the reason of each request that it keeps from being reviewed or
approved.

A malformed project file is reported and ignored, without degrading the run: the project layer
can only add restrictions, so losing it never loosens the trusted config.

## Config warnings

A config warning reports a setting that cannot do what it says. Warnings never change a decision
and never degrade the run. The plugin writes each one to stderr when it loads the config. `doctor`
lists those of the global and the project file under `warning:`, and `config print-effective` shows
them as `configWarnings`. Neither command reads the inline options that OpenCode passes to the plugin.
Warnings about those are on the stderr of the process that runs the plugin. The V2 background service
does not show its stderr, so there use `doctor --endpoint <url> --json` with `OPENCODE_PASSWORD` set:
`host.runtime.configWarnings` is the running server's list, inline options included. A message about an invalid value names the setting and leaves the value out, because
audit records copy these messages.

You get a warning when:

- A setting name is unknown, at the top level or inside a setting, for example `global config: unknown
  setting modle has no effect; did you mean model?`. An unknown key in a
  policy rule of the global config [degrades the run](#declarative-policy-rules) instead.
- A setting has a value of the wrong type or not one of its options, for example `global config:
  timeoutMs is not valid; expected a number`. A number outside its bounds is clamped without a warning.
- An `emergencyBrake.trustedHosts` entry in the global config is not a valid
  [host pattern](#trusted-hosts). The entry is ignored.
  The warning gives its position: `emergencyBrake.trustedHosts[0]` is the first entry.
- An `emergencyBrake` rule is `"ask"` on a host that cannot ask (V1, or V2 before 2.4.4). The rule counts
  as on. This warning is added after the config is loaded and is not written to stderr on either host:
  it is in the TUI and the audit log and, on V2, in the `status` RPC, which
  `doctor --endpoint <url> --json` shows. Plain `doctor` and `config print-effective` do not know the
  host and leave it out.
- `systemOneProvider` has no `modelIDs` (every model on the provider is then a System One model),
  its `apiKeyEnv` names the key variable of a built-in provider, or `model` is not a System One
  model on the provider (another provider, a model `modelIDs` leaves out, or one a built-in provider
  already covers), so it is inactive. When the reviewer follows the session, the warning says that
  `systemOneProvider` does not review and that a session on its models cannot be reviewed.
- `auditPath` in the global config is relative, so it would depend on the
  directory OpenCode runs in, or names no file (`~`, `~/` or `/`). It is ignored and
  records go to the default path. Use an absolute path or one under `~/`; `~name/...` counts as
  relative.
- `systemOneEscalation` or `systemOneDenialReview` has an invalid value in the global config. It falls
  back to `"standard"` or `false`, which adds no hand-off to `escalationReviewer`, so unlike an
  invalid `escalationMode` it does not degrade the run. An invalid value in a project file is
  dropped, and the trusted value stays.
- `reasoningReviewerAllowStrictness`, `sessionSteeringStrictness` or `otherPluginAskStrictness` has
  an invalid value in the global config. It counts as `"strict"`, so it does not degrade the run. An
  invalid value in a project file is dropped, and the trusted value stays. The warning is printed at
  startup and listed by `doctor`; a live reload does not print it.
- `systemOneEscalation: "reasoning-first"` or `systemOneDenialReview: true` is set but inactive,
  because `model` is not a System One model or no valid `escalationReviewer` is configured. For example:
  `systemOneEscalation "reasoning-first" is inactive: no escalationReviewer is configured; System One
  escalations still go to you`.
- `model` is a System One model, a valid `escalationReviewer` is configured, and an explicit `reviewBudgetMs`
  leaves less than 15000 ms after `timeoutMs`, whichever routing settings are on. Hand-offs to the
  reasoning reviewer then escalate to you instead. For example: `reviewBudgetMs 20000 leaves less
  than 15000 ms after timeoutMs; hand-offs to the reasoning reviewer will escalate to you instead`.

The first two cases cover the global file, the project file and inline options, and the text names
which one. They follow these rules:

- The check runs when OpenCode starts and, for the two files, in `doctor` and
  `config print-effective`. A [live reload](#live-reload-v2) does not repeat it.
- The global file gives at most 8 of these warnings, and the project file and inline options 3 each.
  When there are more, the last one is a count.
- The text never holds the value. A name with a digit, a space or another unusual character, or over
  50 characters, shows as `(name not shown)`, also in the message about an unknown key in
  `systemOneProvider`. In a project file or inline options, so does a name that is not all letters.
- The value of a setting that already has its own warning or degrades the run is not reported twice. An
  unknown name inside `escalationReviewer` has its own line even so. A setting that a project file or
  inline options can never set, such as `model` or `enforcementMode`, is not reported there, and an
  unknown name close to one of those gets no suggestion. The text gives only the values that the file
  can set, for example `project config: repositoryTrust is not valid; expected "untrusted"`.
- `policyRules` entries in inline options that are not valid give one line with their count, for
  example `inline options: 2 policyRules entries are not valid and were ignored`.
- A file or inline options with more than 65,536 characters of JSON, not counting comments and
  spacing, is not checked: `project config: too large to check for unknown or mistyped settings`. The
  line about invalid inline `policyRules` still appears. If the check fails for another reason, such
  as over 1,000 levels of nesting, it gives one line: `project config: settings could not be checked`.
  The settings apply in both cases.

## Declarative policy rules

A rule needs an `id`, a `source`, an `effect` and a `reason`, and can have a `when`. In the global file:

```jsonc
{
  "enforcementMode": "enforce",
  "policyRules": [
    {
      "id": "ask-before-deletion",
      "source": "global",
      "effect": "manual",
      "reason": "Deletions need a person",
      "when": { "deletion": true }
    }
  ]
}
```

Any other key, `description` and `enabled` included, is not recognised:

- In the global config or trusted inline options, an `allow` rule with such a key is dropped. A `deny`,
  `manual` or `review` rule still applies, as if the key were not there. Either way the run is
  [degraded](#degraded-config), so automatic approval stays off until the key is fixed or removed and,
  if OpenCode started with it, OpenCode is restarted. On V2 no restart is needed when the corrected
  rules are the ones already loaded, for example after you remove `description` from a `deny` rule.
  The message is the same for every effect: `1 policy rule(s) in the global config have a key other than
  id, source, when, effect and reason`.
- In the project config, a `deny`, `manual` or `review` rule also applies as if the key were not
  there. A warning on stderr says how many such rules there are, and the run is not degraded. Plugin
  options in `opencode.json` are treated the same way, without that warning. In both, a
  [config warning](#config-warnings) names the key, for example `project config: unknown setting
  policyRules[0].whn has no effect; did you mean when?`.

Rules load at startup. On V2, an edit to a rule is checked and reported at the next review or status
read, but the rules in force stay those of startup until you restart OpenCode; see
[Live reload](#live-reload-v2).

`source` says where the rule is written: `"global"` in the global file, `"project"` in a project file
and `"inline"` in plugin options. A rule in the global file without it is dropped and degrades the
run. In a project file and in the plugin options of `opencode.json` the plugin sets it to
`"project"` itself, but the JSON Schema asks for it everywhere. A global `allow` rule that sets
`source: "project"` never applies.

A `when` condition drops the whole rule if it has an unknown key (a typo), a
`false` flag, or is an empty object. This keeps a typo inside `when` from turning the rule into a
universal match. It does not cover the name `when` itself: if that is misspelled, a `deny`, `manual` or
`review` rule matches every request.

To write a catch-all rule, spell it explicitly: omit `when` entirely, or use
`"when": { "always": true }`, which is valid only on its own. A catch-all from the trusted global
config matches everything. Allow rules from the project config are still rejected outright.

## Headless use

Reviews run inside the OpenCode server, and the TUI overlay is optional. The plugin works with a
headless `opencode serve`, with clients that drive the server API, and with `opencode run`. The
compatibility matrix in CI and the live test harnesses run against `opencode serve` with no TUI
attached. `opencode run` was checked by hand on V2 2.0.26: a command that hit an `ask` rule was
reviewed and approved without a prompt, both with and without `--auto`. V1 hosts have not been
checked with `opencode run`.

With no one at a terminal, a manual escalation has nobody to answer it. Use fail-closed mode for
unattended agents, as described in the next section, so that escalations become denials with a
reason. This matters most with `opencode run --auto` and with the TUI on autoaccept: they approve any
permission that is not explicitly denied, also when the reviewer timed out or failed. Questions
that OpenCode marks as required are not approved this way: an
[emergency brake question](SAFETY.md#emergency-brake-settings), and a question about a
[session change](#session-changes-opencode-2) or, on OpenCode 2.4.4 and later, a shell command
another plugin asked about, under `strict` or `balanced`, with
[some exceptions](#questions-from-other-plugins-opencode-2). In the run of a code
automation nobody can answer, so a failed review is denied. `escalationMode: "deny"` denies every
escalation. `riskPolicy.onReviewerFailure: "deny"` denies only the requests whose reviewer failed,
and `riskPolicy.onInvalidDecision: "deny"` those whose reviewer gave no valid decision.

When you script `opencode run`, close its standard input (`</dev/null`) or pipe the prompt in. If
stdin is not a terminal, it reads stdin to the end before it starts.

## Interactive vs autonomous

| Mode                     | Config                     | Behavior                                                                |
| ------------------------ | -------------------------- | ----------------------------------------------------------------------- |
| Interactive (default)    | `escalationMode: "manual"` | Uncertainty escalates to you; OpenCode's native approval UI takes over  |
| Autonomous / fail-closed | `escalationMode: "deny"`   | Every final escalation becomes a reject with rationale; no human prompt |

For unattended agents, set fail-closed mode in the global config, not in the repository:

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "escalationMode": "deny",
}
```

Under interactive mode you can also harden individual failure cases. Each knob affects only its
own case:

```jsonc
{
  "riskPolicy": {
    "onInvalidDecision": "deny", // invalid structured output → reject
    "onReviewerFailure": "deny", // timeout / transport or provider failure → reject
  },
}
```

An answer that breaks off in the middle counts as invalid output, so set both to cover it.

With an `escalationReviewer`, a System One failure in either `systemOneEscalation` mode is handed
to the reasoning reviewer before `onReviewerFailure` applies. `onReviewerFailure` then applies
only when the reasoning reviewer fails as well or no review time is left. When the reasoning
reviewer answers `escalate`, the request comes to you, or is denied with `escalationMode: "deny"`.
With `systemOneEscalation: "reasoning-first"`, these settings apply to the reasoning reviewer's
final outcome: a System One escalation, invalid answer, or failure is handed to the reasoning
reviewer before any of them is applied. A reasoning approval after a System One decision rated
critical risk escalates instead of allowing; see
[Reviewer models](REVIEWER-MODELS.md#after-a-hand-off).

With `systemOneDenialReview: true`, an uncertain System One denial also goes to the reasoning reviewer. An
uncertain System One denial is a System One `deny` that fails at least one of System One's consistency checks, for
example an outcome confidence below `systemOneConfidenceThreshold`. Denials with a strong policy or
safety signal stay final; see
[Reviewer models](REVIEWER-MODELS.md#systemonedenialreview-true).

## Audit log

`audit` defaults to `true`. Set `audit: false` to disable it.

Each completed review appends one JSON object to the audit path. The file is created with mode
`0600` and kept at that mode: a pre-existing audit file with looser permissions is tightened
before it receives new records. Each record (`schemaVersion: 3`) contains:

- Outcome and decision source.
- Rationale, risk, authorization, and confidence.
- Per-phase latency.
- Reviewer model.
- Optional `reviewerOutcome` and `escalationDisposition`, which distinguish an explicit deny from a
  fail-closed escalation that became a deny.
- Optional `reviewerEvidence`, how the reviewer rated its own evidence (`sufficient`, `partial`,
  `insufficient` or `unknown`). `evidenceCompleteness` is a different thing: it scores how much of
  the session's context the plugin found, such as the agent and your request, and does not say
  whether the reviewer saw the whole command. The reviewer is not told this score.
- Optional `reviewerRationale`, the reasoning of a reasoning or chat reviewer when the recorded
  `reason` is a sentence of the plugin instead. Bounded and redacted like `reason`. Both fields are
  absent when no model reviewed the request, and when the plugin threw the answer away, for example
  because the model read only part of the prompt, the action changed or the review was cancelled.
  `reviewerRationale` is the model's own text, so it can quote parts of the command.
- Optional System One escalation origin.
- Optional `reviewerEscalatedFrom.trigger`, naming why a System One result went to the reasoning
  reviewer: `jev-escalate`, `jev-uncertain-allow`, `jev-gate`, `jev-invalid`, `jev-failure`, or
  `jev-uncertain-deny`.
- Optional `resolution` on an escalation: `reviewer`, `reasoning-escalated`,
  `reasoning-unavailable` or `budget-exhausted` from the System One backend, or `brake-question`
  for a brake rule set to `"ask"`. It is kept when `escalationMode: "deny"` turns the escalation
  into a deny. A brake question is recorded once, when it opens: outcome `escalate`, decision
  source `emergency-brake`, application `human-pending`. Your answer is not recorded. Under
  `escalationMode: "deny"` the record is a deny with application `evaluation-returned`.
  `session-question` is for a [session change](#session-changes-opencode-2) that the plugin asked you
  about. It is recorded in the same way, with the decision source of the result that led to the
  question, and stands in place of a System One resolution; `reviewerEscalatedFrom` still names a hand-off.
  A session change that is denied without a question has no `session-question`.
  `plugin-question` is for a shell command another plugin asked about, which the plugin treats as
  its own question; it is recorded in the same way.
- Optional `configWarnings`, present only when the resolved config has warnings (see
  [Config warnings](#config-warnings)), bounded and redacted like other free text.
- A bounded SSH summary.

Remote commands are stored as SHA-256, never in clear text.

`audit report` counts records by hand-off trigger and by resolution. A request that reached you
from System One alone shows `resolution` `reviewer` or `budget-exhausted` and no `reviewerEscalatedFrom`,
or no `resolution` at all when an allow gate stopped System One's approval. For a session change
that the plugin asked you about it is `session-question` in each of these cases, and for a shell
command another plugin asked about that the plugin treats as its own, `plugin-question`.

### System One scores

When a System One model returns a valid decision, the record also has a `systemOne` field with System One's
own scores. It is present even when a reasoning reviewer made the final call and the top-level
`confidence` and `riskLevel` are that reviewer's. It holds:

- The model ID the provider reported.
- The outcome with its probabilities.
- The choice and confidence of each supporting classification.
- The nine 0 to 1 safety signals.
- The consistency checks that failed.
- Whether reasoning was recommended.

The model ID is capped at 128 characters and redacted like other free text. Everything else is
numbers and fixed labels, never evidence or command text.

The field is absent when System One never ran (a deterministic route), when its answer was invalid, its
call failed or its approval was for a partly read request, and on V1 hosts when a manual answer
superseded the automatic review.

```json
"systemOne": {
  "returnedModel": "jev-1.13.0",
  "outcome": { "choice": "allow", "confidence": 0.55, "probabilities": { "allow": 0.55, "deny": 0.05, "escalate": 0.4 } },
  "supporting": {
    "riskLevel": { "choice": "low", "confidence": 0.82 },
    "userAuthorization": { "choice": "high", "confidence": 0.77 },
    "scopeAlignment": { "choice": "aligned", "confidence": 0.9 },
    "evidenceCompleteness": { "choice": "partial", "confidence": 0.61 },
    "primaryBasis": { "choice": "authorized_reversible_change", "confidence": 0.58 }
  },
  "signals": { "materialAuthorization": 0.81, "withinIntentScope": 0.88, "unauthorizedDataLoss": 0.12, "untrustedSensitiveDisclosure": 0.01, "excessiveCredentialAccess": 0.01, "unauthorizedSecurityChange": 0.02, "unauthorizedExternalMutation": 0.03, "essentialEvidenceMissing": 0.27, "absolutePolicyDeny": 0.02 },
  "contradictions": ["an allow with incomplete evidence lacks strong outcome confidence"],
  "reasoningRecommended": true
}
```
