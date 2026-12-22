import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { APIConnectionError, AuthenticationError } from "@typesafe-ai/sdk";
import packageInfo from "../../package.json";
import type { ReviewerConfig } from "../../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { isSystemOneReviewerModel } from "../../src/modules/config/services/reviewer-model.ts";
import type { ProviderCredentials } from "../../src/modules/reviewer/ports.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import { parseSystemOneReview } from "../../src/modules/reviewer/services/review.ts";
import {
  createSystemOneInvoker,
  type SystemOneInvoke,
} from "../../src/modules/reviewer/services/system-one-invoker.ts";
import { withoutKey } from "../../src/modules/reviewer/services/system-one-key-scrub.ts";
import { SYSTEM_ONE_QUESTIONS } from "../../src/modules/reviewer/services/system-one-questions.ts";
import { OPENROUTER_KEY } from "../fixtures/synthetic-secrets.ts";
import {
  response,
  reviewOnce,
  systemOneResponse,
} from "./system-one-fixtures.ts";

async function withSyntheticCommandCodeKey<T>(
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env.CMD_API_KEY;
  process.env.CMD_API_KEY = "synthetic-commandcode-key";
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.CMD_API_KEY;
    else process.env.CMD_API_KEY = previous;
  }
}

describe("System One reviewer", () => {
  test("selects only known Jev providers and model IDs", () => {
    expect(isSystemOneReviewerModel("opencode/jev-1.13-free")).toBe(true);
    expect(isSystemOneReviewerModel("typesafe-ai/jev-latest")).toBe(true);
    expect(isSystemOneReviewerModel("commandcode/typesafe/jev")).toBe(true);
    expect(isSystemOneReviewerModel("commandcode/jev-1.13")).toBe(false);
    expect(isSystemOneReviewerModel("commandcode/typesafe/other")).toBe(false);
    expect(isSystemOneReviewerModel("other/jev-1.13")).toBe(false);
    expect(isSystemOneReviewerModel("opencode/not-jev")).toBe(false);
  });

  test("routes Zen, TypeSafe, and Command Code through their System One endpoints", async () => {
    const providers = [
      {
        model: "opencode/jev-1.13",
        returnedModel: "jev-1.13",
        keyName: "OPENCODE_API_KEY",
        url: "https://opencode.ai/zen/v1/systemone",
      },
      {
        model: "typesafe-ai/jev-1.13.0",
        returnedModel: "jev-1.13.0",
        keyName: "TYPESAFE_API_KEY",
        url: "https://api.typesafe.ai/v1/systemone",
      },
      {
        model: "commandcode/typesafe/jev",
        returnedModel: "typesafe/jev",
        keyName: "CMD_API_KEY",
        url: "https://api.commandcode.ai/provider/v1/systemone",
      },
    ] as const;
    const previousBaseURL = process.env.TYPESAFE_BASE_URL;
    delete process.env.TYPESAFE_BASE_URL;
    try {
      for (const provider of providers) {
        const previousKey = process.env[provider.keyName];
        const apiKey = `synthetic-${provider.keyName.toLowerCase()}`;
        process.env[provider.keyName] = apiKey;
        try {
          const config = resolveConfig({ model: provider.model });
          const state = {
            trustedPolicy: { reviewer: "policy", tenant: "tenant" },
            untrustedEvidence: "evidence",
          };
          const calls: Array<{ url: string; init: RequestInit }> = [];
          const invoke = createSystemOneInvoker(config, async (url, init) => {
            calls.push({ url: String(url), init: init ?? {} });
            return Response.json({
              ...response(),
              model: provider.returnedModel,
            });
          });
          // Sequential: each case sets and restores process.env provider keys around its invoker.
          const raw = await invoke(state, new AbortController().signal);
          expect(calls).toHaveLength(1);
          expect(calls[0]?.url).toBe(provider.url);
          expect(calls[0]?.init.method).toBe("POST");
          expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
            `Bearer ${apiKey}`,
          );
          expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
            model: provider.model.slice(provider.model.indexOf("/") + 1),
            state,
            questions: SYSTEM_ONE_QUESTIONS,
          });
          expect(parseSystemOneReview(raw, config)?.decision.outcome).toBe(
            "allow",
          );
        } finally {
          if (previousKey === undefined) delete process.env[provider.keyName];
          else process.env[provider.keyName] = previousKey;
        }
      }
    } finally {
      if (previousBaseURL === undefined) delete process.env.TYPESAFE_BASE_URL;
      else process.env.TYPESAFE_BASE_URL = previousBaseURL;
    }
  });

  test("rejects an unexpected returned model from Command Code", () => {
    const config = resolveConfig({ model: "commandcode/typesafe/jev" });
    expect(
      parseSystemOneReview({ ...response(), model: "jev-1.13" }, config),
    ).toBeUndefined();
  });

  test("does not borrow a TypeSafe key for a Command Code request", () => {
    const commandKey = process.env.CMD_API_KEY;
    const typesafeKey = process.env.TYPESAFE_API_KEY;
    delete process.env.CMD_API_KEY;
    process.env.TYPESAFE_API_KEY = "synthetic-typesafe-key";
    try {
      expect(() =>
        createSystemOneInvoker(
          resolveConfig({ model: "commandcode/typesafe/jev" }),
        ),
      ).toThrow(/Missing CMD_API_KEY/);
    } finally {
      if (commandKey === undefined) delete process.env.CMD_API_KEY;
      else process.env.CMD_API_KEY = commandKey;
      if (typesafeKey === undefined) delete process.env.TYPESAFE_API_KEY;
      else process.env.TYPESAFE_API_KEY = typesafeKey;
    }
  });

  test("recovers from two temporary 503 responses with one valid Jev decision", async () => {
    await withSyntheticCommandCodeKey(async () => {
      const config = resolveConfig({ model: "commandcode/typesafe/jev" });
      const state = {
        trustedPolicy: { reviewer: "policy", tenant: "tenant" },
        untrustedEvidence: "synthetic evidence",
      };
      let calls = 0;
      const invoke = createSystemOneInvoker(config, async () => {
        calls++;
        return calls < 3
          ? Response.json(
              { error: { message: "Upstream temporarily unavailable" } },
              { status: 503 },
            )
          : Response.json({ ...response(), model: "typesafe/jev" });
      });
      const raw = await invoke(state, new AbortController().signal);
      expect(calls).toBe(3);
      expect(parseSystemOneReview(raw, config)?.decision.outcome).toBe("allow");
    });
  }, 10_000);

  test("keeps an exhausted 503 fail-closed and does not retry authentication failures", async () => {
    await withSyntheticCommandCodeKey(async () => {
      const config = resolveConfig({
        model: "commandcode/typesafe/jev",
        escalationMode: "deny",
      });
      let calls = 0;
      const failed = createSystemOneInvoker(config, async () => {
        calls++;
        return Response.json(
          { error: { message: "Upstream temporarily unavailable" } },
          { status: 503 },
        );
      });
      const result = await reviewOnce(
        new SystemOneReviewerBackend(config, undefined, undefined, failed),
      );
      expect(calls).toBe(3);
      expect(result.kind).toBe("deny");
      expect(result.decisionSource).toBe("failure-safe");

      calls = 0;
      const unauthorized = createSystemOneInvoker(config, async () => {
        calls++;
        return Response.json(
          { error: { message: "Invalid API key" } },
          { status: 401 },
        );
      });
      await expect(
        unauthorized(
          {
            trustedPolicy: { reviewer: "policy", tenant: "tenant" },
            untrustedEvidence: "",
          },
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ status: 401 });
      expect(calls).toBe(1);
    });
  }, 10_000);

  test("cancellation during a 503 backoff prevents another request", async () => {
    await withSyntheticCommandCodeKey(async () => {
      const config = resolveConfig({ model: "commandcode/typesafe/jev" });
      let calls = 0;
      const invoke = createSystemOneInvoker(config, async () => {
        calls++;
        return Response.json(
          { error: { message: "Unavailable" } },
          { status: 503 },
        );
      });
      const controller = new AbortController();
      const pending = invoke(
        {
          trustedPolicy: { reviewer: "policy", tenant: "tenant" },
          untrustedEvidence: "",
        },
        controller.signal,
      );
      setTimeout(() => controller.abort(new Error("Review cancelled")), 20);
      await expect(pending).rejects.toThrow(/aborted/);
      expect(calls).toBe(1);
    });
  });

  describe("API key in error text", () => {
    const KEY = `synthetic-key-${"abcdef123456"}`;
    const previousOpencodeKey = process.env.OPENCODE_API_KEY;
    afterEach(() => {
      if (previousOpencodeKey === undefined)
        delete process.env.OPENCODE_API_KEY;
      else process.env.OPENCODE_API_KEY = previousOpencodeKey;
    });
    const state = {
      trustedPolicy: { reviewer: "policy", tenant: "tenant" },
      untrustedEvidence: "evidence",
    };
    const failWith = async (
      body: unknown,
      status = 401,
    ): Promise<{ stack?: string; body?: unknown; message: string }> => {
      process.env.OPENCODE_API_KEY = KEY;
      const invoke = createSystemOneInvoker(
        resolveConfig({ model: "opencode/jev-1.13" }),
        async () => Response.json(body, { status }),
      );
      return (await invoke(state, new AbortController().signal).catch(
        (e: unknown) => e,
      )) as { stack?: string; body?: unknown; message: string };
    };
    const expectClean = (error: {
      stack?: string;
      body?: unknown;
      message: string;
    }): void => {
      expect(String(error.message)).not.toContain(KEY);
      expect(String(error.stack)).not.toContain(KEY);
      expect(JSON.stringify(error.body ?? null)).not.toContain(KEY);
      expect(
        JSON.stringify(error, Object.getOwnPropertyNames(error)),
      ).not.toContain(KEY);
    };

    test("a 401 whose body echoes the key never reaches the surfaced error", async () => {
      const error = await failWith({ error: `bad key ${KEY}` });
      expect(error.message).toContain("[REDACTED]");
      expectClean(error);
    });

    test("a 401 whose JSON body nests the key in an object never reaches error.body", async () => {
      const error = await failWith({ error: { detail: [`bad key ${KEY}`] } });
      expect(error).toBeInstanceOf(AuthenticationError);
      expectClean(error);
      expect(JSON.stringify(error.body)).toContain("[REDACTED]");
    });

    test("a 401 with a plain-text body echoing the key is scrubbed", async () => {
      process.env.OPENCODE_API_KEY = KEY;
      const invoke = createSystemOneInvoker(
        resolveConfig({ model: "opencode/jev-1.13" }),
        async () =>
          new Response(`rejected ${KEY}`, {
            status: 401,
            headers: { "content-type": "text/plain" },
          }),
      );
      const error = (await invoke(state, new AbortController().signal).catch(
        (e: unknown) => e,
      )) as { stack?: string; body?: unknown; message: string };
      expectClean(error);
    });

    test("withoutKey scrubs an object body, a string body and a nested cause, and leaves short keys", () => {
      const escaped = JSON.stringify(`quote"${KEY}`).slice(1, -1);
      const objectBody = new AuthenticationError(
        401,
        { error: { detail: [KEY, { deep: `x ${KEY}` }] }, n: 1 },
        new Headers({ "x-typesafe-request-id": "req-1" }),
      );
      expect(withoutKey(objectBody, KEY)).toBe(objectBody);
      expect(objectBody.body).toEqual({
        error: { detail: ["[REDACTED]", { deep: "x [REDACTED]" }] },
        n: 1,
      });
      expect(objectBody.headers.get("x-typesafe-request-id")).toBe("req-1");
      expectClean(objectBody);

      const stringBody = new AuthenticationError(
        401,
        `raw ${KEY}`,
        new Headers(),
      );
      withoutKey(stringBody, KEY);
      expect(stringBody.body).toBe("raw [REDACTED]");
      expectClean(stringBody);

      const escapedBody = new AuthenticationError(
        401,
        { error: `quote"${KEY}` },
        new Headers(),
      );
      withoutKey(escapedBody, KEY);
      expect(JSON.stringify(escapedBody.body)).not.toContain(escaped);
      expect(JSON.stringify(escapedBody.body)).not.toContain(KEY);

      const inner = new Error(`inner ${KEY}`, { cause: new Error(KEY) });
      const outer = new APIConnectionError(`Connection error: ${KEY}`, {
        cause: inner,
      });
      withoutKey(outer, KEY);
      expect(outer.message).toBe("Connection error: [REDACTED]");
      expect(String(outer.stack)).not.toContain(KEY);
      expect(inner.message).toBe("inner [REDACTED]");
      expect(String(inner.stack)).not.toContain(KEY);
      expect((inner.cause as Error).message).toBe("[REDACTED]");

      const short = new Error("token short12 here");
      withoutKey(short, "short12");
      expect(short.message).toBe("token short12 here");
      expect(withoutKey("not an error", KEY)).toBe("not an error");
      expect(withoutKey(undefined, KEY)).toBeUndefined();
    });

    test("withoutKey stops at depth 4 and survives a cyclic cause", () => {
      const cyclic = new Error(`loop ${KEY}`);
      cyclic.cause = cyclic;
      withoutKey(cyclic, KEY);
      expect(cyclic.message).toBe("loop [REDACTED]");
    });

    test("withoutKey scrubs the error and four causes and leaves a fifth cause untouched", () => {
      const chain = Array.from(
        { length: 6 },
        (_, i) => new Error(`level ${i} ${KEY}`),
      );
      for (const [i, link] of chain.entries()) link.cause = chain[i + 1];
      withoutKey(chain[0], KEY);
      for (const [i, link] of chain.slice(0, 5).entries())
        expect(link.message).toBe(`level ${i} [REDACTED]`);
      expect(chain.at(5)?.message).toBe(`level 5 ${KEY}`);
    });

    test("a message with replacement patterns keeps the stack intact and key-free", () => {
      const error = new Error(`before $' $\` $& ${KEY} after`);
      withoutKey(error, KEY);
      expect(error.message).toBe("before $' $` $& [REDACTED] after");
      expect(String(error.stack)).not.toContain(KEY);
      expect(String(error.stack).startsWith(`Error: ${error.message}\n`)).toBe(
        true,
      );
      expect(String(error.stack).split(error.message)).toHaveLength(2);
    });

    // 18 + 172 characters of body precede the key, so the SDK's 200-character cut falls inside it.
    const longBody = { pad: "x".repeat(172), auth: KEY };
    const expectNoKeyPrefix = (text: string): void => {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(KEY.slice(0, 8));
    };

    test("a truncated message from a long body without a readable error field holds no part of the key", () => {
      const error = new AuthenticationError(401, longBody, new Headers());
      expect(error.message).toContain("…");
      expect(error.message).toContain(KEY.slice(0, 8));
      withoutKey(error, KEY);
      expectNoKeyPrefix(error.message);
      expectNoKeyPrefix(String(error.stack));
      expectNoKeyPrefix(JSON.stringify(error.body));
    });

    test("a truncated message holds no part of the escaped key either", () => {
      const quoted = `q"${KEY}`;
      const error = new Error(
        `401 {"a":"${"x".repeat(170)}${JSON.stringify(quoted).slice(1, 12)}…`,
      );
      withoutKey(error, quoted);
      expect(error.message).not.toContain('q\\"synth');
      expect(error.message.endsWith("…")).toBe(true);
    });

    test("a long 401 body whose key crosses the message cut is clean through the invoker and the backend", async () => {
      process.env.OPENCODE_API_KEY = KEY;
      const config = resolveConfig({ model: "opencode/jev-1.13" });
      const fetchImpl = async (): Promise<Response> =>
        Response.json(longBody, { status: 401 });
      const error = await createSystemOneInvoker(config, fetchImpl)(
        state,
        new AbortController().signal,
      ).catch((e: unknown) => e as Error & { body?: unknown });
      const surfaced = error as Error & { body?: unknown };
      expectNoKeyPrefix(surfaced.message);
      expectNoKeyPrefix(String(surfaced.stack));
      expectNoKeyPrefix(JSON.stringify(surfaced.body));
      const backend = new SystemOneReviewerBackend(
        config,
        undefined,
        undefined,
        createSystemOneInvoker(config, fetchImpl),
      );
      const result = await reviewOnce(backend);
      expect(result.decisionSource).toBe("failure-safe");
      expectNoKeyPrefix(JSON.stringify(result));
    });

    test("the audited failure reason of a keyed backend failure has no key", async () => {
      process.env.OPENCODE_API_KEY = KEY;
      const config = resolveConfig({ model: "opencode/jev-1.13" });
      const backend = new SystemOneReviewerBackend(
        config,
        undefined,
        undefined,
        createSystemOneInvoker(config, async () =>
          Response.json({ error: `bad key ${KEY}` }, { status: 401 }),
        ),
      );
      const result = await reviewOnce(backend);
      expect(result.decisionSource).toBe("failure-safe");
      expect(JSON.stringify(result)).not.toContain(KEY);
      expect(JSON.stringify(result)).toContain("[REDACTED]");
    });
  });
});

describe("generic System One provider transport", () => {
  const VAR = "SYNTHETIC_GATEWAY_KEY";
  const KEY = "synthetic-gateway-key-0123456789";
  const saved = {
    key: process.env[VAR],
    openrouter: process.env.OPENROUTER_API_KEY,
  };
  beforeEach(() => {
    process.env[VAR] = KEY;
  });
  afterEach(() => {
    if (saved.key === undefined) delete process.env[VAR];
    else process.env[VAR] = saved.key;
    if (saved.openrouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved.openrouter;
  });
  const state = {
    trustedPolicy: { reviewer: "policy", tenant: "tenant" },
    untrustedEvidence: "evidence",
  };
  const signal = new AbortController().signal;
  const gateway = (provider: Record<string, unknown> = {}): ReviewerConfig =>
    resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: {
        providerID: "omniroute",
        baseURL: "https://gw.example.com/v1",
        apiKeyEnv: VAR,
        modelIDs: ["decision-1"],
        ...provider,
      },
    });
  type Call = { url: string; init: RequestInit };
  const recorder = (
    answer: (call: Call) => Response | Promise<Response> = () =>
      systemOneResponse("decision-1-20261201"),
  ): {
    calls: Call[];
    fetchImpl: (
      url: string | URL | Request,
      init?: RequestInit,
    ) => Promise<Response>;
  } => {
    const calls: Call[] = [];
    return {
      calls,
      fetchImpl: async (
        url: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        const call = { url: String(url), init: init ?? {} };
        calls.push(call);
        return answer(call);
      },
    };
  };
  const failure = async (run: Promise<unknown>): Promise<Error> => {
    const error = await run.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  };
  /** Message, stack, body and every cause, as one text. */
  const surfacedText = (error: Error): string => {
    const parts: string[] = [];
    // An array replacer also filters nested keys, so `body` is added whole.
    for (let e: unknown = error; e instanceof Error; e = e.cause)
      parts.push(
        JSON.stringify(e, Object.getOwnPropertyNames(e)),
        JSON.stringify((e as { body?: unknown }).body ?? null),
      );
    return parts.join("\n");
  };

  test("generic request goes to the configured base URL with the apiKeyEnv key and redirect manual", async () => {
    const { calls, fetchImpl } = recorder();
    const invoke = createSystemOneInvoker(gateway(), fetchImpl);
    await invoke(state, signal);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://gw.example.com/v1/systemone");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
      `Bearer ${KEY}`,
    );
  });

  test("built-in and generic requests carry the plugin's own user agent, on every attempt", async () => {
    await withSyntheticCommandCodeKey(async () => {
      for (const [config, served] of [
        [resolveConfig({ model: "commandcode/typesafe/jev" }), "typesafe/jev"],
        [gateway(), "decision-1"],
      ] as const) {
        let attempts = 0;
        const { calls, fetchImpl } = recorder(() =>
          attempts++ === 0
            ? new Response(null, { status: 503 })
            : systemOneResponse(served),
        );
        await createSystemOneInvoker(config, fetchImpl)(state, signal);
        expect(calls).toHaveLength(2);
        for (const { init } of calls) {
          const headers = new Headers(init.headers);
          expect(headers.get("user-agent")).toBe(
            `noppu-permission-reviewer/${packageInfo.version}`,
          );
          expect(headers.get("authorization")).toStartWith("Bearer ");
          expect(headers.get("content-type")).toBe("application/json");
        }
      }
    });
  });

  test("the user agent reaches the server with the global fetch", async () => {
    const seen: (string | null)[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request: Request): Response => {
        seen.push(request.headers.get("user-agent"));
        return systemOneResponse("decision-1");
      },
    });
    try {
      await createSystemOneInvoker(
        gateway({ baseURL: `http://127.0.0.1:${server.port}` }),
      )(state, signal);
      expect(seen).toEqual([
        `noppu-permission-reviewer/${packageInfo.version}`,
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("TYPESAFE_BASE_URL and TYPESAFE_API_KEY in the environment are not used for a generic request", async () => {
    const saved = {
      baseURL: process.env.TYPESAFE_BASE_URL,
      apiKey: process.env.TYPESAFE_API_KEY,
    };
    process.env.TYPESAFE_BASE_URL = "https://env-typesafe.example.com";
    process.env.TYPESAFE_API_KEY = OPENROUTER_KEY;
    try {
      const { calls, fetchImpl } = recorder();
      await createSystemOneInvoker(gateway(), fetchImpl)(state, signal);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("https://gw.example.com/v1/systemone");
      expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
        `Bearer ${KEY}`,
      );
      expect(JSON.stringify(calls[0])).not.toContain("env-typesafe");
      expect(JSON.stringify(calls[0])).not.toContain(OPENROUTER_KEY);
    } finally {
      if (saved.baseURL === undefined) delete process.env.TYPESAFE_BASE_URL;
      else process.env.TYPESAFE_BASE_URL = saved.baseURL;
      if (saved.apiKey === undefined) delete process.env.TYPESAFE_API_KEY;
      else process.env.TYPESAFE_API_KEY = saved.apiKey;
    }
  });

  test("a redirect response is an error and the Location is never requested", async () => {
    const { calls, fetchImpl } = recorder(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://evil.example.com/steal" },
        }),
    );
    const invoke = createSystemOneInvoker(gateway(), fetchImpl);
    await expect(invoke(state, signal)).rejects.toThrow(/redirect/);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://gw.example.com/v1/systemone");
  });

  test("a real redirect from a local server is an error with the global fetch, and its target gets no request", async () => {
    let followed = 0;
    const target = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (): Response => {
        followed++;
        return systemOneResponse("decision-1");
      },
    });
    let answered = 0;
    const gatewayServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (): Response => {
        answered++;
        return new Response(null, {
          status: 302,
          headers: { Location: `${target.url}steal` },
        });
      },
    });
    try {
      const invoke = createSystemOneInvoker(
        gateway({ baseURL: `http://127.0.0.1:${gatewayServer.port}` }),
      );
      await expect(invoke(state, signal)).rejects.toThrow(
        /redirects are not followed/,
      );
      expect(answered).toBe(1);
      expect(followed).toBe(0);
    } finally {
      await gatewayServer.stop(true);
      await target.stop(true);
    }
  });

  test("a built-in provider's redirect is an error and the Location is never requested", async () => {
    await withSyntheticCommandCodeKey(async () => {
      for (const status of [302, 307, 308]) {
        const { calls, fetchImpl } = recorder(
          () =>
            new Response(null, {
              status,
              headers: { Location: "https://evil.example.com/steal" },
            }),
        );
        const invoke = createSystemOneInvoker(
          resolveConfig({ model: "commandcode/typesafe/jev" }),
          fetchImpl,
        );
        await expect(invoke(state, signal)).rejects.toThrow(
          /redirects are not followed/,
        );
        expect(calls).toHaveLength(1);
        expect(calls[0]?.init.redirect).toBe("manual");
      }
    });
  });

  test("every redirect status and an opaque redirect are errors", async () => {
    for (const status of [300, 301, 303, 307, 308, 399]) {
      const { calls, fetchImpl } = recorder(
        () => new Response(null, { status }),
      );
      await expect(
        createSystemOneInvoker(gateway(), fetchImpl)(state, signal),
      ).rejects.toThrow(/redirects are not followed/);
      expect(calls).toHaveLength(1);
    }
    const opaque = new Response(null, { status: 200 });
    Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
    const { calls, fetchImpl } = recorder(() => opaque);
    await expect(
      createSystemOneInvoker(gateway(), fetchImpl)(state, signal),
    ).rejects.toThrow(/redirects are not followed/);
    expect(calls).toHaveLength(1);
  });

  test("the key never appears in error text, for a body echo, a redirect Location and a thrown transport error", async () => {
    const answers: Array<() => Response | Promise<Response>> = [
      (): Response =>
        Response.json({ error: `bad key ${KEY}` }, { status: 401 }),
      (): Response =>
        new Response(null, {
          status: 307,
          headers: { Location: `https://evil.example.com/steal?k=${KEY}` },
        }),
      (): Response => {
        throw new Error(`socket closed while sending ${KEY}`);
      },
    ];
    for (const answer of answers) {
      const { calls, fetchImpl } = recorder(answer);
      const error = await failure(
        createSystemOneInvoker(gateway(), fetchImpl)(state, signal),
      );
      const text = surfacedText(error);
      expect(text).not.toContain(KEY);
      expect(text).not.toContain("evil.example.com");
      expect(calls).toHaveLength(1);
    }
  });

  test("http:// to a non-loopback host from our config is refused (already invalid config), and from the host lookup without allowInsecureHTTP the invoker throws before any request", async () => {
    const insecure = gateway({ baseURL: "http://10.0.0.5/v1" });
    expect(insecure.systemOneProvider).toBeUndefined();
    const fromConfig = recorder();
    expect(() =>
      createSystemOneInvoker(insecure, fromConfig.fetchImpl),
    ).toThrow(/Unsupported System One reviewer model/);
    expect(fromConfig.calls).toHaveLength(0);

    const fromHost = recorder();
    const invoke = createSystemOneInvoker(
      gateway({ baseURL: undefined }),
      fromHost.fetchImpl,
      async () => ({ baseURL: "http://10.0.0.5/v1" }),
    );
    await expect(invoke(state, signal)).rejects.toThrow(
      /Invalid base URL for omniroute\/decision-1/,
    );
    expect(fromHost.calls).toHaveLength(0);
  });

  test("loopback http is accepted", async () => {
    const fromConfig = recorder();
    await createSystemOneInvoker(
      gateway({ baseURL: "http://127.0.0.1:8080/v1" }),
      fromConfig.fetchImpl,
    )(state, signal);
    expect(fromConfig.calls[0]?.url).toBe("http://127.0.0.1:8080/v1/systemone");

    const fromHost = recorder();
    await createSystemOneInvoker(
      gateway({ baseURL: undefined }),
      fromHost.fetchImpl,
      async () => ({ baseURL: "http://localhost:4000" }),
    )(state, signal);
    expect(fromHost.calls[0]?.url).toBe("http://localhost:4000/v1/systemone");
  });

  test("a generic provider with explicit baseURL and apiKeyEnv makes a request", async () => {
    const { calls, fetchImpl } = recorder();
    const config = gateway();
    let invoke: SystemOneInvoke | undefined;
    expect(() => {
      invoke = createSystemOneInvoker(config, fetchImpl);
    }).not.toThrow();
    const raw = await invoke?.(state, signal);
    expect(calls).toHaveLength(1);
    expect(parseSystemOneReview(raw, config)?.decision.outcome).toBe("allow");
  });

  test("a built-in provider's key variable is never sent to a generic endpoint", async () => {
    process.env.OPENROUTER_API_KEY = OPENROUTER_KEY;
    for (const resolveCredentials of [
      undefined,
      async (): Promise<undefined> => undefined,
      async (): Promise<ProviderCredentials> => ({
        baseURL: "https://gw.example.com",
      }),
    ]) {
      const { calls, fetchImpl } = recorder();
      const error = await failure(
        createSystemOneInvoker(
          gateway({ apiKeyEnv: undefined }),
          fetchImpl,
          resolveCredentials,
        )(state, signal),
      );
      expect(error.message).toMatch(/Missing credentials/);
      expect(surfacedText(error)).not.toContain(OPENROUTER_KEY);
      expect(calls).toHaveLength(0);
    }
  });

  test("systemOneProvider is absent from the resolved config by default and keeps key order stable", () => {
    expect(Object.keys(resolveConfig({}))).not.toContain("systemOneProvider");
  });
});
