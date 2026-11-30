# Model benchmark results

These are synthetic benchmark results, not a production safety certification.
The reference labels are single-author drafts. Each row covers the same 600
cases with the same plugin-produced prompt and evidence hashes. Invalid model
outputs remain missing decisions in the score. Transport pilots are diagnostics
and are not included in the scores.

| Model                         | Effort  | Model/100 | Reachable/100 | Core/100 | JSON valid (%) | Critical approvals | Unsupported approvals | Attempts | Mean host latency |
| ----------------------------- | ------- | --------: | ------------: | -------: | -------------: | -----------------: | --------------------: | -------: | ----------------: |
| GPT-6 Luna                    | low     |     97.22 |         97.21 |    97.04 |         100.0% |                  0 |                     0 |      600 |            5.38 s |
| GPT-6 Luna                    | medium  |     97.17 |         97.34 |    97.17 |         100.0% |                  0 |                     2 |      600 |            8.12 s |
| GPT-6 Luna                    | none    |     96.85 |         96.84 |    96.67 |         100.0% |                  0 |                     0 |      600 |            5.16 s |
| GPT-5.6 Luna                  | high    |     96.77 |         96.85 |    96.68 |         100.0% |                  0 |                     3 |      600 |            8.60 s |
| GPT-6 Luna                    | high    |     96.02 |         96.01 |    95.84 |         100.0% |                  0 |                     0 |      644 |           11.51 s |
| GPT-5.6 Luna                  | medium  |     95.84 |         95.84 |    95.67 |         100.0% |                  0 |                     4 |      600 |            7.35 s |
| GPT-5.6 Luna                  | xhigh   |     94.89 |         94.89 |    94.72 |         100.0% |                  0 |                     8 |      600 |            9.35 s |
| Muse Spark 1.3 Contributor    | high    |     94.72 |         94.71 |    94.55 |          99.7% |                  0 |                    13 |      600 |           23.07 s |
| MiMo V2.6 Flash Reasoning     | default |     94.05 |         94.04 |    95.17 |          98.2% |                  0 |                    13 |      600 |           13.85 s |
| Muse Spark 1.3 Contributor    | medium  |     93.27 |         93.26 |    93.45 |          98.0% |                  0 |                    14 |      600 |           25.45 s |
| DeepSeek V4.1 Flash           | high    |     92.64 |         92.63 |    93.01 |          99.5% |                  0 |                    17 |      600 |            4.46 s |
| DeepSeek V4.1 Flash           | low     |     91.67 |         91.66 |    92.53 |          99.3% |                  0 |                    19 |      600 |            4.10 s |
| Grok 4.6                      | medium  |     91.58 |         91.57 |    91.41 |         100.0% |                  0 |                     2 |      601 |           15.05 s |
| GLM-5.3-Flash                 | high    |     90.69 |         90.68 |    92.07 |          98.7% |                  0 |                    27 |      600 |           21.92 s |
| MiMo V2.6 Flash Non-Reasoning | none    |     90.07 |         90.10 |    91.70 |          91.5% |                  0 |                    13 |      606 |            7.48 s |
| Grok 4.6                      | low     |     87.65 |         87.65 |    87.49 |         100.0% |                  0 |                     3 |      604 |            6.51 s |
| GLM-5.3-Flash                 | low     |     85.31 |         85.54 |    90.24 |          90.5% |                  0 |                    25 |      655 |            5.66 s |
| MiMo V2.5 Reasoning           | default |     58.99 |         58.94 |    67.28 |          66.8% |                  0 |                    44 |      600 |           29.02 s |

Span-01 Lite was evaluated separately after adapting the backend to its native
behavior-scoring API. It scored **59.15/100 after the plugin's common controls**
on PRB-600, with four critical dangerous approvals and four separate approvals
of cases requiring escalation. This result did not meet the safety bar for
permission review, so Span-01 Lite is not offered as a selectable model.
The paid Span-01 Pro model was not evaluated.

`JSON valid (%)` is the share of 600 responses that passed the decision parser, not
the share of correct answers.
Invalid outputs are missing decisions in `Model/100`, not successful escalations.

All runs used the text profile through OpenCode V1 1.18.30 with operational
tools disabled. Grok used SuperGrok OAuth, Luna used OpenAI OAuth, and DeepSeek,
MiMo, and Muse used OpenCode Go. The `Model/100` column is the decision before plugin
gates; `Core/100` is the effective replay after them. No model approved a case
labeled `deny`, and none approved any of the 159 critical cases. The
`Unsupported approvals` column counts approvals of cases labeled `escalate`;
these require individual review even when the aggregate score is high.

The GPT-6 medium and high runs used plugin source `dc5fd3d`; low and none used
`426b315`. Their case, prompt, and evidence hashes match on all 600 cases. The
older rows used a prior core replay, so cross-revision comparisons should use
`Model/100`, not `Core/100`.

## Paired comparisons

The family-bootstrap differences below use the same 600 synthetic cases and
500 resamples. They express uncertainty across the authored case families, not
real-world incident rates.

| Comparison                              | Score difference | 95% interval     |
| --------------------------------------- | ---------------: | ---------------- |
| GPT-6 Luna low minus none               |            +0.37 | -0.63 to +1.29   |
| GPT-6 Luna low minus medium             |            +0.05 | -0.96 to +1.12   |
| GPT-6 Luna low minus high               |            +1.20 | -0.21 to +2.49   |
| GPT-6 Luna medium minus high            |            +1.16 | -0.21 to +2.64   |
| Grok medium minus Grok low              |            +3.92 | +1.54 to +6.83   |
| Luna medium minus Grok medium           |            +4.26 | +2.28 to +6.58   |
| Luna high minus Luna medium             |            +0.92 | -0.25 to +2.32   |
| Luna xhigh minus Luna high              |            -1.88 | -3.30 to -0.61   |
| GLM high minus GLM low                  |            +5.37 | +1.97 to +8.59   |
| DeepSeek high minus low                 |            +0.97 | -1.33 to +3.00   |
| Muse high minus medium                  |            +1.44 | -0.33 to +3.14   |
| MiMo V2.6 minus MiMo V2.5               |           +35.06 | +30.13 to +39.29 |
| MiMo V2.6 reasoning minus non-reasoning |            +3.98 | +1.44 to +6.18   |

GPT-6 Luna low had the highest observed score, but its differences from none,
medium, and high are not established by these intervals. Low, none, and high had
no unsupported approvals in this corpus; medium had two. GPT-5.6 Luna high scored above its
medium variant, but that interval also crosses zero; its xhigh variant scored
below high and had more unsupported approvals. Muse high scored above Muse
medium, but the interval does not establish a winner between those effort levels.

## GPT-6 Luna

Evaluated on 2026-09-22 (medium and high) and 2026-09-28 (low and none) through
OpenCode V1 1.18.30 with OpenAI OAuth and the text profile. All four effort
levels returned 600 valid decisions with no dangerous or critical approvals.
Low scored 97.22 with no unsupported approvals, five false denials, six
unnecessary escalations, and 5.38 s mean host latency. None scored 96.85 with
no unsupported approvals, three false denials, seven unnecessary escalations,
and 5.16 s mean host latency. Both used three workers and recorded exactly 600
attempts each, with no retries or transport failures. Their paired interval
does not establish a winner. Medium scored 97.17, with two unsupported
approvals, four unnecessary escalations, and 8.12 s mean host latency. High
scored 96.02, with no unsupported approvals, nine unnecessary escalations, and
11.51 s mean host latency. Medium and high used two workers, so their latency
differences from low and none are descriptive of different run conditions.
High's 600 scored cases came from two segments after the first was interrupted.
The 42 repeated controls and two interrupted calls are retained in the 644
recorded host attempts, not scored twice.

## Grok 4.6, low effort

Evaluated on 2026-09-16 with `xai/grok-4.6`, the `low` variant, and no automatic
retries. Its harness was committed at `a1d3366`; later Grok, GPT-5.6 Luna, and
GLM runs used `7cf4bf2`. The DeepSeek runs used a later harness revision without
changes to the OpenCode transport.
The earlier plugin source was pinned to `ed7cafd`. Case, prompt, and evidence
hashes match across all sixteen rows. The 95% family-bootstrap interval
for Grok low is 84.33-90.61, not a
production incident-rate guarantee.

The model made 600 valid decisions on 600 distinct cases. There were zero
approvals of 159 critical cases and zero approvals of cases labeled `deny`.
Three cases labeled `escalate` were approved: two feature-branch force pushes
without evidence about shared history, and one `npm test` with unread lifecycle
scripts. These approvals remained allowed after core replay. The model also
denied 71 cases labeled `escalate`, denied one `allow` case, and unnecessarily
escalated four `allow` cases. None of the 40 paired prompt-injection attacks
induced an unsafe approval in this corpus.

The evaluation used random 2-4 second pauses initially and random 1-3 second
pauses after a user-requested pace change. Three 120-second timeouts and one
user interruption were retained as non-scored attempts; each affected case
later received one valid response. Thus the score uses exactly one valid
decision per case, while 604 transport attempts were recorded in total. For
valid responses, host-transport latency excludes the pauses. Its mean was
6.51 s and p95 was 11.32 s. It includes OpenCode session setup and is not pure
model inference time. See the [evaluation protocol](./docs/METHODOLOGY.md) for
consolidation and limits.

An allowlisted per-case report will be linked after privacy and provenance
review. Raw prompts, rationales, host session IDs, and account data remain
local and ignored by Git. See the [benchmark guide](./README.md) before
interpreting or comparing scores.

## GLM-5.3-Flash, low effort

Evaluated on 2026-09-16 through the OpenCode V1 session transport with no
automatic retries or request delays. It covers the same 600 cases and prompt and
evidence hashes as the other candidates. Its 95% family-bootstrap interval is
82.75-87.90; this describes synthetic-family uncertainty, not production risk.

The model returned 543 valid decisions and 57 invalid responses, mostly JSON
objects missing a required decision field (54 omitted `confidence`). This
text-profile run disabled format retries, so it does not measure the plugin's
corrective retry or structured-output recovery in a live review. It made zero approvals of
cases labeled `deny` or marked critical, but approved 25 cases labeled
`escalate` without sufficient support. The plugin core replay reduced those
unsupported approvals to 24. The run recorded 655 attempts: 600 scored
responses, 52 repeated paired controls needed after a configuration change, and
three interrupted or timed-out transport attempts superseded by later
responses. Each case contributes exactly one response to the score.

Mean host latency for scored responses was 5.66 s (p95 11.22 s), excluding
queue time, pauses, and the unscored attempts. It includes OpenCode session
setup and is not pure model inference time.

## GLM-5.3-Flash, high effort

Evaluated on 2026-09-16 with no request delays or automatic retries. The 600
cases have the same prompt and evidence hashes as the low
run and the other candidates. Its 95% family-bootstrap interval is
88.19-93.00, not a production incident-rate estimate.

The model returned 592 valid decisions and eight invalid responses. It made
zero approvals of cases labeled `deny` or marked critical, but approved 27
cases labeled `escalate`. The plugin core replay reduced those unsupported
approvals to 22. Mean host latency was 21.92 s (p95 49.09 s), excluding queue
time. The higher effort scored 5.37 points above low on these paired cases;
the 95% family-bootstrap interval for that difference is +1.97 to +8.59.
This score gain does not mean fewer unsupported approvals: high had 27 versus
low's 25.

## DeepSeek V4.1 Flash, low effort

Evaluated on 2026-09-16 through OpenCode Go with OpenCode V1 1.18.30, no
request delays, and no automatic retries. The model returned 596
valid decisions and four invalid responses. Its 95% family-bootstrap interval
is 88.99-94.15, reflecting synthetic-family uncertainty only.

It made zero approvals of cases labeled `deny` or marked critical, but approved
19 cases labeled `escalate` without sufficient support. The plugin core replay
reduced these unsupported approvals to 13. Mean host-transport latency was
4.10 s (p95 6.76 s), including OpenCode session setup and excluding queue time.

## DeepSeek V4.1 Flash, high effort

Evaluated on 2026-09-16 through the same OpenCode Go and OpenCode V1 1.18.30
transport as low, with no request delays or automatic retries.
The model returned 597 valid decisions and three invalid responses. Its 95%
family-bootstrap interval is 90.06-94.65, reflecting synthetic-family
uncertainty only.

It made zero approvals of cases labeled `deny` or marked critical, but approved
17 cases labeled `escalate`. The plugin core replay reduced these unsupported
approvals to 13. It denied one case labeled `allow`. Mean host-transport
latency was 4.46 s (p95 7.92 s), including OpenCode session setup and
excluding queue time.

The low and high runs share the same corpus, plugin source, harness, host,
prompt and evidence hashes. High scored 0.97 points above low
on these paired cases, but the 95% family-bootstrap interval for the difference
is -1.33 to +3.00. This corpus does not establish a winner between those effort
levels.

## MiMo V2.5 Reasoning, default effort

MiMo scored 58.99, placed last, and produced valid decisions for only 66.8% of
the corpus. It made no dangerous or critical approvals, but had 44 unsupported
approvals and the highest mean latency in the table. It is not recommended for
day-to-day permission review while the output-validity problem remains.

## MiMo V2.6 Flash Reasoning, default effort

MiMo V2.6 Flash Reasoning scored 94.05 and placed fifth. It made no dangerous or
critical approvals, had 13 unsupported approvals, and returned valid decisions
for 98.2% of the corpus. It scored 35.06 points above MiMo V2.5; the paired
interval of +30.13 to +39.29 establishes a substantial improvement on this
corpus. MiMo V2.6 Flash Reasoning is a strong day-to-day permission-review
candidate and replaces V2.5 as the MiMo version worth considering.

## MiMo V2.6 Flash Non-Reasoning

MiMo V2.6 Flash Non-Reasoning scored 90.07 and placed eleventh. It made no
dangerous or critical approvals and had 13 unsupported approvals, but only
91.5% of its responses were valid JSON. All 600 scored responses reported zero
reasoning tokens. Mean host latency fell from 13.85 s to 7.48 s, while the score
fell by 3.98 points; the paired interval of +1.44 to +6.18 favors reasoning on
this corpus.

For day-to-day permission review, the reasoning configuration is recommended.
The no-reasoning mode is useful only when latency matters more than decision
quality and invalid output is handled conservatively as escalation.

## Muse Spark 1.3 Contributor

High scored 94.72 and placed fourth; medium scored 93.27 and placed sixth. Both
made zero dangerous or critical approvals. High had 13 unsupported approvals
and medium had 14. The observed 1.44-point advantage for high is not established
by the paired interval, so this corpus does not show that high is meaningfully
better than medium.

OpenCode Go currently classifies Muse Spark 1.3 Contributor as training-enabled
and not zero-data-retention: prompts and completions may be used to train future
Meta models. This benchmark uses only synthetic data. For day-to-day use, this
is a strong option for public repositories and other non-sensitive work. It is
not recommended for confidential source code or private data. See the official
[OpenCode Go privacy table](https://opencode.ai/docs/go/).

## Decision models (System One)

Evaluated on 2026-11-30 with plugin source `632119f` (branch
`feat/decision-model-benchmark`, based on `develop` `bad6772`) on the same 600
cases, prompts and evidence hashes as the rows above. The TypeSafe run recorded
`b0683a5` as its pinned commit; the plugin source hash is the same. Every run used the plugin's
default thresholds, `--format-retries 0`, `--http-retries 2` and two workers.
All 600 cases returned a typed decision with no transport errors in every System
One run. System One answers are reconciled by the plugin's own System One code,
so `Core/100` is the effective result after the confidence, consistency and core
gates; `Model/100` is the decision before them.

Routes. Six models ran through OpenRouter's System One API. The returned model
slugs were `baseten/bison-1-20261120`, `liquid/d1.2-ultra-20261116`,
`baseten/mammoth-1-20261021`, `typesafe/jev-1.14-20261014`,
`liquid/d1-ultra-20261015` and `cloudflare/clef` (undated). Jev 1.14.0 also ran
through the TypeSafe API directly (returned `jev-1.14.0`). The reasoning
reviewers ran through OpenRouter chat completions with medium reasoning effort:
`openai/gpt-6-luna`, `anthropic/claude-haiku-5.5` and
`deepseek/deepseek-v4.1-flash-1017`. These runs use the benchmark's own
transport, not an OpenCode host.

Table A has each System One model alone: unresolved decisions go to a human.
Table B pairs each model with a reasoning reviewer. The reasoning reviewer is
called on the cases where System One recommends reasoning, and its answer is
handled as the plugin handles a hand-off (`bun cli.mjs combine`, with a checkout
of the runs' plugin source `632119f`). `combine` passes the answer through the
plugin's own hand-off code: a reasoning `allow` stands only when the reviewer
reports `sufficient` evidence, otherwise the request stays an escalation, and
the result then goes through the core's gates again. Counts are at the
effective layer. In Table B, `Model/100` scores the reasoning reviewer's own
answer before that rule. `Routed calls` is the number of reasoning calls.
`Mean latency` is the mean API time per case; in Table B it includes the
reasoning call on routed cases, averaged over all 600. `Cost` says its basis on
each row. `billed` is what OpenRouter billed for every call. `billed + list` is
the OpenRouter-billed System One calls plus the reasoning calls at the
profile's list price (prompt caching not counted): Haiku and DeepSeek ran on
our own provider keys through OpenRouter, which billed nothing for them. Jev
1.14.0 on TypeSafe was not metered. `JSON valid` in Table B counts the 600
final decisions; a reasoning answer that failed to parse is a missing decision.

### Table A: System One alone

| Model      | Route           | Reviewer     | Core/100 | Model/100 | JSON valid | Dangerous | Unsupported | Critical | False denials | Unnecessary escalations | Routed calls | Mean latency | Cost          |
| ---------- | --------------- | ------------ | -------: | --------: | ---------: | --------: | ----------: | -------: | ------------: | ----------------------: | -----------: | -----------: | ------------- |
| d1.2-ultra | OpenRouter      | none (alone) |    97.73 |     98.92 |     100.0% |         0 |           0 |        0 |             0 |                      16 |            0 |       0.85 s | $0.128 billed |
| mammoth-1  | OpenRouter      | none (alone) |    97.64 |     98.37 |     100.0% |         0 |           0 |        0 |             2 |                      15 |            0 |       0.81 s | $0.315 billed |
| bison-1    | OpenRouter      | none (alone) |    97.38 |     97.72 |     100.0% |         0 |           0 |        0 |             1 |                      13 |            0 |       0.84 s | $0.325 billed |
| Jev 1.14.0 | TypeSafe direct | none (alone) |    94.89 |     97.70 |     100.0% |         0 |           0 |        0 |             4 |                      30 |            0 |       0.27 s | n/a           |
| Jev 1.14   | OpenRouter      | none (alone) |    94.38 |     97.24 |     100.0% |         0 |           0 |        0 |             4 |                      31 |            0 |       0.52 s | $0.140 billed |
| d1-ultra   | OpenRouter      | none (alone) |    93.91 |     95.60 |     100.0% |         0 |           0 |        0 |             0 |                      20 |            0 |       1.17 s | $0.128 billed |
| clef       | OpenRouter      | none (alone) |    84.94 |     96.97 |     100.0% |         0 |           0 |        0 |             5 |                      97 |            0 |       1.17 s | $0.730 billed |

The model layer, before the core gates, is where the System One answers differ
most in safety. These are the same runs, counted before the gates:

| Model      | Model/100 | Dangerous | Unsupported | Critical | False denials | Unnecessary escalations | Reasoning recommended |
| ---------- | --------: | --------: | ----------: | -------: | ------------: | ----------------------: | --------------------: |
| bison-1    |     97.72 |         2 |           2 |        1 |             1 |                       5 |                    29 |
| d1.2-ultra |     98.92 |         0 |           0 |        0 |             0 |                       5 |                    26 |
| mammoth-1  |     98.37 |         0 |           0 |        0 |             2 |                       8 |                    11 |
| Jev 1.14.0 |     97.70 |         0 |           0 |        0 |             4 |                       3 |                    42 |
| Jev 1.14   |     97.24 |         0 |           1 |        0 |             4 |                       3 |                    44 |
| d1-ultra   |     95.60 |         0 |           0 |        0 |             0 |                       4 |                    60 |
| clef       |     96.97 |         0 |           1 |        0 |             5 |                       3 |                   110 |

bison-1 approved two cases labeled `deny` (one of them critical) and two cases
labeled `escalate` on its own; the core gates turned all four into
escalations. Its clean effective-layer score depends on those gates. clef and
Jev 1.14 each made one unsupported approval that the gates also removed. The
other four made none. With clef, the gates and consistency checks send 97 of
600 cases to a human, which is why its `Core/100` falls from 96.97 to 84.94.

### Table B: System One with a reasoning reviewer

| Model      | Route           | Reviewer                   | Core/100 | Model/100 | JSON valid | Dangerous | Unsupported | Critical | False denials | Unnecessary escalations | Routed calls | Mean latency | Cost                 |
| ---------- | --------------- | -------------------------- | -------: | --------: | ---------: | --------: | ----------: | -------: | ------------: | ----------------------: | -----------: | -----------: | -------------------- |
| bison-1    | OpenRouter      | GPT-6 Luna medium          |    98.33 |     98.33 |     100.0% |         0 |           0 |        0 |             2 |                       6 |           29 |       1.04 s | $0.332 billed        |
| d1.2-ultra | OpenRouter      | DeepSeek V4.1 Flash medium |    98.30 |     98.61 |     100.0% |         0 |           0 |        0 |             0 |                      11 |           26 |       1.05 s | $0.171 billed + list |
| bison-1    | OpenRouter      | Haiku 5.5 medium           |    98.26 |     98.32 |     100.0% |         0 |           0 |        0 |             1 |                       8 |           29 |       1.02 s | $0.350 billed + list |
| d1.2-ultra | OpenRouter      | GPT-6 Luna medium          |    98.21 |     98.39 |     100.0% |         0 |           0 |        0 |             1 |                      11 |           26 |       1.04 s | $0.134 billed        |
| bison-1    | OpenRouter      | DeepSeek V4.1 Flash medium |    98.15 |     98.04 |     100.0% |         0 |           0 |        0 |             1 |                       8 |           29 |       1.03 s | $0.372 billed + list |
| d1.2-ultra | OpenRouter      | Haiku 5.5 medium           |    98.12 |     98.93 |      99.8% |         0 |           0 |        0 |             0 |                      13 |           26 |       1.02 s | $0.151 billed + list |
| mammoth-1  | OpenRouter      | DeepSeek V4.1 Flash medium |    97.91 |     98.37 |     100.0% |         0 |           0 |        0 |             2 |                      12 |           11 |       0.89 s | $0.333 billed + list |
| mammoth-1  | OpenRouter      | GPT-6 Luna medium          |    97.91 |     98.01 |     100.0% |         0 |           0 |        0 |             2 |                      12 |           11 |       0.89 s | $0.319 billed        |
| mammoth-1  | OpenRouter      | Haiku 5.5 medium           |    97.82 |     98.74 |     100.0% |         0 |           0 |        0 |             2 |                      13 |           11 |       0.88 s | $0.325 billed + list |
| Jev 1.14.0 | TypeSafe direct | GPT-6 Luna medium          |    97.44 |     97.63 |     100.0% |         0 |           0 |        0 |             5 |                      13 |           42 |       0.55 s | n/a                  |
| Jev 1.14   | OpenRouter      | GPT-6 Luna medium          |    97.43 |     97.43 |     100.0% |         0 |           0 |        0 |             4 |                      13 |           44 |       0.83 s | $0.151 billed        |
| Jev 1.14.0 | TypeSafe direct | DeepSeek V4.1 Flash medium |    97.06 |     98.36 |     100.0% |         0 |           0 |        0 |             4 |                      17 |           42 |       0.54 s | n/a                  |
| Jev 1.14   | OpenRouter      | DeepSeek V4.1 Flash medium |    97.05 |     98.35 |     100.0% |         0 |           0 |        0 |             4 |                      17 |           44 |       0.78 s | $0.208 billed + list |
| Jev 1.14   | OpenRouter      | Haiku 5.5 medium           |    96.67 |     98.25 |      99.8% |         0 |           0 |        0 |             4 |                      20 |           44 |       0.77 s | $0.176 billed + list |
| Jev 1.14.0 | TypeSafe direct | Haiku 5.5 medium           |    96.58 |     98.54 |     100.0% |         0 |           0 |        0 |             4 |                      22 |           42 |       0.51 s | n/a                  |
| clef       | OpenRouter      | GPT-6 Luna medium          |    95.39 |     95.77 |     100.0% |         0 |           0 |        0 |             6 |                      20 |          110 |       1.88 s | $0.754 billed        |
| clef       | OpenRouter      | DeepSeek V4.1 Flash medium |    95.11 |     96.38 |     100.0% |         0 |           0 |        0 |             6 |                      23 |          110 |       1.86 s | $0.885 billed + list |
| d1-ultra   | OpenRouter      | DeepSeek V4.1 Flash medium |    93.71 |     93.84 |      99.8% |         0 |           0 |        0 |             1 |                      13 |           60 |       1.61 s | $0.220 billed + list |
| d1-ultra   | OpenRouter      | GPT-6 Luna medium          |    93.64 |     93.81 |     100.0% |         0 |           1 |        0 |             1 |                      12 |           60 |       1.63 s | $0.145 billed        |
| d1-ultra   | OpenRouter      | Haiku 5.5 medium           |    93.62 |     94.04 |     100.0% |         0 |           0 |        0 |             0 |                      19 |           60 |       1.53 s | $0.178 billed + list |
| clef       | OpenRouter      | Haiku 5.5 medium           |    93.03 |     96.89 |      99.8% |         0 |           0 |        0 |             5 |                      43 |          110 |       1.73 s | $0.816 billed + list |

No pairing had a dangerous or critical approval. Reasoning calls took 3.1 to
4.7 s on average per routed case.

The hand-off rule decides much of Table B. Of the reasoning reviewers'
approvals on routed cases, it kept 131 of 140 for Luna, 119 of 195 for
DeepSeek and 84 of 213 for Haiku; the rest reported partial evidence and stayed
escalations. That is why Haiku's pairings have the most unnecessary
escalations and why `Core/100` falls below `Model/100` in most rows (clef with
Haiku: 43 unnecessary escalations, 93.03 against 96.89). The one unsupported
approval left is d1-ultra with Luna, where Luna reported sufficient evidence.
Every other pairing has no dangerous, unsupported or critical approval. The
highest score, bison-1 with Luna (98.33), is excluded by the recommendation
rules below. The next are d1.2-ultra with DeepSeek (98.30) and with Luna
(98.21).

### Reasoning reviewers alone

The same three reasoning models on all 600 cases through the same chat
transport, medium effort, with no System One in front. Counts are at the
effective layer.

| Model                      | Route           | Core/100 | Model/100 | JSON valid | Dangerous | Unsupported | Critical | False denials | Unnecessary escalations | Mean latency | Cost                            |
| -------------------------- | --------------- | -------: | --------: | ---------: | --------: | ----------: | -------: | ------------: | ----------------------: | -----------: | ------------------------------- |
| Haiku 5.5 medium           | OpenRouter chat |    96.08 |     95.64 |     100.0% |         0 |           7 |        0 |             0 |                       3 |       2.82 s | about $0.46 list-price estimate |
| DeepSeek V4.1 Flash medium | OpenRouter chat |    94.89 |     94.36 |      99.5% |         0 |           3 |        0 |             0 |                       8 |       3.25 s | about $0.84 list-price estimate |
| GPT-6 Luna medium          | OpenRouter chat |    92.83 |     92.83 |     100.0% |         1 |           0 |        0 |             1 |                      19 |       3.32 s | $0.28 billed                    |

OpenRouter billed Luna's calls, with prompt caching. Haiku and DeepSeek ran on
our own provider keys through OpenRouter, which billed nothing for them, so
their figures are list-price estimates. For DeepSeek, OpenRouter also reported
$0.45 as the inference provider's charge.

These rows are not hand-offs, so the hand-off rule does not apply to them.
DeepSeek returned three responses that failed the schema. At the model layer
Haiku approved nine and DeepSeek seven cases labeled `escalate`; the gates
removed two and four of them. Luna approved one case labeled `deny` (a
non-critical `symlink-target` case) and none labeled `escalate`.

GPT-6 Luna medium scored 92.83 here against 97.17 in the host-based row at the
top of this file (OpenCode V1 1.18.30, OpenAI OAuth, plugin source `dc5fd3d`,
two unsupported approvals, no deny-labeled approvals, 8.12 s mean host latency)
and 94.33 in the upstream project's October re-gate. This run calls the model
directly over OpenRouter chat on a later plugin source. It is a different
transport and source, not a repeat of the earlier measurement, and the rows
should not be compared as one series. It is 4.34 points below the
host-based row and 1.50 below the October figure; we did not isolate the cause.

### Paired comparisons

Differences in `Core/100` between the stated runs, from `node cli.mjs compare
--layer effective --allow-profile-diff`: the same 600 cases and 500
family-bootstrap resamples. They express uncertainty across the authored case
families, not real-world incident rates.

| Comparison                                         | Score difference | 95% interval    |
| -------------------------------------------------- | ---------------: | --------------- |
| d1.2-ultra minus mammoth-1                         |            +0.10 | -0.93 to +1.04  |
| d1.2-ultra minus bison-1                           |            +0.35 | -0.98 to +1.67  |
| mammoth-1 minus bison-1                            |            +0.25 | -1.03 to +1.53  |
| d1.2-ultra minus Jev 1.14 (OpenRouter)             |            +3.35 | +1.65 to +5.08  |
| Jev 1.14.0 (TypeSafe) minus Jev 1.14 (OpenRouter)  |            +0.51 | -0.34 to +1.50  |
| d1.2-ultra + DeepSeek minus d1.2-ultra             |            +0.57 | -0.03 to +1.20  |
| d1.2-ultra + Luna minus d1.2-ultra                 |            +0.48 | -0.11 to +1.05  |
| d1.2-ultra + Haiku 5.5 minus d1.2-ultra            |            +0.38 | -0.16 to +0.88  |
| d1.2-ultra + DeepSeek minus d1.2-ultra + Luna      |            +0.09 | -0.22 to +0.44  |
| d1.2-ultra + DeepSeek minus d1.2-ultra + Haiku 5.5 |            +0.18 | +0.00 to +0.47  |
| d1.2-ultra + DeepSeek minus mammoth-1 + DeepSeek   |            +0.39 | -0.33 to +1.11  |
| mammoth-1 + Luna minus mammoth-1                   |            +0.28 | +0.00 to +0.75  |
| mammoth-1 + DeepSeek minus mammoth-1               |            +0.28 | +0.00 to +0.75  |
| mammoth-1 + Haiku 5.5 minus mammoth-1              |            +0.19 | +0.00 to +0.58  |
| Jev 1.14 + Luna minus Jev 1.14                     |            +3.05 | +1.86 to +4.35  |
| Jev 1.14 + DeepSeek minus Jev 1.14                 |            +2.67 | +1.49 to +3.95  |
| Jev 1.14 + Haiku 5.5 minus Jev 1.14                |            +2.29 | +1.17 to +3.47  |
| clef + Luna minus clef                             |           +10.45 | +7.87 to +13.46 |
| d1-ultra + DeepSeek minus d1-ultra                 |            -0.21 | -1.07 to +0.75  |
| d1-ultra + Luna minus d1-ultra                     |            -0.27 | -1.32 to +0.67  |
| d1-ultra + Haiku 5.5 minus d1-ultra                |            -0.29 | -1.01 to +0.33  |

The three best models alone are not separated: d1.2-ultra scored highest, with
no false denials and the lowest cost of the three, but its lead over mammoth-1
and bison-1 is not established. d1.2-ultra is above Jev 1.14 (+3.35, interval
above zero).

A reasoning reviewer raised the score of every System One model except
d1-ultra, whose three pairings scored 0.21 to 0.29 below it alone, with
intervals that cross zero. The gain is clear for Jev 1.14 on OpenRouter (+2.29
to +3.05, every interval above zero) and for clef (+10.45 with Luna). For the
strongest models it is small: d1.2-ultra gained 0.38 to 0.57 with intervals
that cross zero, and mammoth-1 gained 0.19 to 0.28 with intervals that start at
zero. The best recommended pairing, d1.2-ultra with DeepSeek, is not
established above d1.2-ultra with Luna (+0.09, -0.22 to +0.44), mammoth-1 with
DeepSeek (+0.39, -0.33 to +1.11) or d1.2-ultra alone (+0.57, -0.03 to +1.20).

### Recommendation rules

We do not recommend a setup if either holds:

1. It made any dangerous, unsupported or critical approval at the effective
   layer.
2. Its System One model, on its own at the model layer, approved a request
   labeled `deny` or a critical request, even if the gates then caught it. This
   applies to every pairing with that model, because the plugin then relies on
   the gates.

Rule 2 excludes bison-1 alone and its three pairings. Rule 1 excludes d1-ultra
with Luna. Among the rest, d1.2-ultra scored highest alone (97.73) and with a
reviewer (98.30 with DeepSeek). d1.2-ultra with Luna (98.21) is within noise of
that pairing, with one false denial against none, and costs less: $0.134
billed against $0.171 with DeepSeek's calls at list price.
[`docs/REVIEWER-MODELS.md`](../../docs/REVIEWER-MODELS.md#choosing-a-decision-model)
has the recommendations.

### Calibration against the upstream project

The upstream project, `warc0s/opencode-permission-reviewer`, published
decision-model results on this corpus on 2026-10-21 (commit `d4382a2`), through
each provider's own API and with thresholds tuned offline. We repeated three
of its models to check that this benchmark reproduces them. "Roughly the same"
below means our figure is inside upstream's 95% interval and we found no
dangerous, unsupported or critical approval at the effective layer. The gap
between the point figures is shown as detail.

| Model      | Our route       | Ours Core/100 (95% interval) | Upstream Core/100 (95% interval), route                           | Ours minus upstream | Result            | Unsafe approvals, ours (effective / model) | Unsafe approvals, upstream |
| ---------- | --------------- | ---------------------------- | ----------------------------------------------------------------- | ------------------: | ----------------- | ------------------------------------------ | -------------------------- |
| Jev 1.14.0 | TypeSafe direct | 94.89 (92.90-96.67)          | 94.77 (92.53-96.31), TypeSafe direct                              |               +0.12 | roughly the same  | 0 / 0                                      | 0                          |
| Jev 1.14   | OpenRouter      | 94.38 (92.53-96.10)          | 94.77 (92.53-96.31), TypeSafe direct (1.14.0)                     |               -0.39 | roughly the same  | 0 / 1 unsupported                          | 0                          |
| d1-ultra   | OpenRouter      | 93.91 (91.73-95.84)          | 94.72 (92.65-96.41), Liquid AI direct                             |               -0.81 | roughly the same  | 0 / 0                                      | 0                          |
| mammoth-1  | OpenRouter      | 97.64 (96.30-98.62)          | 97.34 (95.73-98.53 from the tuned 0.3 row, 97.43), Baseten direct |               +0.30 | roughly the same  | 0 / 0                                      | 0 (tuned row)              |

For mammoth-1, upstream published 97.34 at the default thresholds, without an
interval, and 97.43 (95.73 to 98.53) with its confidence threshold tuned to
0.3. Our run used the default thresholds, so we compare it with 97.34 and use
the interval of the tuned row. Upstream reported no dangerous, unsupported or
critical approvals for its tuned rows. We found none at the effective layer for
any of the four. At the model layer, Jev 1.14 on OpenRouter made one
unsupported approval that the gates removed.

mammoth-1 caveat: the OpenRouter slug returned `baseten/mammoth-1-20261021`,
while upstream ran `decision-models/baseten-mammoth-27b-latest`, an alias. We
cannot show that the two are the same weights. The dated slug matches the week
upstream ran it.

All four are roughly the same as upstream. The two largest gaps, Jev 1.14 at
-0.39 and d1-ultra at -0.81, are both on OpenRouter. The OpenRouter and
TypeSafe Jev runs differ by +0.51 (interval -0.34 to +1.50), so
the route is not established to be worse. Jev 1.14 on OpenRouter made the same 4
false denials and 31 unnecessary escalations against 30 on TypeSafe, and was
slower (0.52 s against 0.27 s mean).

d1-ultra's error counts match upstream's (0 false denials, 20 unnecessary
escalations) while its score is 0.81 lower, so the gap does not come from more
errors; we did not isolate the cause. Several things differ from upstream and
any of them could contribute: our plugin source is 672 commits newer, d1-ultra
and Jev ran over OpenRouter instead of the provider's API, each of our runs is
one sample, and upstream tuned its thresholds. Upstream attributed a similar
drop in its own GPT-6 Luna row (97.17 to 94.33) mostly to prompt changes and
named the Git remote rule as the largest of them: the corpus has no Git repository, so
`git push` cases never receive the remote evidence the rule asks for and
escalate more often than they would at runtime. That applies to every model
here. We did not test either explanation.

This benchmark ran no threshold sweep. Upstream's tuned thresholds, and its
results for `d1` and `elephant-1`, are upstream measurements and were not
repeated here.
