import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";
import type { ProviderEdit } from "../src/modules/config/services/provider-edit.ts";
import {
  previewProvider,
  writeProvider,
} from "../src/modules/config/services/provider-file.ts";
import { keyShapedName } from "../src/modules/config/services/provider-loosening.ts";
import { readSettingsFile } from "../src/modules/config/services/settings-file.ts";

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "provider-file-"));
  path = join(directory, "permission-reviewer.jsonc");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const stored = (): Record<string, unknown> =>
  parseJsoncStrict(readFileSync(path, "utf8"));
const provider = (): unknown => stored().systemOneProvider;
const set = (field: string, value: unknown): ProviderEdit =>
  ({ kind: "set", field, value }) as ProviderEdit;
const unset = (field: string): ProviderEdit =>
  ({ kind: "unset", field }) as ProviderEdit;
const ADD: ProviderEdit = {
  kind: "add",
  providerID: "acme",
  modelIDs: ["m-1"],
};

async function asks(edit: ProviderEdit): Promise<string[]> {
  const result = await previewProvider(path, edit);
  if (!result.ok) throw new Error(result.message);
  return result.confirmations ?? [];
}

async function refusal(edit: ProviderEdit): Promise<string> {
  const result = await writeProvider(path, edit);
  if (result.ok) throw new Error("expected a refusal");
  return result.message;
}

describe("adding and editing the provider", () => {
  test("add creates the provider with its model ids and keeps comments", async () => {
    writeFileSync(path, '{\n  // keep\n  "debug": true,\n}\n');
    const result = await writeProvider(path, ADD);
    expect(result.ok).toBe(true);
    expect(provider()).toEqual({ providerID: "acme", modelIDs: ["m-1"] });
    expect(readFileSync(path, "utf8")).toContain("// keep");
  });

  test("add creates the file when there is none", async () => {
    expect((await writeProvider(path, ADD)).ok).toBe(true);
    expect(provider()).toEqual({ providerID: "acme", modelIDs: ["m-1"] });
  });

  test("add refuses when a provider is already set", async () => {
    await writeProvider(path, ADD);
    expect(await refusal({ kind: "add", providerID: "other" })).toContain(
      "already set",
    );
  });

  test("a field on an absent provider is refused", async () => {
    writeFileSync(path, "{}\n");
    expect(await refusal(set("baseURL", "https://a.example"))).toContain(
      "add a provider ID first",
    );
  });

  test("modelIDs are written as a whole array and replaced as one", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("modelIDs", ["a", "b"]));
    expect((provider() as { modelIDs: string[] }).modelIDs).toEqual(["a", "b"]);
  });

  test("unsetting modelIDs removes the key and leaves valid JSONC", async () => {
    writeFileSync(
      path,
      '// keep\n{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["m"] }, "debug": true }\n',
    );
    expect((await writeProvider(path, unset("modelIDs"))).ok).toBe(true);
    expect(provider()).toEqual({ providerID: "acme" });
    expect(readFileSync(path, "utf8")).toContain("// keep");
  });

  test("an unchanged field leaves the file alone", async () => {
    await writeProvider(path, ADD);
    const before = readFileSync(path, "utf8");
    expect((await writeProvider(path, set("providerID", "acme"))).ok).toBe(
      true,
    );
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("remove deletes the provider and nothing else", async () => {
    writeFileSync(
      path,
      '{ "debug": true, "systemOneProvider": { "providerID": "acme" } }\n',
    );
    expect((await writeProvider(path, { kind: "remove" })).ok).toBe(true);
    expect(stored()).toEqual({ debug: true });
  });
});

describe("the base URL and plain HTTP", () => {
  test("http to a remote host is refused until plain HTTP is on", async () => {
    await writeProvider(path, ADD);
    expect(await refusal(set("baseURL", "http://gw.example"))).toContain(
      "allowInsecureHTTP",
    );
    expect((await writeProvider(path, set("allowInsecureHTTP", true))).ok).toBe(
      true,
    );
    expect(
      (await writeProvider(path, set("baseURL", "http://gw.example"))).ok,
    ).toBe(true);
  });

  test("http to localhost is accepted", async () => {
    await writeProvider(path, ADD);
    expect(
      (await writeProvider(path, set("baseURL", "http://localhost:8080"))).ok,
    ).toBe(true);
  });

  test("the base URL is stored as the loader reads it", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("baseURL", "https://a.example/v1/"));
    expect((provider() as { baseURL: string }).baseURL).toBe(
      "https://a.example",
    );
  });

  test("turning plain HTTP off removes the key", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("allowInsecureHTTP", true));
    await writeProvider(path, unset("allowInsecureHTTP"));
    expect(provider()).toEqual({ providerID: "acme", modelIDs: ["m-1"] });
  });

  test("turning plain HTTP off while the base URL needs it says to change the URL first", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("allowInsecureHTTP", true));
    await writeProvider(path, set("baseURL", "http://gw.example"));
    const before = readFileSync(path, "utf8");
    expect(await refusal(unset("allowInsecureHTTP"))).toContain(
      "change the base URL first",
    );
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("credentials in the URL are refused", async () => {
    await writeProvider(path, ADD);
    expect(
      await refusal(set("baseURL", "https://user:pw@a.example")),
    ).toContain("baseURL");
  });
});

describe("the API key variable", () => {
  test("a key pasted in place of a name is refused without echoing it", async () => {
    await writeProvider(path, ADD);
    const message = await refusal(set("apiKeyEnv", "sk-abc123"));
    expect(message).toContain("environment variable name");
    expect(message).not.toContain("sk-abc123");
  });

  test("129 characters is refused with the panel's wording", async () => {
    await writeProvider(path, ADD);
    expect(await refusal(set("apiKeyEnv", `A_${"B".repeat(127)}`))).toContain(
      "environment variable name",
    );
  });

  test("a built-in key shape is refused outright", async () => {
    await writeProvider(path, ADD);
    const key = `liquid_${"a1".repeat(16)}`;
    const message = await refusal(set("apiKeyEnv", key));
    expect(message).toContain("environment variable name");
    expect(message).not.toContain(key);
  });

  test("only the variable's name is written, never its value", async () => {
    const secret = "synthetic-secret-value-0123";
    process.env.PANEL_TEST_KEY_VAR = secret;
    try {
      await writeProvider(path, ADD);
      const result = await writeProvider(
        path,
        set("apiKeyEnv", "PANEL_TEST_KEY_VAR"),
      );
      expect(result.ok).toBe(true);
      expect(readFileSync(path, "utf8")).not.toContain(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect((provider() as { apiKeyEnv: string }).apiKeyEnv).toBe(
        "PANEL_TEST_KEY_VAR",
      );
    } finally {
      delete process.env.PANEL_TEST_KEY_VAR;
    }
  });

  test("a name shaped like a key needs a confirmation, a normal name does not", async () => {
    await writeProvider(path, ADD);
    expect(await asks(set("apiKeyEnv", "OMNIROUTE_API_KEY"))).toEqual([]);
    for (const odd of [
      "ABCDEF0123456789ABCDEF0123456789",
      "NOUNDERSCORE",
      "KEY_12345678",
      "Sk_LiveAbcdefgh",
      `K_${"X".repeat(40)}`,
      `K_${"X".repeat(64)}`,
    ]) {
      expect((await asks(set("apiKeyEnv", odd))).join(" ")).toContain(
        "never the key",
      );
    }
    expect(keyShapedName("OMNIROUTE_API_KEY")).toBe(false);
  });

  test("the key-shape question says where the name is shown", async () => {
    await writeProvider(path, ADD);
    const [ask] = await asks(set("apiKeyEnv", "NOUNDERSCORE"));
    expect(ask).toContain("`config print-effective` output");
    expect(ask).not.toContain("status");
  });
});

describe("warnings and the escalation reviewer", () => {
  test("adding a provider without model ids reports the loader's warning once", async () => {
    writeFileSync(path, "{}\n");
    const added = await previewProvider(path, {
      kind: "add",
      providerID: "acme",
    });
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.warnings.join(" ")).toContain("no modelIDs");
  });

  test("editing the key variable on a provider that already lacked model ids adds no warning", async () => {
    await writeProvider(path, { kind: "add", providerID: "acme" });
    const edited = await previewProvider(
      path,
      set("apiKeyEnv", "ACME_API_KEY"),
    );
    expect(edited.ok).toBe(true);
    if (edited.ok) expect(edited.warnings).toEqual([]);
  });

  test("a provider that would make the escalation reviewer a System One model is refused", async () => {
    writeFileSync(
      path,
      '{ "escalationReviewer": { "model": "acme/judge" } }\n',
    );
    const before = readFileSync(path, "utf8");
    const message = await refusal({ kind: "add", providerID: "acme" });
    expect(message).toContain("escalation reviewer");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("listing the reviewer's model keeps the provider addable", async () => {
    writeFileSync(
      path,
      '{ "escalationReviewer": { "model": "acme/judge" } }\n',
    );
    expect(
      (
        await writeProvider(path, {
          kind: "add",
          providerID: "acme",
          modelIDs: ["sys-1"],
        })
      ).ok,
    ).toBe(true);
  });

  test("an escalation reviewer that was already unusable does not block an unrelated edit", async () => {
    writeFileSync(
      path,
      '{ "escalationReviewer": { "model": "acme/judge", "variant": "" } }\n',
    );
    expect(
      (await writeProvider(path, { kind: "add", providerID: "acme" })).ok,
    ).toBe(true);
  });
});

describe("a stored provider the loader ignores", () => {
  const BAD =
    '{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["a b "] } }\n';

  test("the read reports why, and the provider is not in the settings", () => {
    writeFileSync(path, BAD);
    const read = readSettingsFile(path);
    expect(read.status).toBe("ok");
    if (read.status === "ok") {
      expect(read.settings.systemOneProvider).toBeUndefined();
      expect(read.providerIssue).toContain("modelIDs");
    }
  });

  test("removing it works", async () => {
    writeFileSync(path, BAD);
    expect((await writeProvider(path, { kind: "remove" })).ok).toBe(true);
    expect(stored()).toEqual({});
  });

  test("setting its model ids repairs it", async () => {
    writeFileSync(path, BAD);
    expect((await writeProvider(path, set("modelIDs", ["a"]))).ok).toBe(true);
    expect(readSettingsFile(path)).toMatchObject({
      status: "ok",
      settings: { systemOneProvider: { providerID: "acme", modelIDs: ["a"] } },
    });
  });

  test("a provider that is not an object must be removed first", async () => {
    writeFileSync(path, '{ "systemOneProvider": "acme" }\n');
    expect(await refusal(set("baseURL", "https://a.example"))).toContain(
      "remove it first",
    );
  });
});

describe("a write based on an earlier read", () => {
  test("is refused when the provider changed since", async () => {
    await writeProvider(path, ADD);
    const preview = await previewProvider(path, set("modelIDs", ["x"]));
    await writeProvider(path, set("modelIDs", ["other"]));
    const result = await writeProvider(
      path,
      set("modelIDs", ["x"]),
      preview.ok ? preview.stored : undefined,
    );
    expect(result.ok).toBe(false);
    expect((provider() as { modelIDs: string[] }).modelIDs).toEqual(["other"]);
  });

  test("is refused when a provider the loader ignores was replaced by another", async () => {
    writeFileSync(
      path,
      '{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["a b "] } }\n',
    );
    const preview = await previewProvider(path, { kind: "remove" });
    writeFileSync(
      path,
      '{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["c d "] } }\n',
    );
    const result = await writeProvider(
      path,
      { kind: "remove" },
      preview.ok ? preview.stored : undefined,
    );
    expect(result.ok).toBe(false);
    expect(provider()).toBeDefined();
  });

  test("goes through when the stored provider is unchanged, even an ignored one", async () => {
    writeFileSync(
      path,
      '{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["a b "] } }\n',
    );
    const preview = await previewProvider(path, { kind: "remove" });
    const result = await writeProvider(
      path,
      { kind: "remove" },
      preview.ok ? preview.stored : undefined,
    );
    expect(result.ok).toBe(true);
    expect(stored()).toEqual({});
  });
});

describe("the confirmations", () => {
  const HOST = '{ "providerID": "acme", "baseURL": "http://remote.example"';

  test("plain HTTP on asks, already on does not", async () => {
    await writeProvider(path, ADD);
    expect((await asks(set("allowInsecureHTTP", true))).join(" ")).toContain(
      "plain HTTP",
    );
    await writeProvider(path, set("allowInsecureHTTP", true));
    expect(await asks(set("allowInsecureHTTP", true))).toEqual([]);
  });

  test("removing the provider and unsetting the model ids ask", async () => {
    await writeProvider(path, ADD);
    expect((await asks({ kind: "remove" })).join(" ")).toContain(
      "stop being treated",
    );
    expect((await asks({ kind: "remove" })).join(" ")).toContain("every model");
    expect((await asks(unset("modelIDs"))).join(" ")).toContain("Every model");
  });

  test("unsetting model ids that were never set asks nothing", async () => {
    await writeProvider(path, { kind: "add", providerID: "acme" });
    expect(await asks(unset("modelIDs"))).toEqual([]);
  });

  test("repairing a provider the loader ignores still asks about plain HTTP", async () => {
    writeFileSync(
      path,
      `{ "systemOneProvider": ${HOST}, "modelIDs": ["m"] } }\n`,
    );
    expect(readSettingsFile(path)).toMatchObject({
      providerIssue: expect.any(String),
    });
    expect((await asks(set("allowInsecureHTTP", true))).join(" ")).toContain(
      "plain HTTP",
    );
  });

  test("an ignored provider still asks about removal and all models", async () => {
    writeFileSync(
      path,
      '{ "systemOneProvider": { "providerID": "acme", "modelIDs": ["a b "] } }\n',
    );
    expect((await asks({ kind: "remove" })).join(" ")).toContain(
      "stop being treated",
    );
    expect((await asks(unset("modelIDs"))).join(" ")).toContain("Every model");
  });

  test("a built-in provider ID asks, adding or renaming", async () => {
    writeFileSync(path, "{}\n");
    expect(
      (
        await asks({ kind: "add", providerID: "opencode", modelIDs: ["m"] })
      ).join(" "),
    ).toContain("built-in");
    await writeProvider(path, ADD);
    expect((await asks(set("providerID", "opencode"))).join(" ")).toContain(
      "built-in",
    );
    expect(await asks(set("providerID", "other"))).toEqual([]);
  });

  test("changing the host asks when a key variable is set, and names it", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("apiKeyEnv", "ACME_API_KEY"));
    await writeProvider(path, set("baseURL", "https://one.example"));
    const [ask] = await asks(set("baseURL", "https://two.example"));
    expect(ask).toContain("ACME_API_KEY");
    expect(ask).toContain("https://two.example");
    expect(await asks(set("baseURL", "https://one.example/v1"))).toEqual([]);
  });

  test("changing the host asks nothing when no key variable is set", async () => {
    await writeProvider(path, ADD);
    expect(await asks(set("baseURL", "https://two.example"))).toEqual([]);
  });

  test("removing a provider that made the escalation reviewer ignored says it becomes usable", async () => {
    writeFileSync(
      path,
      '{ "escalationReviewer": { "model": "acme/judge" }, "systemOneProvider": { "providerID": "acme" } }\n',
    );
    expect((await asks({ kind: "remove" })).join(" ")).toContain(
      "escalation reviewer usable",
    );
  });

  test("removing a provider with no escalation reviewer adds no such sentence", async () => {
    await writeProvider(path, ADD);
    expect((await asks({ kind: "remove" })).join(" ")).not.toContain(
      "escalation reviewer",
    );
  });
});

describe("the stored file", () => {
  test("a base URL with a repeated /v1 is stored as the loader reads it", async () => {
    await writeProvider(path, ADD);
    await writeProvider(path, set("baseURL", "https://a.example/v1/v1"));
    expect((provider() as { baseURL: string }).baseURL).toBe(
      "https://a.example",
    );
  });

  test("a file that is not valid JSONC is reported with its path", async () => {
    writeFileSync(path, "{ nope");
    expect(await refusal(ADD)).toContain(path);
  });

  test("a bad key variable does not reword a base URL refusal", async () => {
    writeFileSync(
      path,
      '{ "systemOneProvider": { "providerID": "acme", "apiKeyEnv": "bad key" } }\n',
    );
    const message = await refusal(set("baseURL", "http://gw.example"));
    expect(message).not.toContain("OMNIROUTE_API_KEY");
  });
});
