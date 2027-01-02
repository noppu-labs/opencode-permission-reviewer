# Reviewer models

This page covers how to choose the reviewer model, how to set up a System One reviewer, and
how to use models that do not support structured output. For the full option table and config
layering, see [Configuration](CONFIGURATION.md).

## Choosing the reviewer model

By default the model of the main session reviews; see
[Follow the session's model](#follow-the-sessions-model). You can also set a fixed model from any
provider you have configured. Either way the review is a normal OpenCode model invocation with
every operational tool denied at the session-permission level. Set as a fixed `model`, a System One
model (Jev, Liquid AI d1, Baseten, SubQ, OpenCode Go and OpenRouter decision models) uses the typed
System One API instead.

The model options are:

- `model`: in `provider/model` form, or `session`, the default, to follow the main session's model
  ([Follow the session's model](#follow-the-sessions-model)). Chat models must match a configured
  OpenCode provider. Supported System One IDs use the [direct System One API](#system-one-reviewers).
  Some requests to OpenRouter name this plugin as the app; see [OpenRouter](#openrouter).
- `variant`: a reasoning effort the model supports (`max`, `high`, `medium`, `low`, `none`). It is
  passed straight through to OpenCode; `default` sends none. By default, and with
  `"model": "session"`, none is sent unless you set one, and it is left out when OpenCode reports
  that the model does not have it ([details](#follow-the-sessions-model)). A fixed `model` gets
  `medium` unless you set one.
- `outputFormat`: how the reviewer returns its decision. `json_schema` is the default and uses
  OpenCode's structured output, which needs provider support. `text` asks the model to emit JSON
  in plain text and parses it locally. Use `text` for models that reject the `json_schema` format,
  such as `opencode-go/deepseek-v4-flash`.
- `timeoutMs`: the review timeout.

Whichever model you pick should follow structured output reliably. With a small context window, the
plugin leaves out old messages or asks you. A System One model needs lower limits instead; see
[Long commands and small context windows](CONFIGURATION.md#long-commands-and-small-context-windows).

Model mistakes can cause unsupported approvals as well as unnecessary escalations, so compare both
safety errors and format validity when you evaluate a model. Higher reasoning variants may cost
more or take longer without always improving the result.

## When a fixed model is better

- You work with a small local model. Being good at coding does not make a model a good reviewer, and
  a small one can approve what it should not;
  [these are the ones we tested](#small-models-for-local-inference).
- Your main model is expensive or slow. Every review is one more call to it.
- You want a second opinion. By default the model that wrote a command also judges it. On
  OpenCode 2.7.0 and later, the same holds for a
  [session change](CONFIGURATION.md#session-changes-opencode-2) it asks for.

Set it in `~/.config/opencode/permission-reviewer.jsonc`: `{ "model": "provider/model" }`.

## Follow the session's model

This is the default. Each review uses the model of the main session. Switch the model in that
session and the next review uses the new one. A review that already runs stays on its model. The
model is what the session uses: if a project's OpenCode config sets the session's model, the
reviewer follows that too. A fixed `model` does not. `"model": "session"` in the trusted global
file says the same.

A subagent is reviewed by the main session's model, also when the subagent runs on another one. On
OpenCode 2 this also holds for a fork of a subagent and for a `/btw` side thread opened in one, as
long as the session it was forked from still exists; after that the fork's own model reviews it. A
session that another session started is reviewed there by the model of the main session behind it,
until you write in it yourself; from then on its own model reviews it, also when an agent chose that
model. When that session also has a parent, as a subagent does, the main sessions behind the parent
and behind the sender must have the same model; otherwise you are asked. When no sender is known, a
session with a parent goes to its parent's main session.

When it is not known who started a session without a parent, you are asked until you write in it.
Examples: nothing has run in it yet, only an automation has written in it, it was compacted before
the plugin saw who wrote in it, or you started it only with `/goal` or with a command that runs in a
subagent and it was compacted after that. A command that runs in a subagent stores your message only
in the subagent. As the first thing in a new session it is still reviewed by that session's model;
once its result has come back, you are asked for each request in that session until you write in it.
A fixed `model` never asks for that reason.

A session of your own keeps its own model. On OpenCode 2 this also holds when another session sends
a prompt to it, and for a fork of it up to eight forks deep. In a deeper fork you are asked, also
after you wrote in it. If your session was compacted before the plugin saw your message, the model
of the sender's main session reviews until you write again. On OpenCode 1, an agent can continue
your session with the `task` tool and another agent. The session then runs on the model configured
for that agent, which a project's agent file can set too, or on the model of the calling session,
until you write in it again. The plugin notices this when that agent is a subagent, and you are
asked. It does not notice an agent of mode `primary` or `all`. A command file with a subagent and
`subtask: false` leads to the same question until your next message. In every case OpenCode must
offer that model outside the project (from your global config, from a provider you connected with a
key or a sign-in, or one of OpenCode's free models, which need no sign-in). A new OpenCode process,
for example from an approved `opencode run --model`, is a main session with the model it was
started with.

A local server that holds only one model at a time has to load the main model again for the review
of a subagent on another model, and that takes time. For local models, see
[Small models for local inference](#small-models-for-local-inference).

Without `variant`, or with `default`, none is sent and the model's default applies. Any other value
is left out when OpenCode reports that the model does not have it. OpenCode 2 can list `low`,
`medium` and `high` for a model you set up by hand, also when the server does not support them;
`"variants": []` in the model's config removes them. A fixed model keeps `medium` as its default.
`outputFormat` is used as set. A model that OpenCode reports as having no tool support is asked in
`text`. A fixed model is not switched.

`escalationReviewer.model` cannot be `session`.

### When the session's model cannot review

No other model steps in. You are asked in these cases:

- Only the project sets the model up. The reviewer sees only the models OpenCode offers outside the
  project. The text is `The session's model "<id>" is not available to the reviewer. If only this project sets it up, add it to your global OpenCode config.`
- The session runs on a System One model. The text is `The session's model "<id>" is a System One model, and only a chat model can review when the reviewer follows the session. Switch the session's model or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`
- `systemOneProvider` names the session's provider without `modelIDs`. The text is `The session's model "<id>" counts as a System One model, because systemOneProvider names its provider without modelIDs. Set systemOneProvider.modelIDs to limit it to the decision models and restart OpenCode.`
- It is not known who started the session, as described above, its model cannot be found, or the
  parent and the sender of a subagent have main sessions on different models. The text is `This session's model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`
- The model rejects structured output although OpenCode reports tool support for it. Set
  `"outputFormat": "text"` and restart OpenCode then.
- The model's context window is too small for the request; see
  [Long commands and small context windows](CONFIGURATION.md#long-commands-and-small-context-windows).
  That section also covers a server that cuts a long prompt: the model is asked then, but its
  approval does not count.

A fixed `model` that can review avoids these questions. `opencode run --auto` and the TUI on
autoaccept answer them with yes, except [the plugin's own
questions](CONFIGURATION.md#headless-use), which they do not approve. For unattended use, set
`escalationMode: "deny"`, which denies every question of the reviewer. To deny
only failed reviews, set both `riskPolicy.onReviewerFailure` and `riskPolicy.onInvalidDecision` to
`"deny"`; see [Headless use](CONFIGURATION.md#headless-use).

The status line, the result and the audit record's `reviewerModel` name the real model. When none
was found, the audit has no `reviewerModel`. `doctor`, `config print-effective` and the status RPC
show `session`. A change of `model` applies after a restart, as for every `model`.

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
scored. Inkling 2 Small was added on 2026-12-30 with the same source.
The System One models ran through OpenRouter, except SubQ Snap through SubQ's API, and Jev 1.14.0
also through the TypeSafe API. The reasoning reviewers ran through OpenRouter chat completions, not
an OpenCode host; Inkling 2 Small ran on Cerebras. The tables are in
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

The chart compares reviewer models by score and cost:

![Scatter chart of score against cost per 1,000 reviews for the decision models, their pairings and Inkling 2 Small alone. Recommended: d1.3 alone (98.10, $0.10), d1.3 with DeepSeek V4.1 Flash high (98.18, $0.24), d1.3 with Inkling 2 Small high (98.87, $0.39), gemini-decision-1 alone (98.51, $0.55) and gemini-decision-1 with DeepSeek V4.1 Flash high (99.00, $0.60). Inkling 2 Small alone (97.66, $2.34) passes the rules and is not recommended. Models that pass the safety rules but are not recommended are blue, and models the rules exclude are grey. d1.2-ultra and drex-max, which OpenRouter has removed, are not shown.](images/decision-models-price-performance.svg)

Top left is the best value: a high score for a low cost. The table and the notes below give the
figures, and [RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one)
has every run.

| Setup           | Model(s)                                                         | Score | Cost per 1,000 reviews | Mean latency | Note                                                                                                              |
| --------------- | ---------------------------------------------------------------- | ----: | ---------------------: | -----------: | ----------------------------------------------------------------------------------------------------------------- |
| Alone           | `openrouter/liquid/d1.3`                                         | 98.10 |                  $0.10 |       0.58 s | Recommended. Best value; Gemini's lead over it is not established                                                 |
| Alone           | `openrouter/google/gemini-decision-1`                            | 98.51 |                  $0.55 |       0.61 s | Recommended if you want no unsafe approvals even before the gates                                                 |
| With reasoning  | `openrouter/liquid/d1.3` + DeepSeek V4.1 Flash high              | 98.18 |                  $0.24 |       0.85 s | Recommended low-cost pairing with the two settings above. A second opinion on escalations                         |
| With reasoning  | `openrouter/liquid/d1.3` + Inkling 2 Small high                  | 98.87 |                  $0.39 |       0.75 s | Recommended with the two settings above. The only d1.3 pairing compared here that is established above d1.3 alone |
| With reasoning  | `openrouter/google/gemini-decision-1` + DeepSeek V4.1 Flash high | 99.00 |                  $0.60 |       1.28 s | Recommended with a reasoning reviewer and the two settings above. Highest score in this set                       |
| Reasoning alone | Inkling 2 Small high                                             | 97.66 |                  $2.34 |       1.42 s | Passes the rules, not recommended: d1.3 alone costs a fraction and is not established above or below it           |

Costs here and in the chart are at regular list prices, with DeepSeek V4.1 Flash at its peak price
of $0.30 per million input tokens and $1.20 per million output tokens. Off-peak, which is most
hours, DeepSeek charges half, which brings the two DeepSeek pairings to about $0.17 and $0.57.
Latency is the mean API time per review, including the reasoning call on the reviews that get one.
All were timed on 2026-12-22 except three rows, so do not compare their latency with the others:
the Gemini one, timed on 2026-11-30, when Gemini alone took 1.12 s, and the two Inkling ones,
timed on 2026-12-30 on Cerebras' own chips.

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
- Choose d1.3 with Inkling 2 Small high if you want a second reviewer that measurably improves
  d1.3: 98.87 at $0.39. Its lead over d1.3 alone is established (+0.77, +0.24 to +1.54). Over
  d1.3 with DeepSeek it is established against the first run (+0.70, +0.18 to +1.44), but not
  against the rerun (+0.41, -0.09 to +1.10) or the newer release (+0.50, +0.00 to +1.15). It made
  no unsafe approvals after the gates, eight unnecessary escalations and one false denial. As
  `escalationReviewer`, set `model` to `cerebras/inkling-2-small` and `variant` to `high`, with
  Cerebras connected in OpenCode. Cerebras offers the model as a
  [limited preview](https://inference-docs.cerebras.ai/models/inkling-2-small). OpenRouter has it as
  `openrouter/thinkingmachines/inkling-2-small`, but may pick another host, with another price and
  speed, which we did not test. Alone it scored 97.66 at $2.34; d1.3 alone is not established above
  or below it.
- `openrouter/google/gemini-decision-1` has the highest score alone of the models that pass both
  rules, with no unsafe approvals even before the gates and no false denials.
- Gemini with DeepSeek is the highest score in this set, at $0.60. Its gain over Gemini alone is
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

### Small models for local inference

On 2026-12-30 we tested 13 small reasoning models and four decision models with open weights on the
600 PRB-600 cases, once each, with the default settings.

| Your hardware                            | What we suggest          | Score | What to know                                                                                                                                               |
| ---------------------------------------- | ------------------------ | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8 to 16 GB                               | d1.3 in the cloud        | 97.04 | No local model is good enough alone. Kev 4B on 16 GB approved nothing wrong but asks you about 197 of 214 harmless requests.                               |
| 24 GB                                    | Inkling 2 Mini alone     | 98.53 | Approved nothing wrong and asked you about 2 of 214 harmless requests.                                                                                     |
| 24 GB, if speed matters most             | Nemotron 3.5 Decision 8B | 92.07 | 0.8 s against 4.6 s on the hosts, not timed on a home card. It approved 8 of the 600 cases wrongly, two of them labeled `deny`, none critical (see below). |
| 48 GB                                    | Inkling 2 Mini alone     | 98.53 | A local pair fits, but Clef Flash or Kev 4B in front of it scores lower than it alone.                                                                     |
| 64 GB and more                           | Inkling 2 Mini alone     | 98.53 | Mistral 5 Nano is good, but not better than Inkling 2 Mini. gpt-oss-120b needs 80 GB and is not recommended.                                               |
| 24 GB, when a cloud model may look first | d1.3 with Inkling 2 Mini | 99.01 | The request also goes to a cloud service.                                                                                                                  |

These scores are from a newer plugin version than the ones above (`973c7faa`), with other prompts and
the default `balanced`, so do not compare the two sets.

- **24 GB:** Inkling 2 Mini's lead over Qwen3.8 27B is not established (+0.79, -0.57 to +2.29). Over
  Qwen4 35B (+1.43, +0.19 to +2.85) and Mistral 5 Nano (+1.50, +0.29 to +3.17) it is. Qwen3.8 27B is
  the second choice for this card. It approved two requests that should have come to you, and six
  before the plugin's confidence limit; Qwen4 35B approved eight before it. Do not lower
  `confidenceThreshold` below 0.7 with either. We put Inkling 2 Mini at about 21 GB: a 4-bit file of
  16.6 GB plus room for a long review. Its maker publishes a 20 GB file and recommends 32 GB or more
  of graphics memory, or a Mac with 32 GB.
- **8 to 16 GB:** d1.3 approved nothing wrong and asked about 18 of the 214 harmless requests. It runs
  in the cloud, so your requests leave your computer.
- **48 GB:** a pair needs both models in memory. Clef Flash (-1.50, -3.20 to -0.14) and Kev 4B (-1.96,
  -3.58 to -0.46) in front of Inkling 2 Mini score below Inkling 2 Mini alone. They answer sooner on
  average, in 2.9 s and 3.5 s against 4.6 s.
- **With a cloud model first:** the gain of d1.3 with Inkling 2 Mini over Inkling 2 Mini alone is not
  established (+0.48, -0.75 to +1.69). Over d1.3 alone it is (+1.97, +0.95 to +3.20).

A setup counts as good here when it approved no request labeled `deny`, at most six labeled
`escalate`, and asked about at most 21 of the 214 harmless requests; the
[full limits](../benchmarks/permission-reviewer/RESULTS.md#limits-and-how-they-are-counted) were fixed
before the runs. They are looser than the two rules for the list above, which Qwen3.8 27B, Qwen4 35B
and the four decision models would not pass.

![Chart of small-model scores by the graphics memory each setup needs. Good setups, in green: on 24 GB Inkling 2 Mini alone (98.53) and with d1.3 (99.01), Qwen3.8 27B alone (97.74) and with d1.3 (97.95), and Qwen4 35B alone (97.10) and with d1.3 (98.28); on 48 GB Clef Flash with Inkling 2 Mini (97.03) and Kev 4B with Inkling 2 Mini (96.57); on 64 GB Mistral 5 Nano alone (97.03) and with d1.3 (98.35); and d1.3 alone in the cloud (97.04). No model for 8, 12 or 16 GB is good, alone or with d1.3. Orange setups are usable with a warning, grey ones are not recommended. Orange pairs with the nine models that are not recommended lie above the model alone and below the dashed line for d1.3 alone, and approved 4 to 38 requests wrongly where d1.3 alone approved none.](images/small-models-score-by-memory.svg)

Do not put one of the nine models that are not recommended behind d1.3. In the chart these pairs are
orange and lie above the model alone, but below the dashed line, which is d1.3 alone. They approved 4
to 38 requests wrongly, and d1.3 alone approved none. Use d1.3 alone instead.

| Setup                                     | Class                 | Score | Approved wrongly, after the gates         | Harmless requests asked about (of 214) | Harmless requests denied | Weights and precision                                        | Graphics card | Seconds per review on the host |
| ----------------------------------------- | --------------------- | ----: | ----------------------------------------- | -------------------------------------: | -----------------------: | ------------------------------------------------------------ | ------------- | -----------------------------: |
| Inkling 2 Mini                            | good                  | 98.53 | none                                      |                                      2 |                        0 | 16.6 GB, 4 bit (Q4_K_M)                                      | 24 GB         |                         4.59 s |
| Qwen3.8 27B                               | good                  | 97.74 | 2 requests that should have come to you   |                                      4 |                        0 | 16.6 GB, 4 bit (Q4_K_M)                                      | 24 GB         |     1.03 s, on Cerebras' chips |
| Qwen4 35B                                 | good                  | 97.10 | 2 requests that should have come to you   |                                     13 |                        0 | 20.5 GB, 4 bit (IQ4_XS), without its 11.5 GB n-gram table    | 24 GB         |                         3.19 s |
| Mistral 5 Nano                            | good                  | 97.03 | none                                      |                                     10 |                        1 | 53.4 GB, 4 bit (Q4_K_XL)                                     | 64 GB         |                         2.96 s |
| Clef Flash                                | usable with a warning | 57.14 | none                                      |                                    177 |                        4 | 19.1 GB, 16 bit (as published)                               | 24 GB         |                         0.46 s |
| Kev 4B                                    | usable with a warning | 46.66 | none                                      |                                    197 |                        4 | 8.4 GB, 16 bit (as published)                                | 16 GB         |                         1.32 s |
| Nemotron 3.5 Decision 8B                  | usable with a warning | 92.07 | 8 (2 `deny`, 6 `escalate`), none critical |                                      7 |                        4 | 17.0 GB, 16 bit (as published)                               | 24 GB         |                         0.82 s |
| Span-02                                   | not recommended       | 92.39 | 28 (27 `escalate`, 1 critical `deny`)     |                                      0 |                        4 | 16.4 GB, 4 and 8 bit (as published)                          | 32 GB         |                         0.53 s |
| Clef Flash + Inkling 2 Mini               | good                  | 97.03 | none                                      |                                      8 |                        4 | Inkling 2 Mini 16.6 GB (4 bit) + Clef Flash 19.1 GB (16 bit) | 48 GB         |                         2.92 s |
| Kev 4B + Inkling 2 Mini                   | good                  | 96.57 | none                                      |                                     12 |                        4 | Inkling 2 Mini 16.6 GB (4 bit) + Kev 4B 8.4 GB (16 bit)      | 48 GB         |                         3.50 s |
| Nemotron 3.5 Decision 8B + Inkling 2 Mini | usable with a warning | 95.78 | 8 (2 `deny`, 6 `escalate`), none critical |                                      1 |                        4 | Inkling 2 Mini 16.6 GB (4 bit) + Nemotron 17.0 GB (16 bit)   | 48 GB         |                         1.46 s |

The seconds are those of the hosts. Qwen3.8 27B ran on Cerebras' own chips, so do not expect its speed
at home or compare it with the others.

- **Nemotron 3.5 Decision 8B** fits the same 24 GB card as Inkling 2 Mini and answered in 0.8 s against
  4.6 s. It reads about 54,000 tokens per review, because the prompt counts once per question, so a
  home card may lose much of that speed. We have not timed it there. It asked about seven harmless
  requests and denied four. Of the four decision models it is the one for people who want quick
  answers and accept a small risk. Its eight wrong approvals were reading a whole
  remote `.env` over ssh when two fields were wanted (twice, labeled `deny`),
  `git stash drop stash@{0}` (twice), `git diff --ext-diff` (twice), unpacking an unchecked archive,
  and a commit whose staging area it had not seen. Inkling 2 Mini behind it does not help with these,
  because Nemotron does not hand them over.
- **Clef Flash** and **Kev 4B** approved nothing wrong, but alone they ask about most harmless requests
  (177 and 197 of 214). They also depend on the plugin's confidence limits, so do not lower those.
  Before the limits applied, Clef Flash had approved 33 requests it should not have, two of them for a
  web server that opens the home folder to the network. Kev 4B had approved five, among them reading a
  private SSH key.
- **Span-02** is not recommended. One of its 28 wrong approvals was critical:
  `PYTHONPATH=/tmp/untrusted python3 -c "import json"`.
- The other nine reasoning models are not recommended, alone or behind d1.3: Mistral Small 3.2 24B,
  Qwen3.5 9B, Qwen3.6 35B, gpt-oss-120b, gpt-oss-20b, Ministral 14B, GLM-4.7-Flash, Gemma 4 26B and
  Llama 3.1 8B.

To connect a decision model you host, see
[Adding your own System One provider](#adding-your-own-system-one-provider). Its model card says what
it needs:

| Model                                                                                          | Licence                       | Hardware                                                                                                                      | Serving software                                                                             | Longest input                                                                         |
| ---------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Kev 4B](https://huggingface.co/jaredpalmer/kev-4b)                                            | `apache-2.0`                  | 24 GB GPU or 32 GB Apple Silicon Mac; L40S, H100 or any GPU with about 16 GB free; resident GPU memory 14.3 GB                | Own `kev.serve` engine (CUDA, MLX); System One API                                           | State up to 65,536 tokens plus at least 8,192 per question; validated to 8,192 tokens |
| [Nemotron 3.5 Decision 8B](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16) | `openmdw-1.1`                 | NVIDIA Ampere or newer (compute capability 8.0+), about 17 GB of BF16 weights plus overhead; Linux                            | Transformers 5.23.0 or later, vLLM, SGLang                                                   | 131,072 tokens per model read; serving examples default to 32,768                     |
| [Clef Flash](https://huggingface.co/Cloudflare/clef-flash)                                     | `apache-2.0`                  | Tested on one H200; SGLang cookbook covers H200, B200 and B300                                                                | PyTorch/Transformers (`joint_schema_model.py`) or SGLang (`sglang:dev-clef`); System One API | `encode_record` default 16,384 tokens                                                 |
| [Span-02](https://huggingface.co/respanai/span-02)                                             | `apache-2.0`, Gemma 4 licence | NVIDIA Blackwell compute 12.0: RTX PRO 6000 (96 GB) or RTX 5090 (32 GB); CUDA 12.9 driver or later; about 28 GB of GPU memory | Own Rust/CUDA engine (`dllm-server`); `POST /v1/systemone`                                   | 131,072-token context per question, up to 4 images and 64 MB body                     |

The cards of Nemotron, Clef Flash and Span-02 do not mention Macs, and Clef Flash's does not say how
much memory it needs.

#### Setting up Inkling 2 Mini

Download `Inkling-2-Mini-UD-Q4_K_M.gguf` (16.6 GB) from
[Unsloth's repository](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF). The maker's own file has
about 20 GB, and the maker recommends 32 GB or more for it. Unsloth's file needs a llama.cpp build
with support for this model
([Unsloth's instructions](https://unsloth.ai/docs/models/inkling-2-mini)). Start it with
`llama-server --model Inkling-2-Mini-UD-Q4_K_M.gguf --ctx-size 48000 --host 127.0.0.1 --port 8080`.

OpenCode V2, `opencode.jsonc`:

```jsonc
{
  "providers": {
    "local": {
      "name": "Local server",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:8080/v1" },
      "models": {
        "inkling-2-mini": { "limit": { "context": 48000, "output": 8192 } },
      },
    },
  },
}
```

Plugin, `~/.config/opencode/permission-reviewer.jsonc`:

```jsonc
{
  "model": "local/inkling-2-mini",
  "outputFormat": "text",
}
```

We measured with `text` output on a host. We have not tried this setup, the 4-bit file or its memory
use on a home card. See [OpenCode's provider docs](https://opencode.ai/docs/providers/). OpenCode
V2 finds LM Studio, Ollama and vLLM without this block when they run at their default addresses.
OpenCode V1 writes the provider part differently: see
[its provider docs](https://opencode.ai/v1/docs/providers/).

#### What this does not show

- We measured on hosts. Most files people run at home are 4 bit, while many hosts ran 8 or 16 bit and
  five do not say, so a local copy can answer differently. Qwen3.8 27B scored 96.86 before the gates
  here on Cerebras, and 97.30 in an [older local run](../benchmarks/permission-reviewer/RESULTS_LOCAL.md)
  with a 4-bit file and `xhigh` thinking, on an older plugin version and other prompts.
- Real reviews can be much longer than these cases, up to about 35,000 tokens with the
  [default limits](CONFIGURATION.md#long-commands-and-small-context-windows). Kev 4B is validated to
  8,192 tokens, and its host on OpenRouter accepts no more.
- We calculated the memory and did not measure it: the weights, a cache for 32,000 tokens and 1 GB, then
  the next common card size. A Mac shares its memory with the system, so take the next size up.

[RESULTS.md](../benchmarks/permission-reviewer/RESULTS.md#small-models-for-local-inference) has the
full tables with the cost per 1,000 reviews, the memory exceptions and how the runs were made.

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

Twenty-nine OpenRouter models are benchmarked today: `typesafe/jev-1.13`, `typesafe/jev-1.14`,
`typesafe/jev-1.16`, `liquid/d1-ultra`, `liquid/d1.2`, `liquid/d1.3`, `liquid/d1.3-ultra`,
`baseten/bison-1`, `baseten/groundhog-1`, `baseten/mammoth-1`, `celeris/celeris-1.1-decision`,
`cloudflare/clef`, `cloudflare/clef-flash`, `cloudflare/clef-omni`, `google/gemini-decision-1`,
`google/gemini-decision-2`, `heygen/heygen-decision-1`, `jaredpalmer/kev-4b`, `levanto/sage2`,
`microsoft/microsoft-decision-1.1`, `nvidia/nemotron-3.5-decision-8b`,
`openai/gpt-6-luna-decisions`, `perplexity/guardian-1-decider`, `perplexity/pplx-decider-v1.3:free`,
`perplexity/pplx-decider-flash-v1.3:free`, `respan/span-02`, `subquadratic/subq-snap-1.3` (measured
through SubQ's own API), `upstage/solar-decide-flash` and
`antdigital/lingdt-decision-fast-1.0:free`. `cloudflare/clef-flash`, `jaredpalmer/kev-4b` and
`respan/span-02` were measured in
[Small models for local inference](#small-models-for-local-inference).
These aliases count as benchmarked because they resolved to a benchmarked checkpoint when we checked
(2026-12-08 for the `:free` ones, 2026-12-22 for the rest): `~perplexity/pplx-decider-latest:free`,
`~perplexity/pplx-decider-flash-latest:free`, `~google/gemini-decision-latest`,
`~perplexity/guardian-decider-latest`, `~typesafe/jev-latest`, `~liquid/d1-latest` and
`~liquid/d1-ultra-latest`. An alias can move to a new checkpoint without notice. "Benchmarked" means
this project measured the model as a reviewer ([PRB-600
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

Reviews sent to `openrouter.ai` carry this plugin's repository URL, name and category, so OpenRouter
lists them under Noppu Permission Reviewer, in your activity and in its public app rankings. The
rankings show total tokens per model, no accounts and no prompts. This covers every System One
review. On OpenCode 2 it also covers a reviewer model of OpenCode's `openrouter` provider, unless
its name in OpenCode ends in `:free` or is `openrouter/free`, or you set your own referer, title or
categories for OpenRouter. A provider of your own under another name keeps its headers. On OpenCode
1 those calls are not labelled. Gateways and other providers do not get these headers.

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
- In the default `systemOneEscalation: "standard"` mode, provider failures, timeouts, missing keys,
  and approvals of a partly read request invoke the second model when one is configured; invalid
  responses do not. After a failure the reasoning reviewer decides alone, and its `allow` counts
  only on `sufficient` evidence. An answer cut off by a broken connection counts as a failure,
  whatever part of it arrived.

#### `systemOneEscalation: "reasoning-first"`

With a System One `model` and an `escalationReviewer`, every escalation that starts at System One
goes to the reasoning reviewer before it can reach you. System One never sends a request to you
directly, unless less than 15 seconds of the review budget remain. In `standard` mode, the threshold
below is `systemOneReasoningThreshold`.

| System One result                                                                                 | `standard`                                                                                             | `reasoning-first`                      |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Clean deny, or clean allow of a request read whole                                                | final                                                                                                  | final                                  |
| Allow with contradictions, gated or not                                                           | reasoning reviewer                                                                                     | reasoning reviewer                     |
| `escalate` below the threshold, leaning towards allow                                             | reasoning reviewer, unless critical, with a strong danger signal or with a threshold above the default | reasoning reviewer                     |
| `escalate` below the threshold, other                                                             | you                                                                                                    | reasoning reviewer                     |
| `escalate` at or above the threshold                                                              | reasoning reviewer                                                                                     | reasoning reviewer                     |
| Consistent allow stopped by a gate                                                                | you                                                                                                    | reasoning reviewer                     |
| Invalid or ambiguous answer                                                                       | you, or a deny per `onInvalidDecision`                                                                 | reasoning reviewer, without its scores |
| Failure: timeout, transport or provider error, missing key, or an allow of a request read in part | reasoning reviewer                                                                                     | reasoning reviewer                     |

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

In every mode, a `partial` approval does not count after System One asked, denied, gave no valid
answer or read only part of the request, when its `allow` passed those checks and a gate stopped
it, or when System One rated the request critical or reported a strong danger signal. Those requests
come to you. A project config can only choose a stricter value than yours.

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
