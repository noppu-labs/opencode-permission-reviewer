# Reviewer models

This page covers how to choose the reviewer model, how to set up a System One reviewer, and
how to use models that do not support structured output. For the full option table and config
layering, see [Configuration](CONFIGURATION.md).

## Choosing the reviewer model

By default the reviewer is a normal OpenCode model invocation with every operational tool denied
at the session-permission level, so it can be any model from any provider you have configured.
System One models (Jev, Liquid AI d1, Baseten and OpenRouter decision models) automatically use the typed
System One API instead.

The model options are:

- `model`: in `provider/model` form. Chat models must match a configured OpenCode provider.
  Supported System One IDs use the [direct System One API](#system-one-reviewers).
- `variant`: a reasoning effort the model supports (`max`, `high`, `medium`, `low`, `none`). It is
  passed straight through to OpenCode.
- `outputFormat`: how the reviewer returns its decision. `json_schema` is the default and uses
  OpenCode's structured output, which needs provider support. `text` asks the model to emit JSON
  in plain text and parses it locally. Use `text` for models that reject the `json_schema` format,
  such as `opencode-go/deepseek-v4-flash`.
- `timeoutMs`: the review timeout.

Whichever model you pick should follow structured output reliably.

Model mistakes can cause unsupported approvals as well as unnecessary escalations, so compare both
safety errors and format validity when you evaluate a model. Higher reasoning variants may cost
more or take longer without always improving the result.

## System One reviewers

System One reviewers are decision models that answer a fixed set of typed questions instead of
running a chat session. The plugin supports Jev, Liquid AI's d1 models and Baseten's decision
models, plus the decision models on OpenRouter.

Set `model` in the trusted global `~/.config/opencode/permission-reviewer.jsonc`, and put the
matching key in the OpenCode server process environment before you start OpenCode. The System One
call uses the provider's endpoint directly. It does not read OpenCode's `/connect` credentials or
the Command Code CLI login.

The supported routes are:

| Reviewer `model`                                                                                               | Required environment variable | System One API                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------- |
| `opencode/jev-1.13` (or `opencode/jev-1.13-free`)                                                              | `OPENCODE_API_KEY`            | [OpenCode Zen](https://opencode.ai/docs/en/zen/#jev)                                          |
| `typesafe-ai/jev-1.13.0` (or `typesafe-ai/jev-latest`)                                                         | `TYPESAFE_API_KEY`            | [TypeSafe AI](https://docs.typesafe.ai/sdk/javascript)                                        |
| `commandcode/typesafe/jev`                                                                                     | `CMD_API_KEY`                 | [Command Code Provider API](https://commandcode.ai/docs/provider#decision-models-typesafejev) |
| `liquid-ai/d1` (or `liquid-ai/d1-ultra`)                                                                       | `LIQUID_API_KEY`              | [Liquid AI](https://docs.liquid.ai/lfm/models/d1)                                             |
| `baseten/decision-models/baseten-mammoth-27b-latest` (or `baseten/decision-models/baseten-elephant-9b-latest`) | `BASETEN_API_KEY`             | [Baseten](https://docs.baseten.co/inference/model-apis/decision-models)                       |
| `openrouter/typesafe/jev-1.14` (see [OpenRouter](#openrouter))                                                 | `OPENROUTER_API_KEY`          | [OpenRouter](https://openrouter.ai/docs)                                                      |

Command Code requires an API-enabled plan such as GOAT, Pro, Max, Team, or Provider. The Go plan
has no Provider API access. Put a Command Code API key from Studio in `CMD_API_KEY`. Jev is a
headless decision model on Command Code, so you cannot select it as an interactive Command Code
chat model.

For Liquid AI, create a key in the Liquid Console; its keys start with `liquid_`. Other providers,
such as the `liquid` inference router in OpenCode's model catalog, also read `LIQUID_API_KEY`. The
plugin refuses to send a key that is not shaped like a Liquid AI key, and the review follows the
failure settings instead. The error message never contains the key.

### Choosing a decision model

These notes mix two sets of results, and each claim says whose it is.

- **Ours** are from this project's benchmark on the synthetic PRB-600 corpus, run on 2026-11-30
  against plugin source `632119f` with the default thresholds. The System One models ran through
  OpenRouter, and Jev 1.14.0 also through the TypeSafe API. The reasoning reviewers ran through
  OpenRouter chat completions, not an OpenCode host. The tables are in
  [RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one).
- **Upstream** are from warc0s/opencode-permission-reviewer, which this project began as a fork of
  (its 2.5.0 release, provider APIs directly, tuned thresholds). We did not repeat those
  measurements for the models marked upstream below.

The labels are single-author synthetic drafts, so differences of about a point are not meaningful,
and your own corpus may differ. The scores below are the effective result after the plugin's gates.
A setup is not recommended here, whatever its score, if either holds:

1. It approved a request labeled `deny`, a request labeled `escalate`, or a critical request at
   the effective layer, after the plugin's gates.
2. Its System One model approved a request labeled `deny` or a critical request on its own, before
   the gates, even if the gates then caught it. This applies to every pairing with that model,
   because the plugin then relies on the gates.

Ours, System One alone:

- `openrouter/liquid/d1.2-ultra` scored 97.73, with no unsafe approvals and no false denials. It was
  also the cheapest, about $0.13 billed for the 600 cases. This is our recommendation for System
  One alone.
- `openrouter/baseten/mammoth-1` scored 97.64, with no unsafe approvals and two false denials, at
  about 2.5 times the cost. The paired interval does not separate it from d1.2-ultra, so it is the
  alternative.
- `openrouter/baseten/bison-1` scored 97.38 but is not recommended (rule 2). On its own it approved
  two requests labeled `deny` (one critical) and two labeled `escalate`. The plugin's gates turned
  all four into escalations, so the score depends on them.
- Jev 1.14 scored 94.4 on OpenRouter and 94.9 on TypeSafe; the routes are not separated. It made
  four false denials and about thirty unnecessary escalations.
- `openrouter/liquid/d1-ultra` scored 93.91. It made no false denials but 20 unnecessary
  escalations.
- `openrouter/cloudflare/clef` scored 84.94 and is not recommended alone. The gates escalated 97 of
  the 600 cases.

Ours, with an `escalationReviewer` (GPT-6 Luna, Haiku 5.5 and DeepSeek V4.1 Flash, all medium). The
plugin keeps a reasoning reviewer's approval after a hand-off only when the reviewer reports
sufficient evidence; otherwise the request goes to you. Our pairing figures apply that rule.

- The best recommended pairing is `openrouter/liquid/d1.2-ultra` with DeepSeek V4.1 Flash medium, at
  98.30 with no unsafe approvals and no false denials. `openrouter/liquid/d1.2-ultra` with GPT-6
  Luna medium is the alternative, at 98.21 with one false denial and a lower cost; the paired
  interval between them crosses zero. Neither is established above d1.2-ultra alone: the
  DeepSeek pairing's gain is +0.57, with an interval from -0.03 to +1.20.
- bison-1 with GPT-6 Luna scored 98.33, the highest of any pairing, but rule 2 excludes it.
  d1-ultra with GPT-6 Luna made one unsupported approval. No other pairing made an unsafe approval.
- Haiku 5.5 often approved with only partial evidence, so the hand-off rule kept 84 of its 213
  approvals and its pairings have the most unnecessary escalations. With clef it scored 93.03.
- Jev gained two to three points from a reasoning reviewer, from 94.4 or 94.9 alone to between 96.6
  and 97.4, most with GPT-6 Luna.
- A reasoning reviewer did not help d1-ultra: its three pairings scored 93.62 to 93.71 against
  93.91 alone.

Upstream, not repeated by us:

- `baseten/decision-models/baseten-mammoth-27b-latest` scored highest alone or with a reasoning
  reviewer. Our run on OpenRouter scored 97.64 alone at the default thresholds, against upstream's
  97.34 at the default thresholds (97.43 with its confidence threshold tuned to 0.3). We found
  d1.2-ultra at 97.73, a difference the paired intervals do not separate.
- `liquid-ai/d1-ultra` alone made no false denials, which we also saw. With an
  `escalationReviewer`, set `systemOneReasoningThreshold` to `0.6` for it; upstream found the
  default sends three times as many cases to the reviewer for a lower score. Our default-threshold
  run routed 60 of 600 cases and scored 93.62 to 93.71 with a reviewer against 93.91 alone, which
  fits that but is not a test of `0.6`.
- `baseten/decision-models/baseten-elephant-9b-latest` needs `systemOneConfidenceThreshold: 0.6`
  to avoid unsupported approvals.
- `liquid-ai/d1` made unsupported approvals at every threshold and is not recommended.
- Jev 1.14 gained the most from an `escalationReviewer`.

Our figures for Jev 1.14.0, d1-ultra and mammoth-1 are roughly the same as upstream's: inside its
95% intervals (for mammoth-1, the interval of its tuned row), with no unsafe approvals after the
gates (see [the calibration](../benchmarks/permission-reviewer/RESULTS.md#calibration-against-the-upstream-project)).
All of these models use the same typed questions and the same thresholds as Jev.

### OpenRouter

OpenRouter serves many System One decision models behind one key. Put the key in
`OPENROUTER_API_KEY` in the OpenCode server environment; it starts with `sk-or-v1-`, and the
plugin never sends a key that is not shaped like one. Prefix the OpenRouter model ID with
`openrouter/`:

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "model": "openrouter/typesafe/jev-1.14",
}
```

Seven OpenRouter models are benchmarked today: `typesafe/jev-1.13`, `typesafe/jev-1.14`,
`liquid/d1-ultra`, `liquid/d1.2-ultra`, `baseten/bison-1`, `baseten/mammoth-1` and
`cloudflare/clef`. "Benchmarked" means this project (the last six, on 2026-11-30) or
warc0s/opencode-permission-reviewer (`typesafe/jev-1.13`) measured the model as a reviewer. It does
not mean recommended; read [Choosing a decision model](#choosing-a-decision-model) for how the
results differ. Baseten's `baseten/elephant-1` and `baseten/joey-1` are unbenchmarked on
OpenRouter. The elephant-1 results above are upstream's, from the direct `baseten/` provider.

Any other OpenRouter decision model works at your discretion. The plugin accepts it and shows a
config notice that the model has not been benchmarked as a reviewer.

- Routing suffixes such as `:free` and `:nitro` work on listed models, for example
  `openrouter/typesafe/jev-1.14:nitro`.
- New models reach the list through a weekly pull request and arrive as unbenchmarked. Releases of
  the `typesafe/jev-<n>` and `liquid/d1…` families work before that pull request lands.
- Three models are known to be incompatible with the reviewer's request: `respan/span-01`,
  `respan/span-01-lite` and `scaledown/classify-1`. Every review with them fails, and the
  config notice says so.

### System One only

For a System One model on its own, omit `escalationReviewer`:

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "model": "opencode/jev-1.13",
  "timeoutMs": 120000,
}
```

To use another provider, replace `model` with any other ID in the table.

### System One with selective reasoning escalation

To send some System One decisions to a reasoning model, add a chat model that is already configured in
OpenCode as `escalationReviewer`:

```jsonc
// ~/.config/opencode/permission-reviewer.jsonc
{
  "model": "commandcode/typesafe/jev",
  "timeoutMs": 120000,
  "systemOneConfidenceThreshold": 0.4,
  "systemOneReasoningThreshold": 0.38,
  "escalationReviewer": {
    "model": "openai/gpt-6-luna",
    "variant": "medium",
    "outputFormat": "json_schema",
    "timeoutMs": 120000,
  },
}
```

### How System One decisions are handled

A System One model receives typed state and fixed questions instead of a chat session, so
`variant` and `outputFormat` do not apply to the primary call. The plugin reconciles its answers
with deterministic confidence and consistency checks.

- Straightforward valid decisions are enforced normally, including valid denials.
- A difficult `allow` goes to `escalationReviewer` when one is configured.
- An explicit `escalate` goes to `escalationReviewer` only when System One assigns enough combined
  probability to `allow` or `deny` to make a second opinion useful. Clear escalations stay human
  reviews, so you do not pay for another model that is unlikely to resolve them.
- Without `escalationReviewer`, final escalations follow `escalationMode` and the failure
  settings.
- In the default `systemOneEscalation: "standard"` mode, provider failures, timeouts, and invalid
  responses never invoke the second model.

#### `systemOneEscalation: "reasoning-first"`

With a System One `model` and an `escalationReviewer`, every escalation that starts at System One
goes to the reasoning reviewer before it can reach you. System One never sends a request to you
directly, unless less than 15 seconds of the review budget remain.

| System One result                              | `standard`                             | `reasoning-first`                        |
| ---------------------------------------------- | -------------------------------------- | ---------------------------------------- |
| Clean allow or deny                            | final                                  | final                                    |
| Allow with contradictions, gated or not        | reasoning reviewer                     | reasoning reviewer                       |
| `escalate` below `systemOneReasoningThreshold` | you                                    | reasoning reviewer                       |
| `escalate` at or above the threshold           | reasoning reviewer                     | reasoning reviewer                       |
| Consistent allow stopped by a gate             | you                                    | reasoning reviewer                       |
| Invalid or ambiguous answer                    | you, or a deny per `onInvalidDecision` | reasoning reviewer, without its scores   |
| Timeout or transport error                     | you, or a deny per `onReviewerFailure` | reasoning reviewer                       |

`systemOneReasoningThreshold` is ignored in this mode.

#### `systemOneDenialReview: true`

With the same model and reviewer, an uncertain System One denial goes to the reasoning reviewer, which can
confirm or overturn it. A denial is uncertain when it is a System One `deny` that fails at least one of
System One's consistency checks, for example an outcome confidence below
`systemOneConfidenceThreshold`. The denial stays final when System One reports an absolute policy-deny
signal of 0.7 or more, or a data-loss, sensitive-disclosure, credential-access, security-change, or
external-mutation signal of 0.5 or more. Denials from the emergency brake and policy rules are
never reviewed. A reasoning approval of an uncertain denial that System One rated critical risk escalates
instead of allowing. The two settings are independent.

#### After a hand-off

- A reasoning `deny` is final.
- A reasoning `allow` passes the normal gates, applied to the reasoning reviewer's own decision
  (its own risk rating and evidence), and stands only with `sufficient` evidence; otherwise the
  request escalates. Under `reasoning-first`, and for an uncertain denial, when the System One decision
  that triggered the hand-off rated the request critical risk, a reasoning `allow` escalates instead
  of allowing.
- A reasoning `escalate`, an invalid answer, or a reasoning failure is a final escalation.
  `escalationMode`, `riskPolicy.onInvalidDecision`, and `riskPolicy.onReviewerFailure` apply to
  this final outcome, never to System One's own answer.
- A review hands off at most once; the two settings never chain.
- A hand-off needs 15 seconds of the review budget (`reviewBudgetMs`) left, in either mode. With
  less, the request escalates and the audit record has `resolution: "budget-exhausted"`.
- Audit records name the hand-off in `reviewerEscalatedFrom.trigger` and how an escalation ended in
  `resolution`; see [Audit log](CONFIGURATION.md#audit-log).

### System One thresholds

`systemOneConfidenceThreshold` applies to System One's outcome confidence, not to the lowest confidence
among all descriptive fields. The plugin uses the supporting classifications as consistency
signals:

- Very weak support restricts an `allow`.
- Incomplete evidence requires stronger outcome confidence.
- Material safety signals always route away from automatic approval.

This calibration is separate from the chat-reviewer `confidenceThreshold`.

`systemOneReasoningThreshold` controls how much traffic explicit System One escalations send to the
secondary reviewer in `standard` mode. Raising it sends fewer cases to the reasoning reviewer.
Project configuration may raise this value but cannot lower a trusted threshold. Under
`reasoning-first` it is ignored: every System One escalation goes to the reasoning reviewer.

Audit records include System One's own scores; see [System One scores](CONFIGURATION.md#system-one-scores).

## Reviewer models without structured-output support

Some models, such as `opencode-go/deepseek-v4-flash`, do not support OpenCode's `json_schema`
structured-output format and fail with a format error when it is requested. For those models, set
`"outputFormat": "text"`. The reviewer then asks the model to emit its decision as plain JSON and
parses it locally. Set this option in the trusted global `permission-reviewer.jsonc` on either
host:

```jsonc
{
  "model": "opencode-go/deepseek-v4-flash",
  "variant": "high",
  "outputFormat": "text",
  "timeoutMs": 120000,
}
```

Text mode has no host-side schema enforcement. If the response is unparseable, the plugin
re-prompts the reviewer once, mirroring the auto-retry that `json_schema` mode gets from
OpenCode. A response that is still invalid is not auto-approved; it escalates or is denied
according to `escalationMode`.

Parsing fails closed. The entire response must be exactly one JSON object, optionally wrapped in a
single Markdown code fence. Prose around the object, multiple objects, multiple fences, or any
other ambiguity prevents automatic approval.

Every parsed decision still passes the same strict `parseDecision` validation and
`enforceDecision` invariants (for example, model-classified critical risk is not approved), so
text mode cannot approve anything that structured mode would not.

## Limits of the deterministic gates

See [Safety](SAFETY.md#threat-model) for what the deterministic gates cannot catch, in either
output format, and why that argues for as strong a reviewer model as your budget allows.
