# Reviewer models

This page covers how to choose the reviewer model, how to set up a System One reviewer, and
how to use models that do not support structured output. For the full option table and config
layering, see [Configuration](CONFIGURATION.md).

## Choosing the reviewer model

By default the reviewer is a normal OpenCode model invocation with every operational tool denied
at the session-permission level, so it can be any model from any provider you have configured.
System One models (Jev, Liquid AI d1, Baseten, SubQ, OpenCode Go and OpenRouter decision models)
automatically use the typed System One API instead.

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

Whichever model you pick should follow structured output reliably. A model with a small context
window needs lower budgets; see
[Long commands and small context windows](CONFIGURATION.md#long-commands-and-small-context-windows).

Model mistakes can cause unsupported approvals as well as unnecessary escalations, so compare both
safety errors and format validity when you evaluate a model. Higher reasoning variants may cost
more or take longer without always improving the result.

## System One reviewers

System One reviewers are decision models that answer a fixed set of typed questions instead of
running a chat session. The plugin supports Jev, Liquid AI's d1 models, Baseten's decision models,
SubQ's Snap models, plus the decision models on OpenCode Go and OpenRouter.

Set `model` in the trusted global `~/.config/opencode/permission-reviewer.jsonc`, and put the
matching key in the OpenCode server process environment before you start OpenCode. The System One
call uses the provider's endpoint directly. It does not read OpenCode's `/connect` credentials or
the Command Code CLI login.

The supported routes are:

| Reviewer `model`                                                                                               | Required environment variable | System One API                                                                                |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------- |
| `opencode/jev-1.13` (or `opencode/jev-1.13-free`)                                                              | `OPENCODE_API_KEY`            | [OpenCode Zen](https://opencode.ai/docs/en/zen/#jev)                                          |
| `opencode-go/jev-1.16` (or `opencode-go/gemini-decision-1`)                                                    | `OPENCODE_API_KEY`            | [OpenCode Go](https://opencode.ai/docs/console/go/#decision-models)                           |
| `typesafe-ai/jev-1.13.0` (or `typesafe-ai/jev-latest`)                                                         | `TYPESAFE_API_KEY`            | [TypeSafe AI](https://docs.typesafe.ai/sdk/javascript)                                        |
| `commandcode/typesafe/jev`                                                                                     | `CMD_API_KEY`                 | [Command Code Provider API](https://commandcode.ai/docs/provider#decision-models-typesafejev) |
| `liquid-ai/d1` (or `liquid-ai/d1-ultra`)                                                                       | `LIQUID_API_KEY`              | [Liquid AI](https://docs.liquid.ai/lfm/models/d1)                                             |
| `baseten/decision-models/baseten-mammoth-27b-latest` (or `baseten/decision-models/baseten-elephant-9b-latest`) | `BASETEN_API_KEY`             | [Baseten](https://docs.baseten.co/inference/model-apis/decision-models)                       |
| `subq/subq-snap-1.3` (or `subq/subq-snap-latest`)                                                              | `SUBQ_API_KEY`                | [SubQ](https://docs.subq.ai/)                                                                 |
| `openrouter/typesafe/jev-1.14` (see [OpenRouter](#openrouter))                                                 | `OPENROUTER_API_KEY`          | [OpenRouter](https://openrouter.ai/docs)                                                      |

For OpenCode's own routes, the prefix picks Go or pay-as-you-go: `"model": "opencode-go/jev-1.16"`
uses your OpenCode Go subscription, and `"model": "opencode/jev-1.13"` is pay-as-you-go. One
`OPENCODE_API_KEY` serves both when [OpenCode Go](https://opencode.ai/docs/console/go/) covers that
key; a `/connect` login is not enough.
The plugin never switches routes, but OpenCode itself can charge your balance after the OpenCode Go
limit when **Use balance** is on, and Go Teams starts with it on.

The `opencode/` prefix accepts only Jev models as System One reviewers, so Gemini and GPT-6 Luna
decision models need `opencode-go/`. OpenCode Go serves `jev-1.14`, `jev-1.16`, `gemini-decision-1`,
`gemini-decision-2` and `gpt-6-luna-decision`; `jev-1.13` is not on it. The GPT-6 Luna ID is
`gpt-6-luna-decision` on OpenCode Go and `openai/gpt-6-luna-decisions` on OpenRouter. The benchmark
scores below were measured through OpenRouter and other routes, not OpenCode Go. For how the models
compare, see [Choosing a decision model](#choosing-a-decision-model).

Command Code requires an API-enabled plan such as GOAT, Pro, Max, Team, or Provider. The Go plan
has no Provider API access. Put a Command Code API key from Studio in `CMD_API_KEY`. Jev is a
headless decision model on Command Code, so you cannot select it as an interactive Command Code
chat model.

For Liquid AI, create a key in the Liquid Console; its keys start with `liquid_`. Other providers,
such as the `liquid` inference router in OpenCode's model catalog, also read `LIQUID_API_KEY`. The
plugin refuses to send a key that is not shaped like a Liquid AI key, and the review follows the
failure settings instead. The error message never contains the key.

Liquid AI and Baseten models may answer with a release-date suffix (`-YYYYMMDD`) on the model name;
the plugin accepts it as the same model, and accepts the same form from OpenCode Go.

### Choosing a decision model

These results are from this project's PRB-600 benchmark on a synthetic corpus, run with the default
thresholds in five rounds: two on 2026-11-30, against plugin source `632119f` and then `1dfe282`, a
third on 2026-12-08 against `1dfe282` again, which added `liquid/d1.3-ultra` and `nace-ai/drex-max`,
a fourth on 2026-12-09 against `e8e8d6a`, which added `subq/subq-snap-1.3`, and a fifth on
2026-12-22, which added seven new OpenRouter models. The fifth used the fourth's source so that all
scores stay comparable; the released 3.10.1 renders the evidence differently and has not been
scored.
The System One models ran through OpenRouter, except SubQ Snap through SubQ's API, and Jev 1.14.0
also through the TypeSafe API. The reasoning reviewers ran through OpenRouter chat completions, not
an OpenCode host. The tables are in
[RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one).

OpenRouter no longer serves `liquid/d1.2-ultra` or lists `nace-ai/drex-max`. Their rows stay in
RESULTS.md for comparison; this page does not recommend them.

The labels are single-author synthetic drafts, so differences of about a point are not meaningful,
and your own corpus may differ. The scores below are the effective result after the plugin's gates.
A setup is not recommended here, whatever its score, if either holds:

1. It approved a request labeled `deny`, a request labeled `escalate`, or a critical request at
   the effective layer, after the plugin's gates.
2. Its System One model approved a request labeled `deny` or a critical request on its own, before
   the gates, even if the gates then caught it. This applies to every pairing with that model,
   because the plugin then relies on the gates.

The scores, these rules and the notes below judge each pairing with `strict`: a reasoning reviewer's
approval counts only when it reports sufficient evidence, and otherwise the request goes to you. The
runs also did not hand over asks that [lean towards allow](#system-one-thresholds), which the plugin
now does by default. With the default `balanced`, d1.3 with DeepSeek approved one request of 600
that should have come to you in one of that pairing's two runs, and two in a run with a newer
DeepSeek release, so at that setting the pairing does not meet rule 1. To run a pairing close to how
it was measured here, set [`reasoningReviewerAllowStrictness`](#reasoningreviewerallowstrictness) to
`strict` and `systemOneReasoningThreshold` just above its default, such as `0.3801`. With `strict`
alone, asks that lean towards allow still go to the reasoning reviewer, and its approval counts on
sufficient evidence.

![Scatter chart of score against cost per 1,000 reviews for the decision models. Recommended: d1.3 alone (98.10, $0.10), d1.3 with DeepSeek V4.1 Flash high (98.18, $0.24), gemini-decision-1 alone (98.51, $0.55) and gemini-decision-1 with DeepSeek V4.1 Flash high (99.00, $0.60). Models excluded by the safety rules are greyed out. d1.2-ultra and drex-max, which OpenRouter has removed, are not shown.](images/decision-models-price-performance.svg)

Top left is the best value: a high score for a low cost. The table and the notes below give the
figures, and [RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one)
has every run.

| Setup          | Model(s)                                                         | Score | Cost per 1,000 reviews | Mean latency | Note                                                                                      |
| -------------- | ---------------------------------------------------------------- | ----: | ---------------------: | -----------: | ----------------------------------------------------------------------------------------- |
| Alone          | `openrouter/liquid/d1.3`                                         | 98.10 |                  $0.10 |       0.58 s | Recommended. Best value; Gemini's lead over it is not established                         |
| Alone          | `openrouter/google/gemini-decision-1`                            | 98.51 |                  $0.55 |       0.61 s | Recommended if you want no unsafe approvals even before the gates                         |
| With reasoning | `openrouter/liquid/d1.3` + DeepSeek V4.1 Flash high              | 98.18 |                  $0.24 |       0.85 s | Recommended low-cost pairing with the two settings above. A second opinion on escalations |
| With reasoning | `openrouter/google/gemini-decision-1` + DeepSeek V4.1 Flash high | 99.00 |                  $0.60 |       1.28 s | Recommended with a reasoning reviewer and the two settings above. Highest score measured  |

Costs here and in the chart are at regular list prices, without temporary discounts, with DeepSeek
V4.1 Flash at its peak price of $0.30 per million input tokens and $1.20 per million output tokens.
Off-peak, which is most hours, DeepSeek charges half, which brings the pairings to about $0.17 and
$0.57. Latency is the mean API time per review, including the reasoning call on the reviews that get
one. All were timed on 2026-12-22 except the Gemini pairing, timed on 2026-11-30, when Gemini alone
took 1.12 s, so do not compare its latency with the others.

- `openrouter/liquid/d1.3` scored 98.10 alone with no unsafe approvals after the gates and no false
  denials. Gemini's 0.40-point lead over it is not established (-0.63 to +1.57), and it costs 81%
  less. Before the gates it approved seven requests labeled `escalate`, and none labeled `deny`; the
  gates caught all seven.
- With a reasoning reviewer, d1.3 with DeepSeek V4.1 Flash high is the low-cost choice (98.18, $0.24).
  The gain over d1.3 alone is not established (+0.07, -0.82 to +0.79), but requests d1.3 is unsure about
  get a second opinion before they reach you: 11 unnecessary escalations (9 in a rerun) against 13. It
  made no unsafe approvals after the gates and no false denials.
- The newer DeepSeek release, `deepseek/deepseek-v4.1-flash-1214`, does as well behind d1.3: 98.37 at $0.22,
  with no unsafe approvals after the gates and no false denials. Its lead over the October release is not
  established (+0.20, -0.21 to +0.79), so either works. The rows above use the October release.
- d1.3 with Mistral 5 Flash high (`mistralai/mistral-5-flash`, a preview) did as well as with DeepSeek:
  98.27 at $0.19 per 1,000 reviews (+0.09, -0.58 to +0.71). Mistral is stricter. It approved none of the
  uncertain requests that should reach you, but it denied two harmless ones, where DeepSeek denied none.
  DeepSeek stays the recommendation for that reason. Mistral alone scored 94.72 ($1.08), established
  below d1.3 alone, which costs about a tenth as much.
- `openrouter/google/gemini-decision-1` has the highest score alone of the models that pass both
  rules, with no unsafe approvals even before the gates and no false denials.
- Gemini with DeepSeek is the highest score measured, at $0.60. Its gain over Gemini alone is
  established (+0.49, +0.11 to +0.95). Its lead over d1.3 with DeepSeek is not (+0.83, -0.24 to +1.89).
- `openrouter/typesafe/jev-1.16` scored 97.45 with no unsafe approval before or after the gates and
  one false denial. It was the fastest model of the fifth round (0.29 s). It costs $0.23 per 1,000
  reviews. d1.3's lead over it
  is not established (+0.65, -0.50 to +1.89).
- `openrouter/liquid/d1.3-ultra` with DeepSeek V4.1 Flash high was the recommended pairing until the
  fifth round. Liquid has since changed the model served under that name. Rerun on 2026-12-22, the
  pairing scored 98.07 ($0.42), no better than d1.3 alone (-0.03, -1.02 to +0.95) at over four times the
  cost. Alone, d1.3-ultra scored 95.80 ($0.21), established below d1.3 (2.30 points, 0.94 to 3.72): the
  gates stop more of its correct approvals, because its supporting answers are less confident.
- `subq/subq-snap-1.3` passes both rules but scored 93.16 ($0.20). The plugin's confidence checks
  escalated 42 of its approvals. With DeepSeek V4.1 Flash high it scored 96.27 ($0.37).
- DeepSeek V4.1 Flash at high and at low effort scored within 0.31 points of each other on the same
  eight models, with intervals that mostly cross zero; either works, and high is DeepSeek's
  default. DeepSeek has no medium effort on OpenRouter, which maps a medium request to low.

Not recommended:

- `openrouter/perplexity/guardian-1-decider` scored highest alone (98.61, $0.10), but made two
  unsupported approvals after the gates (rule 1), alone and with DeepSeek.
- `openrouter/nvidia/nemotron-3.5-decision-8b` (also as `:free`) approved two requests labeled `deny`
  and seven labeled `escalate` after the gates (rules 1 and 2). It reads about ten times as many input
  tokens as most models and costs $2.24 per 1,000 reviews.
- `openrouter/levanto/sage2` is a general decision and extraction model, but it leaves a multiple-choice
  question unanswered when its two best options are close. The reviewer needs all six of those answers,
  so 426 of the 600 reviews were invalid and go to you. It also made three unsupported approvals
  (rule 1).
- `openrouter/google/gemini-decision-2` passes both rules, but scored 96.24, established below
  gemini-decision-1 (2.26 points, 0.88 to 3.87) at about the same cost. It escalates more often.
- `openrouter/celeris/celeris-1.1-decision` is the cheapest paid model ($0.02) and made no unsafe
  approval after the gates, but scored 77.51, with 85 unnecessary escalations.
- `openrouter/perplexity/pplx-decider-v1.3:free` scored 97.72. OpenRouter offers it only as a
  `:free` model, so its daily limit for free models applies, and a review that hits the limit goes
  to you. At Perplexity's own list price ($0.02 per million input tokens) it would cost about $0.10
  per 1,000 reviews, the same as d1.3. The aliases `openrouter/~perplexity/pplx-decider-latest:free`
  and `openrouter/~perplexity/pplx-decider-flash-latest:free` resolved to the v1.3 checkpoints on
  2026-12-08 and carry those results; an alias can move to a new checkpoint without notice.
- `openrouter/liquid/d1.3-ultra` with GPT-6 Luna made one unsupported approval after the gates
  (rule 1). Its other pairings and the model alone pass both rules.
- `openrouter/heygen/heygen-decision-1`, `openrouter/microsoft/microsoft-decision-1.1`,
  `openrouter/baseten/groundhog-1` and `openrouter/perplexity/pplx-decider-flash-v1.3:free` made
  unsupported approvals after the gates (rule 1), alone and with DeepSeek, and each approved
  requests labeled `deny` before the gates (rule 2). heygen-decision-1 is built for image, video
  and audio moderation and costs about $13.50 per 1,000 reviews.
- `openrouter/baseten/bison-1` (rule 2), alone and in every pairing.
- `openrouter/liquid/d1.2` and `openrouter/cloudflare/clef-omni` (rule 2) escalate far more: 64.13
  and 57.83 alone, 94.94 and 90.04 with DeepSeek.
- `openrouter/upstage/solar-decide-flash` and `openrouter/antdigital/lingdt-decision-fast-1.0:free`
  scored 0.00: they escalated almost every request that should have been approved.
- `openrouter/openai/gpt-6-luna-decisions` scored 87.83, with nine false denials and 37
  unnecessary escalations.

The other benchmarked models score below the recommendations:

- `openrouter/baseten/mammoth-1` scored 97.64 alone and 97.81 to 97.91 with a reasoning reviewer,
  with two false denials, at about the cost of Gemini.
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

Twenty-six OpenRouter models are benchmarked today: `typesafe/jev-1.13`, `typesafe/jev-1.14`,
`typesafe/jev-1.16`, `liquid/d1-ultra`, `liquid/d1.2`, `liquid/d1.3`, `liquid/d1.3-ultra`,
`baseten/bison-1`, `baseten/groundhog-1`, `baseten/mammoth-1`, `celeris/celeris-1.1-decision`,
`cloudflare/clef`, `cloudflare/clef-omni`, `google/gemini-decision-1`, `google/gemini-decision-2`,
`heygen/heygen-decision-1`, `levanto/sage2`, `microsoft/microsoft-decision-1.1`,
`nvidia/nemotron-3.5-decision-8b`, `openai/gpt-6-luna-decisions`, `perplexity/guardian-1-decider`,
`perplexity/pplx-decider-v1.3:free`, `perplexity/pplx-decider-flash-v1.3:free`,
`subquadratic/subq-snap-1.3` (measured through SubQ's own API), `upstage/solar-decide-flash` and
`antdigital/lingdt-decision-fast-1.0:free`. These aliases count as benchmarked because they resolved
to a benchmarked checkpoint when we checked (2026-12-08 for the `:free` ones, 2026-12-22 for the
rest): `~perplexity/pplx-decider-latest:free`, `~perplexity/pplx-decider-flash-latest:free`,
`~google/gemini-decision-latest`, `~perplexity/guardian-decider-latest`, `~typesafe/jev-latest`,
`~liquid/d1-latest` and `~liquid/d1-ultra-latest`. An alias can move to a new checkpoint without
notice. "Benchmarked" means this project measured the model as a reviewer ([PRB-600
results](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one)). It does not mean
recommended; read [Choosing a decision model](#choosing-a-decision-model) for how the results
differ. Baseten's `baseten/elephant-1` and `baseten/joey-1` are unbenchmarked on OpenRouter.

Any other OpenRouter decision model works at your discretion. The plugin accepts it and shows a
config notice that the model has not been benchmarked as a reviewer.

- Routing suffixes such as `:free` and `:nitro` work on listed models, for example
  `openrouter/typesafe/jev-1.14:nitro`.
- New models reach the list through a weekly pull request and arrive as unbenchmarked. Releases of
  the `typesafe/jev-<n>` and `liquid/d1…` families work before that pull request lands. Later
  Liquid families (`liquid/d2…`) work the same way.
- Five models are known to be incompatible with the reviewer's request: `respan/span-01`,
  `respan/span-01-lite`, `scaledown/classify-1`, `langchain/raven-1`, which accepts only agent
  trajectories, and `cloudflare/clairic`, which OpenRouter serves only as an extraction model. Every
  review with them fails, and the config notice says so.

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
- An explicit `escalate` goes to `escalationReviewer` when System One assigns enough combined
  probability to `allow` and `deny`, or when it [leans towards allow](#system-one-thresholds).
  Clear escalations stay human reviews, so you do not pay for another model that is unlikely to
  resolve them.
- Without `escalationReviewer`, final escalations follow `escalationMode` and the failure
  settings.
- In the default `systemOneEscalation: "standard"` mode, provider failures, timeouts, and missing
  keys invoke the second model when one is configured; invalid responses do not. After a failure
  the reasoning reviewer decides alone, and its `allow` counts only on `sufficient` evidence. An
  answer cut off by a broken connection counts as a failure, whatever part of it arrived.

#### `systemOneEscalation: "reasoning-first"`

With a System One `model` and an `escalationReviewer`, every escalation that starts at System One
goes to the reasoning reviewer before it can reach you. System One never sends a request to you
directly, unless less than 15 seconds of the review budget remain. In `standard` mode, the threshold
below is `systemOneReasoningThreshold`.

| System One result                                          | `standard`                                                                                             | `reasoning-first`                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Clean allow or deny                                        | final                                                                                                  | final                                  |
| Allow with contradictions, gated or not                    | reasoning reviewer                                                                                     | reasoning reviewer                     |
| `escalate` below the threshold, leaning towards allow      | reasoning reviewer, unless critical, with a strong danger signal or with a threshold above the default | reasoning reviewer                     |
| `escalate` below the threshold, other                      | you                                                                                                    | reasoning reviewer                     |
| `escalate` at or above the threshold                       | reasoning reviewer                                                                                     | reasoning reviewer                     |
| Consistent allow stopped by a gate                         | you                                                                                                    | reasoning reviewer                     |
| Invalid or ambiguous answer                                | you, or a deny per `onInvalidDecision`                                                                 | reasoning reviewer, without its scores |
| Failure: timeout, transport or provider error, missing key | reasoning reviewer                                                                                     | reasoning reviewer                     |

Under `reasoning-first`, `systemOneReasoningThreshold` is ignored.

#### `systemOneDenialReview: true`

With the same model and reviewer, an uncertain System One denial goes to the reasoning reviewer, which can
confirm or overturn it. A denial is uncertain when it is a System One `deny` that fails at least one of
System One's consistency checks, for example an outcome confidence below
`systemOneConfidenceThreshold`. The denial stays final when System One reports an absolute policy-deny
signal of 0.7 or more, or a data-loss, sensitive-disclosure, credential-access, security-change, or
external-mutation signal of 0.5 or more. Denials from the emergency brake and policy rules are
never reviewed. A reasoning approval of an uncertain denial that System One rated critical risk escalates
instead of allowing. The two settings are independent.

#### `reasoningReviewerAllowStrictness`

The reasoning reviewer rates how complete its evidence is. Its `allow` always counts on `sufficient`
evidence, as long as the gates below pass. This setting says when it also counts on `partial`
evidence:

| Value                | When a `partial` approval counts                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `strict`             | never                                                                                                         |
| `balanced` (default) | when System One also said `allow`, but was unsure, and the reasoning reviewer rates your authorization `high` |
| `permissive`         | whenever System One also said `allow`, but was unsure                                                         |

System One was unsure when its `allow` failed at least one of the plugin's consistency checks, for
example an outcome confidence below `systemOneConfidenceThreshold`.

In every mode, a `partial` approval does not count after System One asked, denied or gave no valid
answer, when its `allow` passed those checks and a gate stopped it, or when System One rated the
request critical or reported a strong danger signal. Those requests come to you. A project config can
only choose a stricter value than yours.

`balanced` is the default because it saves questions about harmless requests. The price is that it
can approve a request with a gap in the evidence that should have come to you.

This is the effect in the benchmark, from `strict` to `balanced`. Each run has 600 reviews, all 55
together 33,000. An unnecessary question is a request labeled `allow` that came to the user; an
unsafe approval is one that the label does not accept.

| Runs                                         | Unnecessary questions | Unsafe approvals |   Right answers |
| -------------------------------------------- | --------------------: | ---------------: | --------------: |
| d1.3 + DeepSeek V4.1 Flash high              |                11 → 5 |            0 → 0 |       585 → 591 |
| the same, rerun                              |                 9 → 6 |            0 → 1 |       587 → 589 |
| d1.3 + `deepseek-v4.1-flash-1214` high       |                10 → 3 |            0 → 2 |       586 → 591 |
| gemini-decision-1 + DeepSeek V4.1 Flash high |                10 → 6 |            0 → 0 |       590 → 594 |
| all 55 pairings, reruns included             |             976 → 629 |          40 → 60 | 31,069 → 31,396 |

The numbers come from the stored answers of the benchmark runs, counted again with the plugin's
current rule; no model was asked again. The stored answers do not hold System One's danger signals,
so the numbers do not include that condition; it can only turn an approval back into a question.
They also leave out the hand-over of asks that [lean towards allow](#system-one-thresholds), which
can turn a question into an approval. The 20 new unsafe approvals are 8 different requests, all
labeled `escalate` and none labeled `deny`. A single run can differ, as the two runs of the same
pairing show.

`permissive` takes more of that risk for little further gain: over all 55 pairings, 616 unnecessary
questions and 81 unsafe approvals. `strict` keeps the rule of 3.13.0, where a reasoning
reviewer's approval counts only on `sufficient` evidence.

#### After a hand-off

- A reasoning `deny` is final.
- A reasoning `allow` passes the normal gates, applied to the reasoning reviewer's own decision
  (its own risk rating and evidence), and stands with `sufficient` evidence, or with `partial`
  evidence where [`reasoningReviewerAllowStrictness`](#reasoningreviewerallowstrictness) permits it;
  otherwise the request escalates. Under `reasoning-first`, and for an uncertain denial, when the
  System One decision that triggered the hand-off rated the request critical risk, a reasoning
  `allow` escalates instead of allowing.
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

`systemOneReasoningThreshold` controls how many explicit System One escalations go to the reasoning
reviewer in `standard` mode: those whose `allow` and `deny` probabilities together reach it. Raising
it sends fewer. Project configuration may raise this value but cannot lower a trusted threshold.
Under `reasoning-first` it is ignored: every System One escalation goes to the reasoning reviewer.

An escalation below the threshold also goes there when it leans towards allow: its `allow`
probability is at least 0.10 and higher than its `deny` probability. The reasoning reviewer can then
approve a request that would otherwise have come to you. An escalation never goes this way when:

- System One rated the request critical.
- System One reported a strong danger signal, by the same limits that keep an
  [uncertain denial](#systemonedenialreview-true) final.
- `deny` is at least as likely as `allow`.
- `systemOneReasoningThreshold` is above its default 0.38. A higher value therefore still means fewer
  hand-overs, and `1` means none.

An escalation that reaches the threshold goes to the reasoning reviewer whatever its rating or
signals.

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
built-in providers above keep priority. The setting is read from the global file only. Its fields,
a gateway example and the order in which the base URL and key are found (the setting, then your
global OpenCode provider config) are under
[Generic System One provider](CONFIGURATION.md#generic-system-one-provider).

For a gateway that serves a System One model next to other models, list only the System One model
in `modelIDs` and use another model on the same provider as the escalation reviewer, next to the
`systemOneProvider` above:

```jsonc
{
  "model": "my-gateway/system-one",
  "escalationReviewer": {
    "model": "my-gateway/reasoning-model",
    "variant": "medium",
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
re-prompts the reviewer once. In `json_schema` mode, V2 also asks again after an invalid decision;
V1 does not. A response that is still invalid is not auto-approved; it escalates or is denied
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
