import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { validateModel } from "../lib/model-validation.mjs";
import { resolveSystemOneModel } from "../lib/system-one-provider.mjs";
import { sha256 } from "../lib/util.mjs";
import { decision } from "./helpers.mjs";
import {
  adapter,
  allowAnswers,
  bashInput,
  core,
  textModel,
} from "./plugin-fixtures.mjs";

const { DEFAULT_CONFIG } = await core("src/modules/config/services/config.ts");
const policy = await core("src/modules/context/services/prompt/policy.ts");
const context = await core("src/modules/context/services/prompt/context.ts");
const parser = await core("src/modules/analysis/capability/command-parser.ts");
const analyzer = await core("src/modules/analysis/capability/bash-analyzer.ts");
const questions = await core(
  "src/modules/reviewer/services/system-one-questions.ts",
);

test("the case config overrides defaults and the model picks model, variant and output format", async () => {
  const input = bashInput();
  input.config = {
    maxPartChars: 512,
    maxCommandChars: 12_000,
    riskPolicy: { allow: { low: false } },
  };
  const cfg = async (model) => (await adapter.prepare(input, model)).config;
  const base = await cfg(undefined);
  assert.deepEqual(Object.keys(base), [
    ...new Set([
      ...Object.keys(DEFAULT_CONFIG),
      "maxPartChars",
      "maxCommandChars",
      "riskPolicy",
      "model",
      "variant",
      "outputFormat",
      "audit",
      "retainReviewSessions",
    ]),
  ]);
  assert.equal(base.maxPartChars, 512);
  assert.equal(base.maxCommandChars, 12_000);
  assert.deepEqual(base.riskPolicy, {
    ...DEFAULT_CONFIG.riskPolicy,
    allow: { ...DEFAULT_CONFIG.riskPolicy.allow, low: false },
  });
  assert.equal(base.model, DEFAULT_CONFIG.model);
  assert.equal(base.variant, DEFAULT_CONFIG.variant);
  assert.equal(base.outputFormat, "json_schema");
  assert.equal(base.audit, false);
  assert.equal(base.retainReviewSessions, false);
  const jev = { transport: "system-one", model: "typesafe/jev" };
  assert.equal((await cfg(jev)).model, "commandcode/typesafe/jev");
  assert.equal(
    (await cfg({ ...jev, model: "jev-1" })).model,
    "typesafe-ai/jev-1",
  );
  assert.equal((await cfg({ model: "typesafe/jev" })).model, "typesafe/jev");
  assert.equal((await cfg({ model: "m", variant: "low" })).variant, "low");
  assert.equal((await cfg(textModel)).outputFormat, "text");
  assert.equal((await cfg({ format: "tool" })).outputFormat, "json_schema");
});

test("prompts, evidence and hashes follow the model format and the case policy", async () => {
  const input = bashInput();
  input.policyAppend = "Never push.";
  const p = await adapter.prepare(input, { model: "m", format: "tool" });
  const tenant = `${p.config.policy ?? policy.DEFAULT_TENANT_POLICY}\n\n## Trusted case-specific restrictions\nNever push.`;
  assert.equal(
    p.system,
    `${policy.REVIEWER_SYSTEM_PROMPT}\nReturn the decision using permission_reviewer_result exactly once, then stop.`,
  );
  const evidence = context.buildEvidenceResult(p.envelope, p.config);
  assert.equal(p.evidence, evidence.text);
  assert.equal(
    p.user,
    policy.buildReviewerPrompt(
      tenant,
      p.evidence,
      "json_schema",
      evidence.pendingAction,
    ),
  );
  assert(
    p.user.includes("PENDING_PERMISSION (repeated: the one action to judge)"),
  );
  assert(
    !p.systemOne.state.untrustedEvidence.includes(
      "PENDING_PERMISSION (repeated: the one action to judge)",
    ),
  );
  const state = {
    trustedPolicy: { reviewer: policy.REVIEWER_SYSTEM_PROMPT, tenant },
    untrustedEvidence: p.evidence,
  };
  assert.deepEqual(p.systemOne, {
    state,
    questions: questions.SYSTEM_ONE_QUESTIONS,
  });
  assert.equal(
    p.promptHash,
    sha256({
      system: p.system,
      user: p.user,
      format: "tool",
      schema: p.schema,
    }),
  );
  assert.equal(p.evidenceHash, sha256(p.evidence));
  assert.deepEqual(p.schema, adapter.schema);
  const plain = await adapter.prepare(bashInput(), undefined);
  assert.equal(plain.system, policy.REVIEWER_SYSTEM_PROMPT);
  assert.equal(
    plain.promptHash,
    sha256({
      system: plain.system,
      user: plain.user,
      format: "text",
      schema: plain.schema,
    }),
  );
  const one = await adapter.prepare(input, {
    model: "jev",
    format: "system_one",
  });
  assert.equal(
    one.promptHash,
    sha256({
      state,
      questions: questions.SYSTEM_ONE_QUESTIONS,
      specVersion: questions.SYSTEM_ONE_SPEC_VERSION,
    }),
  );
});

test("bash commands are parsed and analysed; other requests carry no command analysis", async () => {
  const input = bashInput();
  const { envelope } = await adapter.prepare(input, textModel);
  const parsed = parser.parseCommand(input.request.metadata.command);
  assert.deepEqual(envelope.parsedCommand, parsed);
  assert.deepEqual(
    envelope.capability,
    analyzer.analyzeCapability(parsed, input.directory, input.worktree),
  );
  const edit = bashInput();
  edit.request.permission = "edit";
  const array = bashInput();
  array.request.metadata.command = ["git", "status"];
  const prepared = await Promise.all(
    [edit, array].map((other) => adapter.prepare(other, textModel)),
  );
  for (const { envelope: other } of prepared) {
    assert(!("parsedCommand" in other));
    assert(!("capability" in other));
  }
});

test("the adapter's parsers are the core's decision and System One parsers", async () => {
  const decisions = await core("src/modules/decision/decision.ts");
  const review = await core("src/modules/reviewer/services/review.ts");
  const { config } = await adapter.prepare(bashInput(), textModel);
  const text = JSON.stringify({ version: 2, outcome: "deny" });
  assert.deepEqual(adapter.parse(text), decisions.parseDecisionFromText(text));
  const object = JSON.parse(text);
  assert.deepEqual(
    adapter.parseObject(object),
    decisions.parseDecision(object),
  );
  const answer = { model: "jev-1", answers: {} };
  assert.deepEqual(
    adapter.parseSystemOne(answer, config),
    review.parseSystemOneReview(answer, config),
  );
  assert.deepEqual(adapter.promptVersion, policy.REVIEWER_PROMPT_VERSION);
});

test("the adapter's parsers count a missing version as 2", () => {
  const missing = decision("allow");
  delete missing.version;
  assert.equal(adapter.parse(JSON.stringify(missing))?.version, 2);
  assert.equal(adapter.parseObject(missing)?.version, 2);
  const wrong = decision("allow", { version: 1 });
  assert.equal(adapter.parse(JSON.stringify(wrong))?.version, undefined);
  assert.equal(adapter.parseObject(wrong)?.version, undefined);
});

test("a Jev answer parses under each example System One profile", async () => {
  for (const [file, returned, expected] of [
    [
      "models.system-one.example.json",
      "jev-1.13-free",
      "opencode/jev-1.13-free",
    ],
    [
      "models.system-one-commandcode.example.json",
      "typesafe/jev",
      "commandcode/typesafe/jev",
    ],
    [
      "models.system-one-openrouter.example.json",
      "cloudflare/clef",
      "openrouter/cloudflare/clef",
    ],
  ]) {
    const { models } = JSON.parse(
      await readFile(new URL(`../examples/${file}`, import.meta.url), "utf8"),
    );
    const { config } = await adapter.prepare(
      bashInput(),
      validateModel(
        resolveSystemOneModel(models[0], adapter.systemOneProviders),
      ),
    );
    assert.equal(config.model, expected);
    const parsed = adapter.parseSystemOne(
      { model: returned, answers: allowAnswers() },
      config,
    );
    assert.equal(parsed?.decision.outcome, "allow", file);
  }
});

test("a Jev answer parses for an endpoint outside the provider table", async () => {
  for (const [model, endpoint, apiKeyEnv, returned, expected] of [
    [
      "jev-1.13",
      "https://opencode.ai/zen/v1",
      "OPENCODE_API_KEY",
      "jev-1.13",
      "opencode/jev-1.13",
    ],
    [
      "jev-1.13",
      "https://proxy.example.com",
      "TYPESAFE_API_KEY",
      "jev-1.13",
      "typesafe-ai/jev-1.13",
    ],
    [
      "jev-1.13",
      "https://proxy.example.com",
      "UNLISTED_KEY",
      "jev-1.13",
      "typesafe-ai/jev-1.13",
    ],
    [
      "typesafe/jev",
      "https://proxy.example.com",
      "CMD_API_KEY",
      "typesafe/jev",
      "commandcode/typesafe/jev",
    ],
  ]) {
    const { config } = await adapter.prepare(
      bashInput(),
      validateModel({
        id: "profile",
        model,
        endpoint,
        apiKeyEnv,
        transport: "system-one",
        format: "system_one",
      }),
    );
    assert.equal(config.model, expected, endpoint);
    const parsed = adapter.parseSystemOne(
      { model: returned, answers: allowAnswers() },
      config,
    );
    assert.equal(parsed?.decision.outcome, "allow", `${endpoint} ${apiKeyEnv}`);
  }
});
