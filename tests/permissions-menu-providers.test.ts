import { describe, expect, test } from "bun:test";
import type { PanelSettings } from "../src/modules/config/models/panel-keys.ts";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import { harness, options, type Script } from "./permissions-menu-harness.ts";

const DEFAULTS = resolvePanelSettings({});
const ACME = { providerID: "acme", modelIDs: ["m-1"] };

function withProvider(
  provider: NonNullable<PanelSettings["systemOneProvider"]> | undefined,
  more: Script = {},
): Script {
  return {
    ...more,
    panelFile: {
      status: "ok",
      settings: {
        ...DEFAULTS,
        ...(provider === undefined ? {} : { systemOneProvider: provider }),
      },
    },
  };
}

function inProviders(
  selects: unknown[],
  more: Script = {},
): ReturnType<typeof harness> {
  return harness({ ...more, selects: ["section:providers", ...selects] });
}

describe("the providers section", () => {
  test("lists the rows with their fallbacks when no provider is set", async () => {
    const t = inProviders([undefined], withProvider(undefined));
    await t.run();
    expect(options(t.selectCalls[1])).toEqual([
      "Provider ID  not set",
      "Base URL  from OpenCode provider config",
      "API key variable  from OpenCode provider config",
      "Model IDs  all models",
      "Allow plain HTTP  off",
    ]);
  });

  test("lists the stored values and offers removal", async () => {
    const t = inProviders(
      [undefined],
      withProvider({
        ...ACME,
        baseURL: "https://gw.example",
        apiKeyEnv: "ACME_API_KEY",
        allowInsecureHTTP: true,
      }),
    );
    await t.run();
    expect(options(t.selectCalls[1])).toEqual([
      "Provider ID  acme",
      "Base URL  https://gw.example",
      "API key variable  ACME_API_KEY",
      "Model IDs  m-1",
      "Allow plain HTTP  on",
      "Remove provider…",
    ]);
  });

  test("the key variable row shows the name, never what the variable holds", async () => {
    const secret = "synthetic-secret-value-0123";
    process.env.ACME_API_KEY = secret;
    try {
      const t = inProviders(
        [undefined],
        withProvider({ ...ACME, apiKeyEnv: "ACME_API_KEY" }),
      );
      await t.run();
      expect(JSON.stringify(t.selectCalls)).not.toContain(secret);
    } finally {
      delete process.env.ACME_API_KEY;
    }
  });

  test("an invalid stored provider is shown with its reason and can be removed", async () => {
    const t = inProviders([undefined], {
      ...withProvider(undefined),
      panelFile: {
        status: "ok",
        settings: DEFAULTS,
        providerIssue: "systemOneProvider.modelIDs must be a list",
      },
    });
    await t.run();
    const titles = options(t.selectCalls[1]);
    expect(titles[0]).toBe(
      "Provider (invalid)  systemOneProvider.modelIDs must be a list",
    );
    expect(titles.at(-1)).toBe("Remove provider…");
  });

  test("the row marks a stored value that differs from the running one", async () => {
    const t = inProviders(
      [undefined],
      withProvider(ACME, {
        panel: [
          {
            ...DEFAULTS,
            systemOneProvider: { providerID: "other" },
          },
        ],
      }),
    );
    await t.run();
    expect(options(t.selectCalls[1])[0]).toBe(
      "Provider ID  other · file: acme",
    );
  });
});

describe("adding and editing", () => {
  test("adding asks for the provider ID then the model IDs and writes one edit", async () => {
    const t = inProviders(["providerID"], {
      ...withProvider(undefined),
      prompts: ["acme", "m-1, m-2, m-1"],
    });
    await t.run();
    expect(t.providerWrites).toEqual([
      { kind: "add", providerID: "acme", modelIDs: ["m-1", "m-2"] },
    ]);
    expect(t.confirmCalls).toEqual([]);
  });

  test("adding without model IDs shows the loader's warning and declining writes nothing", async () => {
    const t = inProviders(["providerID"], {
      ...withProvider(undefined),
      prompts: ["acme", ""],
      warnings: [
        "systemOneProvider has no modelIDs: every model is treated as a System One decision model",
      ],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("Save anyway?");
    expect(t.providerWrites).toEqual([]);
  });

  test("a field edit on a provider that already lacked model IDs does not ask again", async () => {
    const t = inProviders(["apiKeyEnv"], {
      ...withProvider({ providerID: "acme" }),
      prompts: ["ACME_API_KEY"],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.providerWrites).toEqual([
      { kind: "set", field: "apiKeyEnv", value: "ACME_API_KEY" },
    ]);
  });

  test("a field on an absent provider says to add a provider ID first", async () => {
    const t = inProviders(["baseURL"], withProvider(undefined));
    await t.run();
    expect(t.toasts[0]?.message).toBe("Add a provider ID first.");
    expect(t.providerWrites).toEqual([]);
  });

  test("a refusal is shown and nothing is asked or written", async () => {
    const t = inProviders(["baseURL"], {
      ...withProvider(ACME),
      prompts: ["http://gw.example"],
      providerPreview: { ok: false, message: "baseURL must be https" },
    });
    await t.run();
    expect(t.toasts[0]).toEqual({
      variant: "warning",
      message: "baseURL must be https",
    });
    expect(t.confirmCalls).toEqual([]);
    expect(t.providerWrites).toEqual([]);
  });

  test("a stored base URL offers Change or the host config, and the host config writes an unset", async () => {
    const t = inProviders(
      ["baseURL", "fallback"],
      withProvider({ ...ACME, baseURL: "https://gw.example" }),
    );
    await t.run();
    expect(options(t.selectCalls[2])).toEqual([
      "Change…",
      "Use the OpenCode provider config",
    ]);
    expect(t.providerWrites).toEqual([{ kind: "unset", field: "baseURL" }]);
  });

  test("the model IDs are trimmed and de-duplicated", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: ["a, b ,a"],
    });
    await t.run();
    expect(t.providerWrites).toEqual([
      { kind: "set", field: "modelIDs", value: ["a", "b"] },
    ]);
  });

  test("emptying the model IDs asks, since every model then counts", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: [""],
      providerConfirmations: [
        "Every model on this provider will be treated as a System One model.",
      ],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("Every model");
    expect(t.providerWrites).toEqual([{ kind: "unset", field: "modelIDs" }]);
  });

  test("an edit that changes nothing says so", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: ["m-1"],
      providerPreview: {
        ok: true,
        settings: {},
        warnings: [],
        unchanged: true,
      },
    });
    await t.run();
    expect(t.toasts[0]?.message).toContain("Nothing was changed");
    expect(t.providerWrites).toEqual([]);
  });

  test("the write is based on the settings read when saving", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: ["x"],
    });
    await t.run();
    expect(t.providerWrites).toHaveLength(1);
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: "Saved to the global file. Applies when OpenCode restarts.",
    });
  });
});

describe("saving", () => {
  test("the write is based on the settings read when saving", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: ["x"],
    });
    await t.run();
    expect(t.providerExpected).toEqual([
      { ...DEFAULTS, systemOneProvider: ACME },
    ]);
  });

  test("a refusal because the file changed is shown as an error", async () => {
    const t = inProviders(["modelIDs"], {
      ...withProvider(ACME),
      prompts: ["x"],
      providerWrite: {
        ok: false,
        message: "The settings file changed since it was read.",
      },
    });
    await t.run();
    expect(t.toasts[0]).toEqual({
      variant: "error",
      message:
        "Could not save model ids: The settings file changed since it was read.",
    });
  });
});

describe("an invalid stored provider", () => {
  const invalid = (more: Script = {}): Script => ({
    ...withProvider(undefined, more),
    panelFile: {
      status: "ok",
      settings: DEFAULTS,
      providerIssue: "systemOneProvider.modelIDs must be a non-empty array",
    },
  });

  test("the affected row shows the reason and the others say they are unused", async () => {
    const t = inProviders([undefined], invalid());
    await t.run();
    const titles = options(t.selectCalls[1]);
    expect(titles.find((x) => x.startsWith("Model IDs"))).toContain("invalid:");
    expect(titles.find((x) => x.startsWith("Base URL"))).toContain(
      "not used while the provider is invalid",
    );
    expect(titles.some((x) => x.includes("not set"))).toBe(false);
  });

  test("editing a field opens its own prompt empty, not a made-up provider", async () => {
    const t = inProviders(["modelIDs"], { ...invalid(), prompts: ["a"] });
    await t.run();
    expect(t.promptCalls[0]).not.toHaveProperty("value");
    expect(t.providerWrites).toEqual([
      { kind: "set", field: "modelIDs", value: ["a"] },
    ]);
  });

  test("the confirmation comes from the preview, so repairing still asks", async () => {
    const t = inProviders(["allowInsecureHTTP", "on"], {
      ...invalid(),
      providerConfirmations: [
        "Requests to this endpoint may travel over plain HTTP.",
      ],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.providerWrites).toEqual([]);
  });
});

describe("what asks first", () => {
  test("turning plain HTTP on asks and declining writes nothing", async () => {
    const t = inProviders(["allowInsecureHTTP", "on"], {
      ...withProvider(ACME),
      providerConfirmations: [
        "Requests to this endpoint may travel over plain HTTP.",
      ],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("plain HTTP");
    expect(t.providerWrites).toEqual([]);
  });

  test("turning plain HTTP off writes an unset without asking", async () => {
    const t = inProviders(
      ["allowInsecureHTTP", "off"],
      withProvider({ ...ACME, allowInsecureHTTP: true }),
    );
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.providerWrites).toEqual([
      { kind: "unset", field: "allowInsecureHTTP" },
    ]);
  });

  test("removing the provider asks, and accepting writes a removal", async () => {
    const t = inProviders(["remove"], {
      ...withProvider(ACME),
      providerConfirmations: [
        "Models on this provider stop being treated as System One models.",
      ],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("stop being treated");
    expect(t.providerWrites).toEqual([{ kind: "remove" }]);
  });

  test("declining the removal writes nothing", async () => {
    const t = inProviders(["remove"], {
      ...withProvider(ACME),
      providerConfirmations: [
        "Models on this provider stop being treated as System One models.",
      ],
      confirms: [false],
    });
    await t.run();
    expect(t.providerWrites).toEqual([]);
  });

  test("a variable name shaped like a key asks and says only the name is stored", async () => {
    const t = inProviders(["apiKeyEnv"], {
      ...withProvider(ACME),
      prompts: ["ABCDEF0123456789ABCDEF0123456789"],
      providerConfirmations: ["This looks like a key. never the key"],
      confirms: [false],
    });
    await t.run();
    expect(t.confirmCalls[0]?.message).toContain("never the key");
    expect(t.providerWrites).toEqual([]);
  });

  test("a normal variable name writes without that question", async () => {
    const t = inProviders(["apiKeyEnv"], {
      ...withProvider(ACME),
      prompts: ["OMNIROUTE_API_KEY"],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.providerWrites).toHaveLength(1);
  });
});
