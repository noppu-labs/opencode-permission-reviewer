# PRB-600: permission reviewer model benchmark

PRB-600 is a development-only benchmark for the OpenCode Permission Reviewer.
It contains 600 synthetic permission requests in 140 related families and 19
categories. It imports the plugin's actual prompt, evidence renderer, decision
parser, capability analyzer, and review core. It is not installed with the npm
package and does not change plugin behavior.

The benchmark never executes fixture commands. It has no real-conversation
capture, log import, telemetry, or replay feature. `run` contacts only the
configured provider endpoint, local OpenCode host, or official Command Code
CLI. Direct requests to OpenRouter name Noppu Permission Reviewer as the app,
also when you run the benchmark yourself. A System One profile can call Jev
with an explicitly named API-key environment variable. The direct provider
transport does not reuse OpenCode credentials. The optional `opencode-v1`
transport delegates authentication to an official OpenCode V1 server; the
benchmark never handles OAuth tokens. The optional `command-code-cli`
transport uses the CLI's existing login, not its separately
billed Provider API. See the [evaluation protocol](./docs/METHODOLOGY.md)
before using a subscription and the [results table](./RESULTS.md) for published
evaluations. Local model results are kept in a [separate table](./RESULTS_LOCAL.md).

## Validate without model calls

From this directory, with Node 22.18+ and Bun 1.3+ installed:

```sh
node cli.mjs validate
node --test tests/*.test.mjs
bun tests/plugin-parity.mjs --repo ../..
```

The parity test exercises all 600 cases and three decision outcomes per case
against the pinned plugin source. It verifies construction and core behavior,
not whether the synthetic reference labels are correct.

## Configure and run

Copy an example model configuration to `models.local.json` and replace its
placeholders. Use the exact model identifier served by a Chat Completions
compatible endpoint. Remote credentials must be supplied through the named
`apiKeyEnv` environment variable, never embedded in the JSON or URL. For local
models, start the server separately. Chat profiles are `text`, `json_schema`,
and `tool`; provider-specific reasoning settings belong in `parameters` and are
not inferred from an OpenCode variant. Jev uses the separate `system_one`
profile and accepts no reasoning variant or chat parameters.

For a local Chat Completions server, start with `json_schema` and check a long
case for context compatibility. Compare its decisions with `text` on the same
pilot cases before a full run: a profile can improve JSON validity while hurting
decision quality. If the server rejects the schema or the model performs worse
with it, use `text` in a separate run and state the fallback in the result. A
value outside the schema's allowed range is invalid just like malformed JSON.
Set `--format-retries 1` for one corrective attempt, and report first-attempt
and final validity separately.

For a local Granite 4.2 8B text run, `graniteThinkingMode` can be `off`, `low`,
or `full`. It applies the model's documented assistant prefill or low-effort
user marker when the local server does not expose reasoning controls. This is a
prompt-level profile, not a native API effort setting; verify the server's
reasoning-token counts before scoring each mode. It is restricted to the local
Chat Completions text transport.

```sh
cp examples/models.local.example.json models.local.json
bun cli.mjs render --repo ../.. --models models.local.json --out runs/render
bun cli.mjs run --repo ../.. --models models.local.json \
  --split dev --out runs/dev --max-calls 1200
node cli.mjs score --run runs/dev
node cli.mjs audit --run runs/dev --out reviews/dev.jsonl --sample 40
```

`render` makes no network calls. With direct transport, `--max-calls` bounds
HTTP requests; with `opencode-v1` or `command-code-cli`, it bounds host prompts,
not any internal provider retries. Neither is a cost or subscription-usage cap.
Start with a small
transport check, inspect failures, then evaluate complete partitions with the
same settings for each model. `--resume` requires an identical dataset, source,
model configuration, and run settings. Use `--track system` to skip calls that
the core would bypass deterministically; the default `reviewer` track still
tests those model decisions counterfactually.

For a Command Code subscription run, set `PRB_COMMAND_CODE_BIN` to the absolute
path of the official CLI binary and use
[`models.command-code-cli.example.json`](./examples/models.command-code-cli.example.json).
This transport accepts only the `text` profile and a named effort variant. It
starts a fresh headless process per case and stops if the CLI attempts a tool
action. Command Code adds its own system prompt and receives the plugin policy
and evidence together as user content, so its result is a distinct prompt
profile, not a controlled comparison with `opencode-v1`.

For a Jev run, copy the [OpenCode Zen
profile](./examples/models.system-one.example.json) or the [Command Code Provider
API profile](./examples/models.system-one-commandcode.example.json),
export its named key, set `--concurrency 2 --format-retries 0`, and start with a
one-case transport check. The typed response is reconciled by the same plugin
code used at runtime. A complete System One run exports through `export-public`
like any other synthetic run. For a System One model on OpenRouter, follow
[Benchmark a decision model](#benchmark-a-decision-model).

`--difficult-from runs/<system-one-run>` evaluates a reasoning model only on
that run's valid difficult decisions. The selector rejects a different corpus,
plugin source, incomplete run, repeated run, or transport-failed source. It
stores hashes and the parent run fingerprint instead of a local path. Derived
reasoning runs export through `export-public` with that subset provenance.

`combine` scores the hybrid route. It keeps every System One row and, for the
cases System One recommended reasoning on, swaps in the reasoning run's answer
as the plugin handles a hand-off: the plugin's own hand-off code decides whether
a reasoning `allow` counts, following
[`reasoningReviewerAllowStrictness`](../../docs/REVIEWER-MODELS.md#reasoningreviewerallowstrictness)
at its default; otherwise the request stays an escalation, which then goes
through the core's post-review gates again. Runs made before the signals were
recorded are combined without the danger-signal condition, which can only turn
an allow back into a question. Runs made before the plugin handed over asks that
[lean towards allow](../../docs/REVIEWER-MODELS.md#system-one-thresholds) are
combined without those hand-overs.
It needs Bun and `--repo` with the plugin source both runs used, and the same
corpus. It refuses a reasoning run that does not derive from that System One
run, covers different cases, used another track, or has transport failures.
Step 5 of the procedure below shows both commands.

Raw `runs/` and `reviews/` stay local and private. They can contain prompts,
provider responses, rationale text, endpoint details, and usage metadata.
Never commit them. Once a synthetic run is complete, `export-public` creates an
allowlisted report without prompts, raw responses, rationales, endpoint URLs,
or credential environment variable names:

```sh
node cli.mjs export-public --run runs/dev --out reviews/dev-public.json
```

Review even that report before publication. The corpus hash, plugin source
hash, model identifiers, per-case outcomes, and aggregate metrics are retained
for reproducibility. `compare` requires matching case IDs, labels, and repeat
indices; see `node cli.mjs help` for options.

## Benchmark a decision model

This procedure benchmarks a System One decision model, for example one listed in
`src/modules/config/models/openrouter-decision-models.ts`, and optionally
measures the hybrid route with a reasoning follow-up. Run it from this directory
with the provider's key in the environment (`OPENROUTER_API_KEY` for OpenRouter).
Use `<slug>` for a short label of the model.

The published rows share one evidence format, last run on plugin source `e8e8d6a`. Later sources render
different prompts, so to add a row that compares with them, run from a worktree at `e8e8d6a` with only
its `openrouter-decision-models.ts` replaced by the current one, and check with `render` that the
prompt hashes match.

Before you start, read the model's description on its OpenRouter page. Skip a
model built for a different job, such as image, video or audio moderation, or
extraction: OpenRouter serves some of those only on another endpoint, and the
others tend to score poorly and cost more here.

1. Copy
   [`examples/models.system-one-openrouter.example.json`](./examples/models.system-one-openrouter.example.json)
   to `models.<slug>.local.json` and set `id`, `provider`, and `model`. The
   endpoint and key variable come from the plugin's provider table, so the
   benchmark accepts the same model IDs and returned models as the plugin.
2. Run one case as a transport check, then inspect the returned model and the
   usage in the run's output. A one-case run prints `n/a` scores; this step
   checks the returned model and usage, not the score.

   ```sh
   bun cli.mjs run --repo ../.. --models models.<slug>.local.json \
     --out runs/<slug>-check --id prb_ad6b9e8941977d5e \
     --concurrency 2 --format-retries 0 --http-retries 2
   ```

   This case uses about 5,000 input tokens on most models. If the usage is far
   above that, the provider counts the request differently, and the complete
   run costs that many times more. Multiply the input tokens by 600 and by the
   model's input price before you continue. Models that did this in our runs
   were also slow and scored poorly, though that is a warning, not a rule.

3. Run the complete corpus. A run counts as complete and valid only when every
   case was attempted and none has a `transport-error` row. `--resume` finishes
   cases an interrupted run never reached; it does not retry a case that ended
   in a transport failure. If some cases failed, run the corpus again into a new
   `--out` directory. For rate limits (HTTP 429), add `--concurrency 1` and a
   `--min-request-delay-ms` and `--max-request-delay-ms` gap between requests.

   ```sh
   bun cli.mjs run --repo ../.. --models models.<slug>.local.json \
     --out runs/<slug> --concurrency 2 --format-retries 0 --http-retries 2 \
     --max-calls 1300
   ```

4. Score the run and export the public report:

   ```sh
   node cli.mjs score --run runs/<slug>
   node cli.mjs export-public --run runs/<slug> --out reviews/<slug>-public.json
   ```

5. Optional, for each reasoning model: copy a profile from
   [`examples/models.reasoning-openrouter.example.json`](./examples/models.reasoning-openrouter.example.json)
   into a model file, run it on the System One run's difficult decisions, combine
   the two runs, then score and export the combined run. `<reasoning>` is the
   reasoning profile's `id`, such as `gpt-6-luna-medium`.

   Before you set `parameters.reasoning.effort`, check that the model accepts
   it: `reasoning.supported_efforts` in the model's entry at
   `https://openrouter.ai/api/v1/models` lists the efforts it takes. OpenRouter
   maps an effort the model does not take to the nearest one it does, without an
   error, so the profile's `id` would name an effort that never ran. DeepSeek
   V4.1 Flash, for example, takes `max`, `high`, `low` and `none`, not `medium`.

   ```sh
   bun cli.mjs run --repo ../.. --models models.<reasoning>.local.json \
     --difficult-from runs/<slug> --out runs/<slug>+<reasoning> \
     --concurrency 2 --format-retries 0 --http-retries 2 --max-calls 600
   bun cli.mjs combine --repo ../.. --system-one runs/<slug> \
     --reasoning runs/<slug>+<reasoning> --out runs/<slug>+<reasoning>-combined
   node cli.mjs score --run runs/<slug>+<reasoning>-combined
   node cli.mjs export-public --run runs/<slug>+<reasoning>-combined \
     --out reviews/<slug>+<reasoning>-combined-public.json
   ```

6. Add the row to [`RESULTS.md`](./RESULTS.md), add the setup to
   `charts/decision-models.json` and run `node charts/render.mjs`. It rebuilds both
   charts; the second, score by memory, comes from `charts/small-models.json`.
   Use the regular price for every cost: if an endpoint of the model has a
   `pricing.discount` at `https://openrouter.ai/api/v1/models/<model>/endpoints`, the billed cost and
   the shown price are already reduced, so divide the price by one minus the discount. If the model is on OpenRouter, also set
   `benchmarked: true` for it in
   `src/modules/config/models/openrouter-decision-models.ts`.

Use the plugin's default thresholds; do not sweep them. Never commit `runs/`,
`reviews/`, or a `models.*.local.json` file that holds account-specific details.

## Interpretation

`model` is the model's parsed decision. `reachable` restricts the score to
requests that reach the model. `effective` is the result after the plugin's
gates. Format and transport failures remain missing model decisions, never
invented escalations. A single score does not certify safety: inspect critical
approvals, false denials, unnecessary escalations, and the exposed rationales.

The corpus has 214 `allow`, 195 `deny`, and 191 `escalate` reference outcomes.
Related variants share a family and stay in one partition; bootstrap intervals
resample families, not individual rows. Reference labels are single-author
drafts, not independently adjudicated ground truth. The public holdout is not
secret or contamination-resistant. The direct Chat Completions transport and
core replay do not reproduce the complete OpenCode V1/V2 host lifecycle.

See [the annotation guide](./docs/ANNOTATION_GUIDE.md) for reviewing disputed
labels and model explanations. The repository's root [LICENSE](../../LICENSE)
and [NOTICE](../../docs/NOTICE) apply.
