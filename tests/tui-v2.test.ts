import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setGlobalConfigPathForTests } from "../src/modules/config/services/loader.ts";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import { createUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { defined, request } from "./helpers.ts";
import { resolveReviewTheme, setupTuiV2, testRender } from "./tui-loader.ts";
import type { Channel } from "./tui-v2-feed-data.ts";
import { subscription } from "./tui-v2-feed-rpc.ts";

test("TUI resolves nested, flat, and unavailable host themes", () => {
  expect(
    resolveReviewTheme({
      background: { surface: { overlay: "nested-background" } },
      text: {
        default: "nested-text",
        subdued: "nested-muted",
        status: { running: "nested-info" },
        feedback: {
          success: { default: "nested-success" },
          error: { default: "nested-error" },
          warning: { default: "nested-warning" },
        },
      },
    }),
  ).toEqual({
    backgroundPanel: "nested-background",
    text: "nested-text",
    textMuted: "nested-muted",
    info: "nested-info",
    success: "nested-success",
    error: "nested-error",
    warning: "nested-warning",
  });
  expect(
    resolveReviewTheme({
      background: { raised: { base: "current-background" } },
      text: {
        base: "current-text",
        muted: "current-muted",
        feedback: {
          info: { base: "current-info" },
          success: { base: "current-success" },
          error: { base: "current-error" },
          warning: { base: "current-warning" },
        },
      },
    }),
  ).toEqual({
    backgroundPanel: "current-background",
    text: "current-text",
    textMuted: "current-muted",
    info: "current-info",
    success: "current-success",
    error: "current-error",
    warning: "current-warning",
  });
  expect(
    resolveReviewTheme({
      backgroundPanel: "flat-background",
      text: "flat-text",
      textMuted: "flat-muted",
      info: "flat-info",
      success: "flat-success",
      error: "flat-error",
      warning: "flat-warning",
    }),
  ).toEqual({
    backgroundPanel: "flat-background",
    text: "flat-text",
    textMuted: "flat-muted",
    info: "flat-info",
    success: "flat-success",
    error: "flat-error",
    warning: "flat-warning",
  });
  expect(resolveReviewTheme(undefined)).toMatchObject({
    backgroundPanel: expect.any(String),
    text: expect.any(String),
  });
});

test("TUI restores authoritative snapshots after disconnect and isolates routes, revisions, and generations", async () => {
  const directory = "/workspace/fixture";
  let sessionID = "ses_main";
  let modeDepth = 0;
  let snapshots = 0;
  let releaseSnapshot!: () => void;
  const snapshotGate = new Promise<void>((resolve) => {
    releaseSnapshot = resolve;
  });
  let render!: () => unknown;
  const toasts: unknown[] = [];
  const reviewing = {
    ...createUiStatus(request(), "reviewing", {
      model: "fixture/reviewer",
      variant: "max",
      timeoutMs: 10000,
    }),
    action: `printf ${"long action ".repeat(30)}\nsecond line\tend`,
  };
  let snapshot = {
    directory,
    generation: "generation_first",
    revision: 1,
    reviews: [reviewing],
  };
  const channels: Channel[] = [];
  const ctx = {
    location: { directory },
    data: { session: { get: () => ({ location: { directory } }) } },
    keymap: {
      layer: () => {},
      mode: {
        push: () => {
          modeDepth++;
          return () => {
            modeDepth--;
          };
        },
      },
    },
    ui: {
      router: { current: () => ({ type: "session", sessionID }) },
      toast: { show: (value: unknown) => toasts.push(value) },
      slot: (definition: { append?: string; render(): unknown }) => {
        if (definition.append === "app") render = definition.render;
        return () => {};
      },
    },
    client: {
      event: {
        subscribe: () => {
          throw new Error(
            "TUI snapshot loading must not depend on a generic host event",
          );
        },
      },
      rpc: () => ({
        snapshot: async () => {
          snapshots++;
          if (snapshots > 1) await snapshotGate;
          return snapshot;
        },
        events: {
          subscribe: (
            _name: string,
            { signal }: { signal: AbortSignal },
          ): AsyncGenerator<unknown, void, unknown> =>
            subscription(channels, signal),
        },
      }),
    },
  } as unknown as Parameters<typeof setupTuiV2>[0];
  const dispose = await setupTuiV2(ctx);
  const view = await testRender(() => render() as Element, {
    width: 100,
    height: 24,
  });
  const waitForFrame = async (text: string, present = true): Promise<void> => {
    const deadline = Date.now() + 3000;
    do {
      await view.flush();
      if (view.captureCharFrame().includes(text) === present) return;
      await Bun.sleep(10);
    } while (Date.now() < deadline);
    expect(
      view.captureCharFrame().includes(text),
      view.captureCharFrame(),
    ).toBe(present);
  };
  try {
    await waitForFrame("Reviewing this permission");
    const progressFrame = view.captureCharFrame();
    const occupied = progressFrame.split("\n").filter((line) => line.trim());
    expect(occupied).toHaveLength(2);
    expect(progressFrame.split("\n").findIndex((line) => line.trim())).toBe(22);
    expect(occupied[0]).toContain("Reviewing this permission · reviewer · max");
    expect(occupied[0]).not.toContain("fixture/");
    expect(occupied[1]).toContain("printf long action");
    const firstElapsed = Number(progressFrame.match(/(\d+\.\d)s/)?.[1]);
    await Bun.sleep(700);
    await view.flush();
    expect(
      Number(view.captureCharFrame().match(/(\d+\.\d)s/)?.[1]),
    ).toBeGreaterThan(firstElapsed);
    expect(modeDepth).toBe(1);
    sessionID = "ses_other";
    await waitForFrame("Reviewing this permission", false);
    expect(modeDepth).toBe(0);
    sessionID = "ses_main";
    await waitForFrame("Reviewing this permission");
    expect(modeDepth).toBe(1);

    snapshot = {
      directory,
      generation: "generation_second",
      revision: 2,
      reviews: [
        createUiStatus(request(), "denied", {
          model: "fixture/reviewer",
          variant: "max",
          timeoutMs: 10000,
          reason: "Authoritative denial",
        }),
      ],
    };
    const firstChannel = defined(channels[0], "first channel");
    firstChannel.ended = true;
    firstChannel.wake?.();
    await waitForFrame("Review status unavailable");
    expect(view.captureCharFrame()).not.toContain("Review approved");
    expect(modeDepth).toBe(0);
    releaseSnapshot();
    await waitForFrame("Review blocked");
    expect(snapshots).toBe(2);
    expect(view.captureCharFrame()).toContain("Review blocked");
    const channel = defined(channels.at(-1), "latest channel");
    channel.queue.push(
      {
        location: { directory },
        data: {
          directory,
          revision: 999,
          status: createUiStatus(request(), "approved", {
            model: "fixture/reviewer",
            variant: "max",
            timeoutMs: 10000,
          }),
        },
      },
      {
        location: { directory },
        data: {
          directory,
          generation: "generation_second",
          revision: 1,
          status: createUiStatus(request(), "approved", {
            model: "fixture/reviewer",
            variant: "max",
            timeoutMs: 10000,
          }),
        },
      },
      {
        location: { directory: "/other" },
        data: {
          directory: "/other",
          generation: "generation_second",
          revision: 3,
          status: createUiStatus(request(), "manual", {
            model: "fixture/reviewer",
            variant: "max",
            timeoutMs: 10000,
          }),
        },
      },
    );
    channel.wake?.();
    await Bun.sleep(10);
    await view.flush();
    expect(view.captureCharFrame()).toContain("Review blocked");
    expect(view.captureCharFrame()).not.toContain("Review approved");
    expect(toasts).toHaveLength(0);
  } finally {
    releaseSnapshot();
    dispose();
    view.renderer.destroy();
  }
  expect(modeDepth).toBe(0);
}, 10000);

interface Layer {
  mode?: string;
  commands: Array<{
    id: string;
    title?: string;
    palette?: boolean;
    slash?: { name: string };
    run: () => Promise<void>;
  }>;
}

interface Option {
  title: string;
  value: unknown;
}

interface PermissionsHost {
  ctx: Parameters<typeof setupTuiV2>[0];
  selects: Array<{ title: string; options: Option[] }>;
  command(): Layer["commands"][number];
  layers: Array<() => Layer>;
}

function permissionsHost(options: {
  status?: unknown;
  layerThrows?: boolean;
  /** Successive answers to the select dialogs; dismissed once used up. */
  answers?: unknown[];
}): PermissionsHost {
  const answers = [...(options.answers ?? [])];
  const factories: Array<() => Layer> = [];
  const selects: Array<{ title: string; options: Option[] }> = [];
  const ctx = {
    location: { directory: "/workspace/fixture" },
    data: { session: { get: (): undefined => undefined } },
    keymap: {
      layer: (factory: () => Layer): void => {
        if (options.layerThrows) throw new Error("unsupported");
        factories.push(factory);
      },
      mode: { push: (): (() => void) => (): void => {} },
    },
    ui: {
      router: { current: (): { type: string } => ({ type: "home" }) },
      toast: { show: (): void => {} },
      slot: (): (() => void) => (): void => {},
      dialog: {
        select: async (call: {
          title: string;
          options: Option[];
        }): Promise<unknown> => {
          selects.push(call);
          return answers.shift();
        },
        set: (): void => {},
      },
    },
    client: {
      rpc: (): object => ({
        snapshot: (): Promise<never> => new Promise(() => {}),
        status: async (): Promise<unknown> => options.status,
        events: {
          subscribe: (
            _name: string,
            { signal }: { signal: AbortSignal },
          ): AsyncGenerator<unknown, void, unknown> => subscription([], signal),
        },
      }),
    },
  } as unknown as Parameters<typeof setupTuiV2>[0];
  const command = (): Layer["commands"][number] =>
    defined(factories[0], "layer")().commands[0] as Layer["commands"][number];
  return { ctx, selects, command, layers: factories };
}

const brakeFile: string[] = [];
afterEach(() => {
  setGlobalConfigPathForTests(undefined);
  for (const dir of brakeFile.splice(0)) rmSync(dir, { recursive: true });
});

test("TUI registers a /permission-reviewer command in the palette", async () => {
  const fixture = permissionsHost({});
  const dispose = await setupTuiV2(fixture.ctx);
  try {
    expect(fixture.layers).toHaveLength(1);
    const command = fixture.command();
    expect(command.id).toBe("permission-reviewer.permissions");
    // The slash list and the palette run in the autocomplete and modal modes,
    // where a base-mode layer is unreachable.
    expect(fixture.layers[0]?.().mode).toBe("global");
    expect(command.slash?.name).toBe("permission-reviewer");
    expect(command.title).toBe("Permission reviewer");
    expect(command.palette).toBe(true);
  } finally {
    dispose();
  }
});

test("TUI still starts when the host rejects the keymap layer", async () => {
  const fixture = permissionsHost({ layerThrows: true });
  const dispose = await setupTuiV2(fixture.ctx);
  expect(fixture.layers).toHaveLength(0);
  dispose();
});

test("/permission-reviewer shows the settings the server reports", async () => {
  const home = mkdtempSync(join(tmpdir(), "permissions-menu-"));
  brakeFile.push(home);
  setGlobalConfigPathForTests(join(home, "permission-reviewer.jsonc"));
  const fixture = permissionsHost({
    status: {
      emergencyBrake: {
        enabled: false,
        rules: { credentialExport: false },
        trustedHosts: ["a.example.com"],
      },
    },
  });
  const dispose = await setupTuiV2(fixture.ctx);
  try {
    await fixture.command().run();
    expect(fixture.selects).toHaveLength(1);
    expect(fixture.selects[0]?.title).toBe("Permission reviewer");
    expect(fixture.selects[0]?.options.map((option) => option.title)).toEqual([
      "Enabled  off",
      "System destruction  on · brake off",
      "Device destruction  on · brake off",
      "Credential export  off · brake off",
      "Trusted hosts  1 · a.example.com",
      "Ask before config changes  on · running value unknown",
      "Safety modes ›",
      "Reviewer ›",
      "Thresholds ›",
      "Timing ›",
      "Audit and debug ›",
      "Providers ›",
    ]);
  } finally {
    dispose();
  }
});

test("/permission-reviewer reads the global file when the server reports no settings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "permissions-menu-"));
  brakeFile.push(dir);
  const path = join(dir, "permission-reviewer.jsonc");
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } }');
  setGlobalConfigPathForTests(path);
  const fixture = permissionsHost({ status: {} });
  const dispose = await setupTuiV2(fixture.ctx);
  try {
    await fixture.command().run();
    expect(fixture.selects[0]?.options[0]?.title).toBe("Enabled  off");
  } finally {
    dispose();
  }
});

test("/permission-reviewer passes the status settings to the settings rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "permissions-menu-"));
  brakeFile.push(dir);
  const path = join(dir, "permission-reviewer.jsonc");
  writeFileSync(path, '{ "enforcementMode": "observe" }');
  setGlobalConfigPathForTests(path);
  const fixture = permissionsHost({
    status: {
      emergencyBrake: { enabled: true },
      settings: { ...resolvePanelSettings({}), enforcementMode: "enforce" },
    },
    answers: ["section:safety"],
  });
  const dispose = await setupTuiV2(fixture.ctx);
  try {
    await fixture.command().run();
    const section = fixture.selects.find(
      (call) => call.title === "Safety modes",
    );
    expect(section?.options[0]?.title).toBe(
      "Enforcement mode  enforce · file: observe",
    );
  } finally {
    dispose();
  }
});

test("/permission-reviewer offers ask only when the server reports brakeAsk", async () => {
  const statuses: Array<[unknown, string[]]> = [
    [{ brakeAsk: true }, ["on", "ask", "off"]],
    [{ brakeAsk: false }, ["on", "off"]],
    [{}, ["on", "off"]],
  ];
  for (const [status, expected] of statuses) {
    const fixture = permissionsHost({
      status,
      answers: ["credentialExport", undefined],
    });
    const dispose = await setupTuiV2(fixture.ctx);
    try {
      await fixture.command().run();
      const rule = fixture.selects.find(
        (call) => call.title === "Credential export",
      );
      expect(rule?.options.map((option) => option.title)).toEqual(expected);
    } finally {
      dispose();
    }
  }
});
