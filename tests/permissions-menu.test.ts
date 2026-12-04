import { describe, expect, test } from "bun:test";
import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../src/kernel/emergency-brake-settings.ts";
import type { BrakeSettingsEdit } from "../src/modules/config/services/brake-settings-file.ts";
import {
  openPermissionsMenu,
  type PermissionsMenuDeps,
} from "../src/ui/permissions-menu.ts";

type Read = ReturnType<PermissionsMenuDeps["read"]>;

interface Script {
  selects?: unknown[];
  confirms?: Array<boolean | undefined>;
  prompts?: Array<string | undefined>;
  /** Successive answers; the last one repeats. */
  server?: Array<EmergencyBrakeSettings | undefined>;
  file?: Read;
  /** What a write answers; the file's settings after the edit by default. */
  writeResult?: Awaited<ReturnType<PermissionsMenuDeps["write"]>>;
}

function settings(
  patch: {
    enabled?: boolean;
    rules?: Partial<EmergencyBrakeSettings["rules"]>;
    trustedHosts?: string[];
  } = {},
): EmergencyBrakeSettings {
  return {
    enabled: patch.enabled ?? true,
    rules: { ...DEFAULT_EMERGENCY_BRAKE.rules, ...patch.rules },
    trustedHosts: patch.trustedHosts ?? [],
  };
}

interface Option {
  title: string;
  value: unknown;
  category?: string;
}

interface Harness {
  run(): Promise<void>;
  selectCalls: Array<{ title: string; current?: unknown; options: Option[] }>;
  confirmCalls: Array<{ title: string; message: string }>;
  promptCalls: unknown[];
  toasts: Array<{ variant: string; message: string }>;
  writes: BrakeSettingsEdit[];
  waits: number[];
  readonly serverCalls: number;
  readonly reads: number;
}

function harness(script: Script = {}): Harness {
  const selects = [...(script.selects ?? [])];
  const confirms = [...(script.confirms ?? [])];
  const prompts = [...(script.prompts ?? [])];
  const server = [...(script.server ?? [])];
  const selectCalls: Array<{
    title: string;
    current?: unknown;
    options: Option[];
  }> = [];
  const confirmCalls: Array<{ title: string; message: string }> = [];
  const promptCalls: unknown[] = [];
  const toasts: Array<{ variant: string; message: string }> = [];
  const writes: BrakeSettingsEdit[] = [];
  const waits: number[] = [];
  let serverCalls = 0;
  let reads = 0;
  const deps = {
    dialog: {
      select: async (call: (typeof selectCalls)[number]) => {
        selectCalls.push(call);
        return selects.shift();
      },
      confirm: async (call: (typeof confirmCalls)[number]) => {
        confirmCalls.push(call);
        return confirms.shift();
      },
      prompt: async (call: unknown) => {
        promptCalls.push(call);
        return prompts.shift();
      },
    },
    toast: (options: { variant: string; message: string }) => {
      toasts.push(options);
    },
    read: () => {
      reads++;
      return script.file ?? { status: "ok", settings: settings() };
    },
    write: async (edit: BrakeSettingsEdit) => {
      writes.push(edit);
      return script.writeResult ?? { ok: true, settings: settings() };
    },
    serverSettings: async () => {
      serverCalls++;
      return server.length > 1 ? server.shift() : server[0];
    },
    wait: async (ms: number) => {
      waits.push(ms);
    },
  } as unknown as PermissionsMenuDeps;
  return {
    run: () => openPermissionsMenu(deps),
    selectCalls,
    confirmCalls,
    promptCalls,
    toasts,
    writes,
    waits,
    get serverCalls(): number {
      return serverCalls;
    },
    get reads(): number {
      return reads;
    },
  };
}

const rows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.title, option.value]);

const sectionedRows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.category, option.title, option.value]);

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
    ]);
  });

  test("summarises the trusted hosts as the count and the first", async () => {
    const t = harness({
      server: [settings({ trustedHosts: ["a.example.com", "b.example.com"] })],
    });
    await t.run();
    expect(sectionedRows(t.selectCalls[0]?.options ?? []).at(-1)).toEqual([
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

  test("a declined confirmation writes nothing", async () => {
    const t = harness({
      server: [settings()],
      selects: ["credentialExport", "off", undefined],
      confirms: [false],
    });
    await t.run();
    expect(t.writes).toEqual([]);
    expect(t.toasts).toEqual([]);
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
});
