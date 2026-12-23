import { describe, expect, test } from "bun:test";
import {
  normalizeSystemOneBaseURL,
  resolveSystemOneProvider,
  SYSTEM_ONE_PROVIDER_KEYS,
  systemOneProviderIssue,
  systemOneProviderWarnings,
} from "../src/modules/config/models/system-one-provider-config.ts";
import {
  GITHUB_PAT_ALPHANUMERIC,
  LIQUID_KEY,
} from "./fixtures/synthetic-secrets.ts";

describe("normalizeSystemOneBaseURL", () => {
  test.each([
    ["https://api.example.com/v1", "https://api.example.com"],
    ["https://api.example.com/gw/v1/systemone/", "https://api.example.com/gw"],
    ["https://api.example.com/", "https://api.example.com"],
    ["http://localhost:8080/v1", "http://localhost:8080"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://[::1]:9000", "http://[::1]:9000"],
  ])("normalizes %s", (raw, out) =>
    expect(normalizeSystemOneBaseURL(raw)).toBe(out),
  );

  test.each([
    "http://10.0.0.5/v1",
    "http://example.com",
    "ftp://x",
    "https://u:p@x.com",
    "https://u@x.com",
    "https://x.com/?k=1",
    "https://x.com/#f",
    "not a url",
  ])("refuses %s without allowInsecureHTTP", (raw) =>
    expect(normalizeSystemOneBaseURL(raw)).toBeUndefined(),
  );

  test("http to a non-loopback host needs allowInsecureHTTP", () => {
    expect(normalizeSystemOneBaseURL("http://10.0.0.5/v1")).toBeUndefined();
    expect(normalizeSystemOneBaseURL("http://10.0.0.5/v1", true)).toBe(
      "http://10.0.0.5",
    );
  });

  test("allowInsecureHTTP does not admit credentials, a query or a fragment", () => {
    expect(
      normalizeSystemOneBaseURL("http://u:p@10.0.0.5", true),
    ).toBeUndefined();
    expect(
      normalizeSystemOneBaseURL("http://10.0.0.5/?a=1", true),
    ).toBeUndefined();
    expect(
      normalizeSystemOneBaseURL("http://10.0.0.5/#f", true),
    ).toBeUndefined();
  });
});

describe("systemOneProviderIssue", () => {
  test("keys", () =>
    expect(SYSTEM_ONE_PROVIDER_KEYS).toEqual([
      "providerID",
      "modelIDs",
      "baseURL",
      "apiKeyEnv",
      "allowInsecureHTTP",
    ]));

  test.each([
    ["a digit", "sk-1a"],
    ["a space", "ignore this"],
    ["an unusual character", "extra\u202e"],
    ["over 50 characters", "a".repeat(51)],
    ["a key", GITHUB_PAT_ALPHANUMERIC],
    ["a key of letters only", `ghp_${"a".repeat(36)}`],
    ["the text of another issue", "x.apiKeyEnv y"],
  ])("leaves out an unknown name with %s", (_what, name) => {
    expect(systemOneProviderIssue({ providerID: "a", [name]: 1 })).toBe(
      "systemOneProvider has an unknown key (name not shown)",
    );
  });

  test.each(["extra", "api_key-env", "a".repeat(50)])(
    "names the unknown key %s",
    (name) =>
      expect(systemOneProviderIssue({ providerID: "a", [name]: 1 })).toBe(
        `systemOneProvider has an unknown key "${name}"`,
      ),
  );

  test("issues", () => {
    expect(systemOneProviderIssue({ providerID: "omniroute" })).toBeUndefined();
    expect(systemOneProviderIssue("x")).toMatch(/must be an object/);
    expect(systemOneProviderIssue(null)).toMatch(/must be an object/);
    expect(systemOneProviderIssue([])).toMatch(/must be an object/);
    expect(systemOneProviderIssue({})).toMatch(/providerID/);
    expect(systemOneProviderIssue({ providerID: "a/b" })).toMatch(/providerID/);
    for (const id of [".", "..", ".hidden", "..x"])
      expect(systemOneProviderIssue({ providerID: id })).toMatch(/providerID/);
    for (const id of ["a.b", "a..b", "omniroute", "my-gw_1"])
      expect(systemOneProviderIssue({ providerID: id })).toBeUndefined();
    expect(systemOneProviderIssue({ providerID: "a", extra: 1 })).toMatch(
      /unknown key "extra"/,
    );
    expect(systemOneProviderIssue({ providerID: "a", modelIDs: [] })).toMatch(
      /modelIDs/,
    );
    expect(systemOneProviderIssue({ providerID: "a", modelIDs: [""] })).toMatch(
      /modelIDs/,
    );
    expect(systemOneProviderIssue({ providerID: "a", modelIDs: "m" })).toMatch(
      /modelIDs/,
    );
    for (const id of [" ", "m ", " m"])
      expect(
        systemOneProviderIssue({ providerID: "a", modelIDs: [id] }),
      ).toMatch(/modelIDs/);
    expect(
      systemOneProviderIssue({ providerID: "a", allowInsecureHTTP: "yes" }),
    ).toMatch(/boolean/);
    expect(
      systemOneProviderIssue({
        providerID: "a",
        baseURL: "http://10.0.0.5/v1",
      }),
    ).toMatch(/allowInsecureHTTP/);
    expect(systemOneProviderIssue({ providerID: "a", baseURL: 5 })).toMatch(
      /baseURL/,
    );
    expect(
      systemOneProviderIssue({
        providerID: "a",
        baseURL: "http://10.0.0.5/v1",
        allowInsecureHTTP: true,
      }),
    ).toBeUndefined();
    expect(
      systemOneProviderIssue({
        providerID: "a",
        apiKeyEnv: "OPENROUTER_API_KEY",
      }),
    ).toBeUndefined();
    expect(
      systemOneProviderIssue({ providerID: "a", apiKeyEnv: "9bad" }),
    ).toMatch(/environment variable/);
    expect(systemOneProviderIssue({ providerID: "a", apiKeyEnv: 3 })).toMatch(
      /environment variable/,
    );
  });

  test("an apiKeyEnv shaped like a built-in key is refused without echoing it", () => {
    const issue = systemOneProviderIssue({
      providerID: "a",
      apiKeyEnv: LIQUID_KEY,
    });
    expect(issue).toMatch(/looks like an API key/);
    expect(issue).not.toContain(LIQUID_KEY);
  });

  test("an apiKeyEnv name may be lowercase and up to 128 characters", () => {
    for (const apiKeyEnv of ["gateway_key", "A".repeat(128)])
      expect(
        systemOneProviderIssue({ providerID: "a", apiKeyEnv }),
      ).toBeUndefined();
    const long = "A".repeat(129);
    const issue = systemOneProviderIssue({ providerID: "a", apiKeyEnv: long });
    expect(issue).toMatch(/at most 128 characters/);
    expect(issue).not.toContain(long);
  });
});

describe("normalizeSystemOneBaseURL edge cases", () => {
  test("collapses repeated slashes before a version suffix", () => {
    expect(normalizeSystemOneBaseURL("https://x.com/gw//v1")).toBe(
      "https://x.com/gw",
    );
  });

  test("strips only one version suffix", () => {
    expect(normalizeSystemOneBaseURL("https://x.com/v1/v1/systemone")).toBe(
      "https://x.com/v1",
    );
  });

  test("refuses an empty query or fragment and a trailing-dot localhost", () => {
    expect(normalizeSystemOneBaseURL("https://x.com?")).toBeUndefined();
    expect(normalizeSystemOneBaseURL("https://x.com#")).toBeUndefined();
    expect(normalizeSystemOneBaseURL("http://localhost./v1")).toBeUndefined();
  });
});

describe("resolveSystemOneProvider", () => {
  test("dedupes modelIDs, normalizes baseURL, omits allowInsecureHTTP when false", () => {
    expect(
      resolveSystemOneProvider({
        providerID: "omniroute",
        modelIDs: ["m", "n", "m"],
        baseURL: "https://gw.example.com/v1/",
        apiKeyEnv: "OMNIROUTE_API_KEY",
        allowInsecureHTTP: false,
      }),
    ).toEqual({
      providerID: "omniroute",
      modelIDs: ["m", "n"],
      baseURL: "https://gw.example.com",
      apiKeyEnv: "OMNIROUTE_API_KEY",
    });
  });

  test("keeps allowInsecureHTTP when true", () => {
    expect(
      resolveSystemOneProvider({
        providerID: "a",
        baseURL: "http://10.0.0.5/v1",
        allowInsecureHTTP: true,
      }),
    ).toEqual({
      providerID: "a",
      baseURL: "http://10.0.0.5",
      allowInsecureHTTP: true,
    });
  });

  test("returns only the provider ID when nothing else is set", () => {
    expect(resolveSystemOneProvider({ providerID: "a" })).toEqual({
      providerID: "a",
    });
  });

  test("returns undefined for an invalid or absent value", () => {
    expect(resolveSystemOneProvider({ providerID: "a/b" })).toBeUndefined();
    expect(resolveSystemOneProvider("x")).toBeUndefined();
    expect(resolveSystemOneProvider(undefined)).toBeUndefined();
  });
});

describe("systemOneProviderWarnings", () => {
  test("a built-in key variable warns and does not block", () => {
    expect(
      systemOneProviderWarnings({
        providerID: "omniroute",
        modelIDs: ["m"],
        apiKeyEnv: "OPENROUTER_API_KEY",
      }),
    ).toEqual([
      'systemOneProvider.apiKeyEnv is OPENROUTER_API_KEY, the key of the built-in "openrouter" provider; it will be sent to provider "omniroute"',
    ]);
    expect(
      systemOneProviderWarnings({
        providerID: "omniroute",
        modelIDs: ["m"],
        apiKeyEnv: "OMNIROUTE_API_KEY",
      }),
    ).toEqual([]);
  });

  test("a key variable shared by two built-ins names both", () => {
    expect(
      systemOneProviderWarnings({
        providerID: "omniroute",
        modelIDs: ["m"],
        apiKeyEnv: "OPENCODE_API_KEY",
      }),
    ).toEqual([
      'systemOneProvider.apiKeyEnv is OPENCODE_API_KEY, the key of the built-in "opencode" and "opencode-go" providers; it will be sent to provider "omniroute"',
    ]);
  });

  test("missing modelIDs warns", () => {
    expect(systemOneProviderWarnings({ providerID: "omniroute" })).toEqual([
      expect.stringMatching(/every model on provider "omniroute"/),
    ]);
  });

  test("both warnings can apply", () => {
    expect(
      systemOneProviderWarnings({
        providerID: "omniroute",
        apiKeyEnv: "LIQUID_API_KEY",
      }),
    ).toHaveLength(2);
  });
});
