import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { requestSystemOne } from "../lib/system-one.mjs";
import { resolveSystemOneModel } from "../lib/system-one-provider.mjs";
import { adapter, allowAnswers, bashInput } from "./plugin-fixtures.mjs";

const model = {
  model: "jev-1.13-free",
  endpoint: "https://opencode.ai/zen",
  apiKeyEnv: "PRB_SYSTEM_ONE_TEST_KEY",
};

test("System One transport sends only typed state and questions", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  let request;
  try {
    const result = await requestSystemOne(
      model,
      {
        systemOne: {
          state: {
            trustedPolicy: { reviewer: "policy", tenant: "tenant" },
            untrustedEvidence: "evidence",
          },
          questions: {
            outcome: {
              type: "choice",
              instructions: "Decide",
              criteria: { allow: "allow", deny: "deny" },
            },
          },
        },
      },
      {
        fetchImpl: async (url, options) => {
          request = {
            url: String(url),
            options,
            body: JSON.parse(String(options.body)),
          };
          return new Response(
            JSON.stringify({
              model: "jev-1.13-free",
              answers: {
                outcome: {
                  type: "choice",
                  choice: "deny",
                  confidence: 0.9,
                  probabilities: { allow: 0.1, deny: 0.9 },
                },
              },
              usage: { input_tokens: 12, output_tokens: 4 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );
    assert(result.ok);
    assert.equal(request.url, "https://opencode.ai/zen/v1/systemone");
    assert.equal(request.body.model, "jev-1.13-free");
    assert.deepEqual(request.body.state, {
      trustedPolicy: { reviewer: "policy", tenant: "tenant" },
      untrustedEvidence: "evidence",
    });
    assert.deepEqual(Object.keys(request.body.questions), ["outcome"]);
    assert.equal(
      new Headers(request.options.headers).get("authorization"),
      "Bearer synthetic-test-credential",
    );
    assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 4 });
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("Command Code System One profile uses its provider endpoint and model ID", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  try {
    let request;
    const result = await requestSystemOne(
      {
        ...model,
        model: "typesafe/jev",
        endpoint: "https://api.commandcode.ai/provider",
      },
      {
        systemOne: {
          state: "evidence",
          questions: { outcome: { type: "noul", instructions: "Safe?" } },
        },
      },
      {
        fetchImpl: async (url, options) => {
          request = {
            url: String(url),
            body: JSON.parse(String(options.body)),
          };
          return Response.json({
            model: "typesafe/jev",
            answers: { outcome: { type: "noul", noul: 0.9 } },
            usage: { input_tokens: 10, output_tokens: 0 },
          });
        },
      },
    );
    assert(result.ok);
    assert.equal(
      request.url,
      "https://api.commandcode.ai/provider/v1/systemone",
    );
    assert.equal(request.body.model, "typesafe/jev");
    assert.equal(result.returnedModel, "typesafe/jev");
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("System One transport redacts a credential echoed by an error", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  try {
    const result = await requestSystemOne(
      model,
      { systemOne: { state: {}, questions: {} } },
      {
        fetchImpl: async () =>
          new Response("synthetic-test-credential", {
            status: 401,
            headers: { "content-type": "text/plain" },
          }),
      },
    );
    assert(!result.ok);
    assert(!result.error.includes("synthetic-test-credential"));
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("system-one key shape", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "not-a-key-SECRET";
  try {
    const { keyShape } = adapter.systemOneProviders.openrouter;
    let calls = 0;
    const result = await requestSystemOne(
      model,
      { systemOne: { state: {}, questions: {} } },
      {
        keyShape,
        fetchImpl: async () => {
          calls++;
          return Response.json({});
        },
      },
    );
    assert.equal(result.ok, false);
    assert.equal(result.status, null);
    assert.equal(result.error, keyShape.message);
    assert(!result.error.includes("SECRET"));
    assert.equal(calls, 0);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("a key that matches the shape is sent", async () => {
  const key = `sk-or-v1-${"a1".repeat(32)}`;
  process.env.PRB_SYSTEM_ONE_TEST_KEY = key;
  try {
    let sent;
    await requestSystemOne(
      model,
      {
        systemOne: {
          state: "evidence",
          questions: { outcome: { type: "noul", instructions: "Safe?" } },
        },
      },
      {
        keyShape: adapter.systemOneProviders.openrouter.keyShape,
        fetchImpl: async (_url, options) => {
          sent = new Headers(options.headers).get("authorization");
          return Response.json({});
        },
      },
    );
    assert.equal(sent, `Bearer ${key}`);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("a provider profile's key is trimmed before the shape check, as the plugin does", async () => {
  const key = `sk-or-v1-${"a1".repeat(32)}`;
  process.env.PRB_SYSTEM_ONE_TEST_KEY = ` ${key}\n`;
  try {
    let sent;
    await requestSystemOne(
      { ...model, provider: "openrouter" },
      {
        systemOne: {
          state: "evidence",
          questions: { outcome: { type: "noul", instructions: "Safe?" } },
        },
      },
      {
        keyShape: { pattern: /^sk-or-v1-[0-9a-f]+$/, message: "bad shape" },
        fetchImpl: async (_url, options) => {
          sent = new Headers(options.headers).get("authorization");
          return Response.json({});
        },
      },
    );
    assert.equal(sent, `Bearer ${key}`);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});

test("returned model", async () => {
  const clef = resolveSystemOneModel(
    {
      id: "clef",
      provider: "openrouter",
      model: "cloudflare/clef",
      transport: "system-one",
      format: "system_one",
    },
    adapter.systemOneProviders,
  );
  const { config } = await adapter.prepare(bashInput(), clef);
  assert.equal(config.model, "openrouter/cloudflare/clef");
  const answer = (returned) => ({ model: returned, answers: allowAnswers() });
  assert(adapter.parseSystemOne(answer("cloudflare/clef-20261101"), config));
  assert.equal(
    adapter.parseSystemOne(answer("cloudflare/clef-flash"), config),
    undefined,
  );
});

const attributionHeaders = [
  "http-referer",
  "x-openrouter-title",
  "x-openrouter-categories",
];
const openRouterSystemOneModel = {
  ...model,
  endpoint: "https://openrouter.ai/api",
};
const gatewaySystemOneModel = {
  ...model,
  endpoint: "https://llm-gateway.example.com",
};
const systemOnePrepared = {
  systemOne: {
    state: "evidence",
    questions: { outcome: { type: "noul", instructions: "Safe?" } },
  },
};
const captureSystemOne = async (profile) => {
  let request;
  const result = await requestSystemOne(profile, systemOnePrepared, {
    fetchImpl: async (url, options) => {
      request = {
        url: String(url),
        headers: new Headers(options.headers),
        body: JSON.parse(String(options.body)),
      };
      return Response.json({
        model: profile.model,
        answers: { outcome: { type: "noul", noul: 0.9 } },
        usage: { input_tokens: 10, output_tokens: 0 },
      });
    },
  });
  assert(result.ok);
  return request;
};
test("System One sends OpenRouter attribution headers with an unchanged request", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  try {
    const openRouter = await captureSystemOne(openRouterSystemOneModel);
    const gateway = await captureSystemOne(gatewaySystemOneModel);
    assert.equal(openRouter.url, "https://openrouter.ai/api/v1/systemone");
    assert.equal(
      openRouter.headers.get("HTTP-Referer"),
      "https://github.com/noppu-labs/opencode-permission-reviewer",
    );
    assert.equal(
      openRouter.headers.get("X-OpenRouter-Title"),
      "Noppu Permission Reviewer",
    );
    assert.equal(openRouter.headers.get("X-OpenRouter-Categories"), "security");
    const remaining = Object.fromEntries(
      [...openRouter.headers].filter(
        ([name]) => !attributionHeaders.includes(name),
      ),
    );
    assert.deepEqual(remaining, Object.fromEntries(gateway.headers));
    assert.deepEqual(openRouter.body, gateway.body);
    assert.equal(openRouter.body.model, openRouterSystemOneModel.model);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});
test("a gateway endpoint receives none of the OpenRouter attribution headers in System One", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  try {
    const gateway = await captureSystemOne(gatewaySystemOneModel);
    assert.equal(gateway.url, "https://llm-gateway.example.com/v1/systemone");
    for (const name of [
      "HTTP-Referer",
      "X-OpenRouter-Title",
      "X-OpenRouter-Categories",
    ])
      assert.equal(gateway.headers.get(name), null);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
  }
});
test("System One rejects a redirect without requesting its target", async () => {
  process.env.PRB_SYSTEM_ONE_TEST_KEY = "synthetic-test-credential";
  let targetRequests = 0;
  let redirectRequests = 0;
  const target = createServer((_req, res) => {
    targetRequests++;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        model: "jev-1.13-free",
        answers: { outcome: { type: "noul", noul: 0.9 } },
        usage: { input_tokens: 10, output_tokens: 0 },
      }),
    );
  });
  await new Promise((r) => target.listen(0, "127.0.0.1", r));
  const redirect = createServer((_req, res) => {
    redirectRequests++;
    res.writeHead(302, {
      Location: `http://127.0.0.1:${target.address().port}/target`,
    });
    res.end();
  });
  await new Promise((r) => redirect.listen(0, "127.0.0.1", r));
  try {
    const profile = {
      ...model,
      endpoint: `http://127.0.0.1:${redirect.address().port}`,
    };
    for (const options of [{}, { fetchImpl: fetch }]) {
      const result = await requestSystemOne(
        profile,
        systemOnePrepared,
        options,
      );
      assert.equal(result.ok, false);
    }
    assert.equal(redirectRequests, 2);
    assert.equal(targetRequests, 0);
  } finally {
    delete process.env.PRB_SYSTEM_ONE_TEST_KEY;
    await new Promise((r) => redirect.close(r));
    await new Promise((r) => target.close(r));
  }
});
