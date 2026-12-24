import { describe, expect, test } from "bun:test";
import {
  harness,
  rows,
  sectionedRows,
  settings,
} from "./permissions-menu-harness.ts";

describe("permissions menu rows", () => {
  test("lists the brake, each rule, and the trusted hosts under their sections", async () => {
    const t = harness({
      server: [settings({ rules: { deviceDestruction: false } })],
    });
    await t.run();
    expect(t.selectCalls).toHaveLength(1);
    expect(t.selectCalls[0]?.title).toBe("Permission reviewer");
    expect(sectionedRows(t.selectCalls[0]?.options ?? [])).toEqual([
      ["Emergency brake", "Enabled  on", "enabled"],
      ["Brake rules", "System destruction  on", "systemDestruction"],
      ["Brake rules", "Device destruction  off", "deviceDestruction"],
      ["Brake rules", "Credential export  on", "credentialExport"],
      ["Credential export exceptions", "Trusted hosts  none", "hosts"],
      ["Reviewer config", "Ask before config changes  on", "protectedConfig"],
      ["Settings", "Safety modes ›", "section:safety"],
      ["Settings", "Reviewer ›", "section:reviewer"],
      ["Settings", "Thresholds ›", "section:thresholds"],
      ["Settings", "Timing ›", "section:timing"],
      ["Settings", "Audit and debug ›", "section:audit"],
      ["Settings", "Providers ›", "section:providers"],
    ]);
  });

  test("marks the rules while the brake is off", async () => {
    const t = harness({
      server: [
        settings({ enabled: false, rules: { systemDestruction: false } }),
      ],
    });
    await t.run();
    expect(sectionedRows(t.selectCalls[0]?.options ?? [])).toEqual([
      ["Emergency brake", "Enabled  off", "enabled"],
      [
        "Brake rules",
        "System destruction  off · brake off",
        "systemDestruction",
      ],
      [
        "Brake rules",
        "Device destruction  on · brake off",
        "deviceDestruction",
      ],
      ["Brake rules", "Credential export  on · brake off", "credentialExport"],
      ["Credential export exceptions", "Trusted hosts  none", "hosts"],
      ["Reviewer config", "Ask before config changes  on", "protectedConfig"],
      ["Settings", "Safety modes ›", "section:safety"],
      ["Settings", "Reviewer ›", "section:reviewer"],
      ["Settings", "Thresholds ›", "section:thresholds"],
      ["Settings", "Timing ›", "section:timing"],
      ["Settings", "Audit and debug ›", "section:audit"],
      ["Settings", "Providers ›", "section:providers"],
    ]);
  });

  test("summarises the trusted hosts as the count and the first", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com", "b.example.com"] })],
    });
    await t.run();
    expect(sectionedRows(t.selectCalls[0]?.options ?? []).at(-8)).toEqual([
      "Credential export exceptions",
      "Trusted hosts  2 · a.example.com",
      "hosts",
    ]);
  });

  test("shows the server's settings over the file's", async () => {
    const t = harness({
      server: [settings({ enabled: false })],
      file: { status: "ok", settings: settings() },
    });
    await t.run();
    expect(t.selectCalls[0]?.options[0]?.title).toBe("Enabled  off");
    expect(t.reads).toBe(0);
  });

  test("falls back to the file when the server does not answer", async () => {
    const t = harness({
      server: [undefined],
      file: { status: "ok", settings: settings({ enabled: false }) },
    });
    await t.run();
    expect(t.selectCalls[0]?.options[0]?.title).toBe("Enabled  off");
  });

  test("a rejected panel settings read counts as unknown and opens the menu", async () => {
    const t = harness({ panelRejects: true, selects: [undefined] });
    await t.run();
    expect(t.selectCalls).toHaveLength(1);
    expect(t.selectCalls[0]?.options.map((option) => option.title)).toContain(
      "Ask before config changes  on · running value unknown",
    );
  });

  test("a file read error shows an error toast and opens nothing", async () => {
    const t = harness({
      server: [undefined],
      file: { status: "error", message: "/home/me/p.jsonc is unreadable" },
    });
    await t.run();
    expect(t.selectCalls).toHaveLength(0);
    expect(t.toasts).toEqual([
      {
        variant: "error",
        message:
          "Could not read the emergency brake settings: /home/me/p.jsonc is unreadable",
      },
    ]);
  });
});

describe("permissions menu switches", () => {
  test("turning credential export off asks first, then writes", async () => {
    const t = harness({
      server: [settings()],
      selects: ["credentialExport", "off", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.selectCalls[1]?.title).toBe("Credential export");
    expect(t.selectCalls[1]?.current).toBe("on");
    expect(rows(t.selectCalls[1]?.options ?? [])).toEqual([
      ["on", "on"],
      ["ask", "ask"],
      ["off", "off"],
    ]);
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.confirmCalls[0]?.message).toContain("credential");
    expect(t.writes).toEqual([
      { kind: "rule", rule: "credentialExport", value: false },
    ]);
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: "Credential export check off",
    });
  });

  /** Runs the menu with a declined confirmation and expects no write and no toast. */
  async function expectDeclinedConfirmationWritesNothing(
    selects: unknown[],
  ): Promise<void> {
    const t = harness({
      server: [settings()],
      selects,
      confirms: [false],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.toasts).toEqual([]);
  }

  test("a declined confirmation writes nothing", async () => {
    await expectDeclinedConfirmationWritesNothing([
      "credentialExport",
      "off",
      undefined,
    ]);
  });

  test("a dismissed confirmation writes nothing", async () => {
    const t = harness({
      server: [settings()],
      selects: ["enabled", "off", undefined],
      confirms: [undefined],
    });
    await t.run();
    expect(t.writes).toEqual([]);
  });

  test("turning a rule on writes without a confirmation", async () => {
    const t = harness({
      server: [settings({ rules: { credentialExport: false } })],
      selects: ["credentialExport", "on", undefined],
    });
    await t.run();
    expect(t.confirmCalls).toEqual([]);
    expect(t.writes).toEqual([
      { kind: "rule", rule: "credentialExport", value: true },
    ]);
    expect(t.toasts[0]?.message).toBe("Credential export check on");
  });

  test("choosing the current value writes nothing", async () => {
    const t = harness({
      server: [settings()],
      selects: ["systemDestruction", "on", undefined],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.confirmCalls).toEqual([]);
    expect(t.toasts).toEqual([]);
  });

  test("a rule offers on, ask and off with what each choice does", async () => {
    const t = harness({
      server: [settings()],
      selects: ["credentialExport", undefined],
    });
    await t.run();
    expect(t.selectCalls[1]?.title).toBe("Credential export");
    expect(t.selectCalls[1]?.current).toBe("on");
    expect(t.selectCalls[1]?.options).toEqual([
      {
        title: "on",
        value: "on",
        description: "refuse, nobody can approve",
      },
      { title: "ask", value: "ask", description: "you decide each time" },
      { title: "off", value: "off", description: "the reviewer decides" },
    ]);
  });

  test("without brakeAsk a stored ask counts as on and offers only on and off", async () => {
    const stored = {
      status: "ok" as const,
      settings: settings({ rules: { credentialExport: "ask" } }),
    };
    const t = harness({
      server: [settings({ rules: { credentialExport: true } })],
      file: stored,
      brakeAsk: false,
      selects: ["credentialExport", undefined],
    });
    await t.run();
    expect(
      sectionedRows(t.selectCalls[0]?.options ?? []).find(
        (row) => row[2] === "credentialExport",
      ),
    ).toEqual(["Brake rules", "Credential export  on", "credentialExport"]);
    expect(t.selectCalls[1]?.current).toBe("on");
    expect(
      t.selectCalls[1]?.options.map((option) => [option.title, option.value]),
    ).toEqual([
      ["on", "on"],
      ["off", "off"],
    ]);
    expect(t.writes).toEqual([]);
    expect(stored.settings.rules.credentialExport).toBe("ask");
  });

  test.each([
    ["on to ask", true, "ask", 1],
    ["on to off", true, "off", 1],
    ["ask to off", "ask" as const, "off", 1],
    ["off to ask", false, "ask", 0],
    ["off to on", false, "on", 0],
    ["ask to on", "ask" as const, "on", 0],
  ])("%s confirms only when it loosens", async (_name, from, to, confirms) => {
    const t = harness({
      server: [settings({ rules: { credentialExport: from } })],
      selects: ["credentialExport", to, undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(confirms);
    expect(t.writes).toEqual([
      {
        kind: "rule",
        rule: "credentialExport",
        value: to === "ask" ? "ask" : to === "on",
      },
    ]);
  });

  test.each([
    [
      "systemDestruction",
      "Filtered find commands that delete from / will be put to you instead of refused. Wiping / itself stays refused.",
    ],
    [
      "deviceDestruction",
      "Commands that write to a disk will be put to you instead of refused. A wrong yes erases that disk.",
    ],
    [
      "credentialExport",
      "Commands that send a key with curl, wget, nc or socat will be put to you instead of refused. To hosts you did not list, known key files, such as ~/.ssh/id_rsa, stay refused; you may be asked about others, so look at the command.",
    ],
  ])("on to ask for %s shows its confirmation", async (rule, message) => {
    const t = harness({
      server: [settings()],
      selects: [rule, "ask", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.confirmCalls[0]?.message).toBe(message);
  });

  test("choosing ask writes the rule and says so", async () => {
    const t = harness({
      server: [settings()],
      selects: ["credentialExport", "ask", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.writes).toEqual([
      { kind: "rule", rule: "credentialExport", value: "ask" },
    ]);
    expect(t.toasts[0]?.message).toBe("Credential export check: ask");
  });

  test("declining on to ask writes nothing", async () => {
    await expectDeclinedConfirmationWritesNothing([
      "credentialExport",
      "ask",
      undefined,
    ]);
  });

  test("the Enabled row still offers only on and off", async () => {
    const t = harness({
      server: [settings()],
      selects: ["enabled", undefined],
    });
    await t.run();
    expect(t.selectCalls[1]?.options.map((option) => option.title)).toEqual([
      "on",
      "off",
    ]);
  });

  test("the master switch writes the enabled edit", async () => {
    const t = harness({
      server: [settings()],
      selects: ["enabled", "off", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.writes).toEqual([{ kind: "enabled", value: false }]);
    expect(t.toasts[0]?.message).toBe("Emergency brake off");
  });

  test("a write error shows its message as an error toast", async () => {
    const failing = harness({
      server: [settings({ rules: { deviceDestruction: false } })],
      selects: ["deviceDestruction", "on", undefined],
      writeResult: { ok: false, message: "disk full" },
    });
    await failing.run();
    expect(failing.toasts).toEqual([
      {
        variant: "error",
        message: "Could not save emergency brake settings: disk full",
      },
    ]);
    expect(failing.waits).toEqual([]);
  });

  test("reopens after a change and returns when dismissed", async () => {
    const t = harness({
      server: [settings()],
      selects: [
        "deviceDestruction",
        "off",
        "systemDestruction",
        "off",
        undefined,
      ],
      confirms: [true, true],
    });
    await t.run();
    expect(t.writes).toHaveLength(2);
    expect(t.selectCalls.map((call) => call.title)).toEqual([
      "Permission reviewer",
      "Device destruction",
      "Permission reviewer",
      "System destruction",
      "Permission reviewer",
    ]);
  });

  test("dismissing the main menu writes nothing", async () => {
    const t = harness({ server: [settings()], selects: [undefined] });
    await t.run();
    expect(t.selectCalls).toHaveLength(1);
    expect(t.writes).toEqual([]);
  });
});

describe("permissions menu trusted hosts", () => {
  test("adds a normalized host", async () => {
    const t = harness({
      server: [settings()],
      selects: ["hosts", "add", undefined],
      prompts: ["  OmniRoute.Linksy.AU "],
    });
    await t.run();
    expect(t.promptCalls).toHaveLength(1);
    expect(t.writes).toEqual([
      { kind: "addHost", host: "omniroute.linksy.au" },
    ]);
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: "Trusted host added: omniroute.linksy.au",
    });
  });

  test("lists the hosts with Add host… last", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com"] })],
      selects: ["hosts", undefined, undefined],
    });
    await t.run();
    expect(rows(t.selectCalls[1]?.options ?? [])).toEqual([
      ["a.example.com", "a.example.com"],
      ["Add host…", "add"],
    ]);
  });

  test("an invalid pattern warns and writes nothing", async () => {
    const t = harness({
      server: [settings()],
      selects: ["hosts", "add", undefined],
      prompts: ["*"],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.toasts).toHaveLength(1);
    expect(t.toasts[0]?.variant).toBe("warning");
  });

  test("a dismissed prompt writes nothing and says nothing", async () => {
    const t = harness({
      server: [settings()],
      selects: ["hosts", "add", undefined],
      prompts: [undefined],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.toasts).toEqual([]);
  });

  test("a host that is already trusted writes nothing", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com"] })],
      selects: ["hosts", "add", undefined],
      prompts: ["A.example.com"],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.toasts).toEqual([
      { variant: "warning", message: "a.example.com is already trusted" },
    ]);
  });

  test("removes a host after confirmation", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com"] })],
      selects: ["hosts", "a.example.com", undefined],
      confirms: [true],
    });
    await t.run();
    expect(t.confirmCalls).toHaveLength(1);
    expect(t.confirmCalls[0]?.message).toContain("a.example.com");
    expect(t.writes).toEqual([{ kind: "removeHost", host: "a.example.com" }]);
    expect(t.toasts[0]).toEqual({
      variant: "success",
      message: "Trusted host removed: a.example.com",
    });
  });

  test("a declined removal writes nothing", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com"] })],
      selects: ["hosts", "a.example.com", undefined],
      confirms: [false],
    });
    await t.run();
    expect(t.writes).toEqual([]);
  });
});

describe("permissions menu server check", () => {
  const stale =
    "The reviewer server is still using the old settings. It may be running on another machine.";

  test("warns when the server never matches within 5 polls", async () => {
    const old = settings();
    const t = harness({
      server: [old],
      selects: ["deviceDestruction", "off", undefined],
      confirms: [true],
      writeResult: {
        ok: true,
        settings: settings({ rules: { deviceDestruction: false } }),
      },
    });
    await t.run();
    expect(t.waits).toEqual([500, 500, 500, 500]);
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Device destruction check off",
      stale,
    ]);
    expect(t.toasts[1]?.variant).toBe("warning");
    expect(t.serverCalls).toBe(1 + 5 + 1);
  });

  test("stays quiet once the server matches", async () => {
    const updated = settings({ rules: { deviceDestruction: false } });
    const t = harness({
      server: [settings(), settings(), updated],
      selects: ["deviceDestruction", "off", undefined],
      confirms: [true],
      writeResult: { ok: true, settings: updated },
    });
    await t.run();
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Device destruction check off",
    ]);
    expect(t.waits).toHaveLength(1);
  });

  test("stays quiet when the server never answers", async () => {
    const t = harness({
      server: [undefined],
      file: { status: "ok", settings: settings() },
      selects: ["deviceDestruction", "off", undefined],
      confirms: [true],
      writeResult: {
        ok: true,
        settings: settings({ rules: { deviceDestruction: false } }),
      },
    });
    await t.run();
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Device destruction check off",
    ]);
  });

  test("without brakeAsk a stored ask is compared as on after a host change", async () => {
    const t = harness({
      server: [settings(), settings({ trustedHosts: ["a.example.com"] })],
      file: {
        status: "ok",
        settings: settings({ rules: { credentialExport: "ask" } }),
      },
      brakeAsk: false,
      selects: ["hosts", "add", undefined],
      prompts: ["a.example.com"],
      writeResult: {
        ok: true,
        settings: settings({
          rules: { credentialExport: "ask" },
          trustedHosts: ["a.example.com"],
        }),
      },
    });
    await t.run();
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Trusted host added: a.example.com",
    ]);
    expect(t.waits).toEqual([]);
  });

  test("without brakeAsk a stored ask is compared as on after another rule changes", async () => {
    const t = harness({
      server: [settings(), settings({ rules: { deviceDestruction: false } })],
      file: {
        status: "ok",
        settings: settings({ rules: { credentialExport: "ask" } }),
      },
      brakeAsk: false,
      selects: ["deviceDestruction", "off", undefined],
      confirms: [true],
      writeResult: {
        ok: true,
        settings: settings({
          rules: { deviceDestruction: false, credentialExport: "ask" },
        }),
      },
    });
    await t.run();
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Device destruction check off",
    ]);
    expect(t.waits).toEqual([]);
  });

  test("a host that can ask warns when the server reports on after choosing ask", async () => {
    const t = harness({
      server: [settings()],
      brakeAsk: true,
      selects: ["credentialExport", "ask", undefined],
      confirms: [true],
      writeResult: {
        ok: true,
        settings: settings({ rules: { credentialExport: "ask" } }),
      },
    });
    await t.run();
    expect(t.waits).toEqual([500, 500, 500, 500]);
    expect(t.toasts.map((toast) => toast.message)).toEqual([
      "Credential export check: ask",
      stale,
    ]);
  });

  test.each<[string, "reject" | null]>([
    ["a failed brakeAsk read", "reject"],
    ["a brakeAsk read that answers undefined", null],
  ])(
    "does not warn when the server reports ask as written after %s",
    async (_name, brakeAsk) => {
      const t = harness({
        server: [
          settings({ rules: { credentialExport: "ask" } }),
          settings({
            rules: { deviceDestruction: false, credentialExport: "ask" },
          }),
        ],
        file: {
          status: "ok",
          settings: settings({ rules: { credentialExport: "ask" } }),
        },
        brakeAsk,
        selects: ["deviceDestruction", "off", undefined],
        confirms: [true],
        writeResult: {
          ok: true,
          settings: settings({
            rules: { deviceDestruction: false, credentialExport: "ask" },
          }),
        },
      });
      await t.run();
      expect(t.toasts.map((toast) => toast.message)).toEqual([
        "Device destruction check off",
      ]);
      expect(t.waits).toEqual([]);
    },
  );
});
