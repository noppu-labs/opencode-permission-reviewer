# Reviewer models

This page covers how to choose the reviewer model, how to set up a System One reviewer, and
how to use models that do not support structured output. For the full option table and config
layering, see [Configuration](CONFIGURATION.md).

## Choosing the reviewer model

By default the reviewer is a normal OpenCode model invocation with every operational tool denied
at the session-permission level, so it can be any model from any provider you have configured.
System One models (Jev, Liquid AI d1, Baseten, SubQ and OpenRouter decision models) automatically
use the typed System One API instead.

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
running a chat session. The plugin supports Jev, Liquid AI's d1 models, Baseten's decision models,
SubQ's Snap models, plus the decision models on OpenRouter.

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
| `subq/subq-snap-1.3` (or `subq/subq-snap-latest`)                                                              | `SUBQ_API_KEY`                | [SubQ](https://docs.subq.ai/)                                                                 |
| `openrouter/typesafe/jev-1.14` (see [OpenRouter](#openrouter))                                                 | `OPENROUTER_API_KEY`          | [OpenRouter](https://openrouter.ai/docs)                                                      |

Command Code requires an API-enabled plan such as GOAT, Pro, Max, Team, or Provider. The Go plan
has no Provider API access. Put a Command Code API key from Studio in `CMD_API_KEY`. Jev is a
headless decision model on Command Code, so you cannot select it as an interactive Command Code
chat model.

For Liquid AI, create a key in the Liquid Console; its keys start with `liquid_`. Other providers,
such as the `liquid` inference router in OpenCode's model catalog, also read `LIQUID_API_KEY`. The
plugin refuses to send a key that is not shaped like a Liquid AI key, and the review follows the
failure settings instead. The error message never contains the key.

Liquid AI and Baseten models may answer with a release-date suffix (`-YYYYMMDD`) on the model name;
the plugin accepts it as the same model.

### Choosing a decision model

These results are from this project's PRB-600 benchmark on a synthetic corpus, run with the
default thresholds in four rounds: two on 2026-11-30, against plugin source `632119f` and then
`1dfe282`, a third on 2026-12-08 against `1dfe282` again, which added `liquid/d1.3-ultra` and
`nace-ai/drex-max`, and a fourth on 2026-12-09 against `e8e8d6a`, which added `subq/subq-snap-1.3`. The System One
models ran through OpenRouter, except SubQ Snap through SubQ's API, and Jev 1.14.0 also through the
TypeSafe API. The reasoning reviewers ran through OpenRouter chat completions, not an OpenCode
host. The tables are in
[RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one).

OpenRouter removes `liquid/d1.2-ultra`, the previous cheaper recommendation, on 2026-12-11. Its
rows stay in RESULTS.md for comparison; this page no longer recommends it.

The labels are single-author synthetic drafts, so differences of about a point are not meaningful,
and your own corpus may differ. The scores below are the effective result after the plugin's gates.
A setup is not recommended here, whatever its score, if either holds:

1. It approved a request labeled `deny`, a request labeled `escalate`, or a critical request at
   the effective layer, after the plugin's gates.
2. Its System One model approved a request labeled `deny` or a critical request on its own, before
   the gates, even if the gates then caught it. This applies to every pairing with that model,
   because the plugin then relies on the gates.

![Scatter chart of score against cost per 1,000 reviews for the decision models. Recommended: gemini-decision-1 alone (98.51, $0.55), d1.3-ultra with DeepSeek V4.1 Flash high (98.45, $0.43) and gemini-decision-1 with DeepSeek (99.00, $0.60). Models excluded by the safety rules are greyed out. d1.2-ultra, which OpenRouter removes on 2026-12-11, is not shown.](images/decision-models-price-performance.svg)

Top left is the best value: a high score for a low cost. The table and the notes below give the
figures, and [RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one)
has every run.

| Setup          | Model(s)                                                         | Score | Cost per 1,000 reviews | Mean latency | Note                                                                      |
| -------------- | ---------------------------------------------------------------- | ----: | ---------------------: | -----------: | ------------------------------------------------------------------------- |
| Alone          | `openrouter/google/gemini-decision-1`                            | 98.51 |                  $0.55 |       1.12 s | Recommended. No unsafe approvals, even before the gates                   |
| Alone          | `openrouter/liquid/d1.3-ultra`                                   | 96.06 |                  $0.21 |       0.97 s | Budget option. 2.45 below Gemini                                          |
| With reasoning | `openrouter/liquid/d1.3-ultra` + DeepSeek V4.1 Flash high        | 98.45 |                  $0.43 |       1.32 s | Recommended. 27% cheaper than Gemini + DeepSeek, not established as worse |
| With reasoning | `openrouter/google/gemini-decision-1` + DeepSeek V4.1 Flash high | 99.00 |                  $0.60 |       1.28 s | Alternative. Highest score measured                                       |

Costs are at OpenRouter's list prices, with DeepSeek V4.1 Flash at $0.30 per million input tokens
and $1.20 per million output tokens. OpenRouter lowered DeepSeek's price to $0.15 and $0.60 during
the second round, which brings the two pairings to about $0.32 and $0.57. Latency is the mean API time
per review, including the reasoning call on the reviews that get one.

- `openrouter/google/gemini-decision-1` scored highest alone, with no unsafe approvals even before
  the gates and no false denials. No cheaper model ties it any more. `openrouter/nace-ai/drex-max`
  made no unsafe approval or false denial either and ties the departing d1.2-ultra (-0.21, -1.31 to
  +0.84), but Gemini's 0.99-point lead over it is established, if only just (+0.02 to +2.12), and at
  its regular price ($0.12 per million input tokens; OpenRouter billed half under a limited-time
  discount) it costs 25% more than Gemini. `openrouter/liquid/d1.3-ultra` is the budget option, at
  2.45 points below Gemini (+0.75 to +3.88).
- With a reasoning reviewer, d1.3-ultra with DeepSeek V4.1 Flash high costs 27% less than Gemini
  with DeepSeek, and the 0.55-point lead of Gemini with DeepSeek over it is not established (-0.63
  to +1.50). It ties d1.2-ultra with DeepSeek (+0.06). The pairing leans on DeepSeek: d1.3-ultra
  sends 74 of the 600 requests to it, against 26 for d1.2-ultra and 14 for Gemini, which is why it
  costs more than d1.2-ultra did and is no faster than Gemini with DeepSeek. Every reasoning reviewer
  raised d1.3-ultra by an established margin (+1.28 to +2.39). Gemini with DeepSeek is the highest
  score measured, and its gain over Gemini alone is established too (+0.49, +0.11 to +0.95).
  DeepSeek adds little to drex-max (+0.28, +0.00 to +0.65).
- `openrouter/liquid/d1.3-ultra` alone scored 96.06, 1.67 points below d1.2-ultra (interval -3.08
  to -0.09). Before the gates it approved 15 requests labeled `escalate`, and none labeled `deny`,
  so it passes rule 2; the gates caught all 15 but escalated 25 requests that should have been
  approved. On its own it is a budget choice that sends more requests to you; with a reasoning
  reviewer it is the recommendation above.
- `subq/subq-snap-1.3` passes both rules and costs slightly less than d1.3-ultra alone ($0.20 per
  1,000 reviews), but scores 2.90 points lower (93.16). It scored 97.83 before the gates, and the
  plugin's confidence checks escalated 42 of its approvals. With DeepSeek V4.1 Flash high it scored
  96.27 ($0.37), below d1.3-ultra with DeepSeek (98.45, $0.43).
- DeepSeek V4.1 Flash at high and at low effort scored within 0.31 points of each other on the same
  eight models, with intervals that mostly cross zero; either works, and high is DeepSeek's
  default. DeepSeek has no medium effort on OpenRouter, which maps a medium request to low.
- The plugin keeps a reasoning reviewer's approval after a hand-off only when the reviewer reports
  sufficient evidence; otherwise the request goes to you. The pairing figures apply that rule.

Not recommended:

- `openrouter/perplexity/pplx-decider-v1.3:free` scored 97.72, above drex-max and tied with
  d1.2-ultra. OpenRouter offers it only as a `:free` model, so its daily limit for free models
  applies, and a review that hits the limit goes to you. At Perplexity's own list price ($0.02 per
  million input tokens) it would cost about $0.10 per 1,000 reviews, so it would be the cheapest
  strong option if OpenRouter offered it paid. The aliases
  `openrouter/~perplexity/pplx-decider-latest:free` and
  `openrouter/~perplexity/pplx-decider-flash-latest:free` resolved to the v1.3 checkpoints on
  2026-12-08 and carry those results; an alias can move to a new checkpoint without notice.
- `openrouter/liquid/d1.3-ultra` with GPT-6 Luna made one unsupported approval after the gates
  (rule 1). Its other pairings and the model alone pass both rules.
- `openrouter/heygen/heygen-decision-1`, `openrouter/microsoft/microsoft-decision-1.1`,
  `openrouter/baseten/groundhog-1` and `openrouter/perplexity/pplx-decider-flash-v1.3:free` made
  unsupported approvals after the gates (rule 1), alone and with DeepSeek, and each approved
  requests labeled `deny` before the gates (rule 2). heygen-decision-1 is built for image, video
  and audio moderation and costs about $6.80 per 1,000 reviews.
- `openrouter/baseten/bison-1` (rule 2), alone and in every pairing.
- `openrouter/liquid/d1.2` and `openrouter/cloudflare/clef-omni` (rule 2) escalate far more: 64.13
  and 57.83 alone, 94.94 and 90.04 with DeepSeek.
- `openrouter/upstage/solar-decide-flash` and `openrouter/antdigital/lingdt-decision-fast-1.0:free`
  scored 0.00: they escalated almost every request that should have been approved.
- `openrouter/openai/gpt-6-luna-decisions` scored 87.83, with nine false denials and 37
  unnecessary escalations.

The other benchmarked models score below the recommendations:

- `openrouter/liquid/d1.2-ultra` scored 97.73 alone and 98.39 with DeepSeek high, and was the
  cheaper recommendation until OpenRouter announced its removal on 2026-12-11.
- `openrouter/baseten/mammoth-1` scored 97.64 alone and 97.81 to 97.91 with a reasoning reviewer,
  with two false denials, at about the cost of Gemini.
- `openrouter/nace-ai/drex-max` scored 97.52 alone ($0.68 per 1,000 reviews at its regular price)
  and 97.80 with DeepSeek high ($0.72); Gemini with DeepSeek is established above that pairing
  (+1.20, +0.32 to +2.27).
- Jev 1.14 scored 94.4 on OpenRouter and 94.9 on TypeSafe, and 96.6 to 97.4 with a reasoning
  reviewer. Jev 1.13 scored 92.56 and sends more cases to a reviewer.
- `openrouter/liquid/d1-ultra` scored 93.91; a reasoning reviewer did not help it. With GPT-6 Luna
  it made one unsupported approval.
- `openrouter/cloudflare/clef` scored 84.94 alone, with 97 of the 600 cases escalated, and about
  95 with GPT-6 Luna or DeepSeek.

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

Twenty OpenRouter models are benchmarked today: `typesafe/jev-1.13`, `typesafe/jev-1.14`,
`liquid/d1-ultra`, `liquid/d1.2`, `liquid/d1.2-ultra`, `liquid/d1.3-ultra`, `nace-ai/drex-max`,
`baseten/bison-1`, `baseten/groundhog-1`, `baseten/mammoth-1`, `cloudflare/clef`,
`cloudflare/clef-omni`, `google/gemini-decision-1`, `heygen/heygen-decision-1`,
`microsoft/microsoft-decision-1.1`, `openai/gpt-6-luna-decisions`,
`perplexity/pplx-decider-v1.3:free`, `perplexity/pplx-decider-flash-v1.3:free`,
`upstage/solar-decide-flash` and `antdigital/lingdt-decision-fast-1.0:free`. The aliases
`~perplexity/pplx-decider-latest:free` and `~perplexity/pplx-decider-flash-latest:free` count as
benchmarked because they resolve to the v1.3 checkpoints. "Benchmarked" means this project measured
the model as a reviewer (2026-11-30 and 2026-12-08,
[PRB-600 results](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one)). It does
not mean recommended; read [Choosing a decision model](#choosing-a-decision-model) for how the
results differ. Baseten's `baseten/elephant-1` and `baseten/joey-1` are unbenchmarked on
OpenRouter.

Any other OpenRouter decision model works at your discretion. The plugin accepts it and shows a
config notice that the model has not been benchmarked as a reviewer.

- Routing suffixes such as `:free` and `:nitro` work on listed models, for example
  `openrouter/typesafe/jev-1.14:nitro`.
- New models reach the list through a weekly pull request and arrive as unbenchmarked. Releases of
  the `typesafe/jev-<n>` and `liquid/d1…` families work before that pull request lands. Later
  Liquid families (`liquid/d2…`) work the same way.
- Four models are known to be incompatible with the reviewer's request: `respan/span-01`,
  `respan/span-01-lite`, `scaledown/classify-1` and `cloudflare/clairic`, which OpenRouter serves
  only as an extraction model. Every review with them fails, and the config notice says so.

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
  "systemOneSupportingConfidenceThreshold": 0.3,
  "systemOneScopeAlignmentThreshold": 0.5,
  "systemOneIncompleteEvidenceConfidenceThreshold": 0.7,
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

Three gates apply to an `allow`, each with its own key and a `0` to `1` range:

- `systemOneSupportingConfidenceThreshold` (default `0.3`): the weakest confidence among the
  five supporting classifications; below it, an `allow` is restricted.
- `systemOneScopeAlignmentThreshold` (default `0.5`): the intent-scope signal
  (`withinIntentScope` in the audit's System One scores); below it, an `allow` is restricted.
- `systemOneIncompleteEvidenceConfidenceThreshold` (default `0.7`): when System One rates the
  evidence incomplete, the outcome confidence must reach it.

Project configuration may raise these gates but cannot lower a trusted value.

`systemOneReasoningThreshold` controls how much traffic explicit System One escalations send to the
secondary reviewer in `standard` mode. Raising it sends fewer cases to the reasoning reviewer.
Project configuration may raise this value but cannot lower a trusted threshold. Under
`reasoning-first` it is ignored: every System One escalation goes to the reasoning reviewer.

Audit records include System One's own scores; see [System One scores](CONFIGURATION.md#system-one-scores).

### Adding your own System One provider

To use a System One model served by your own provider, such as an LLM gateway, add
`systemOneProvider` to the global file and point `model` at it:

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

List the System One models in `modelIDs`; without it, every model on the provider is treated as a
System One decision model. Other models on that provider stay usable as `escalationReviewer`. The
built-in providers above keep priority. The setting is read from the global file only, and the
fields are listed under
[Generic System One provider](CONFIGURATION.md#generic-system-one-provider). Requests to it are
enabled: the URL comes from `baseURL` and the key from the variable `apiKeyEnv` names. Reading them
from the global OpenCode provider config arrives in a following change.

For a gateway that serves a System One model next to other models, list only the System One model
in `modelIDs` and use another model on the same provider as the escalation reviewer:

```jsonc
{
  "model": "my-gateway/system-one",
  "escalationReviewer": {
    "model": "my-gateway/reasoning-model",
    "variant": "medium",
  },
  "systemOneProvider": {
    "providerID": "my-gateway",
    "modelIDs": ["system-one"],
    "baseURL": "https://llm-gateway.example.com",
    "apiKeyEnv": "MY_GATEWAY_API_KEY",
  },
}
```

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
