import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../src/kernel/emergency-brake-settings.ts";
import type {
  PanelEdit,
  PanelKey,
  PanelSettings,
} from "../src/modules/config/models/panel-keys.ts";
import type { BrakeSettingsEdit } from "../src/modules/config/services/brake-settings-file.ts";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
import type { ProviderEdit } from "../src/modules/config/services/provider-edit.ts";
import {
  readSettingsFile,
  writeSetting,
} from "../src/modules/config/services/settings-file.ts";
import type { StoredProvider } from "../src/modules/config/services/settings-file-io.ts";
import {
  openPermissionsMenu,
  type PermissionsMenuDeps,
} from "../src/ui/permissions-menu.ts";

type Read = ReturnType<PermissionsMenuDeps["read"]>;

const PANEL: PanelSettings = {
  enforcementMode: "observe",
  escalationMode: "manual",
  sessionSteeringStrictness: "balanced",
  otherPluginAskStrictness: "balanced",
  protectedConfigEscalation: true,
};

export interface Script {
  selects?: unknown[];
  confirms?: Array<boolean | undefined>;
  prompts?: Array<string | undefined>;
  /** Successive answers; the last one repeats. */
  server?: Array<EmergencyBrakeSettings | undefined>;
  file?: Read;
  /** What a brake write answers; fixed default brake settings, the edit not applied. */
  writeResult?: Awaited<ReturnType<PermissionsMenuDeps["write"]>>;
  /** Successive panel settings the server reports; the last one repeats. The
   *  settings in the file by default, so the server agrees with the file. */
  panel?: Array<PanelSettings | undefined>;
  /** Makes the panel settings status read reject, like a silent or broken host. */
  panelRejects?: boolean;
  /** The panel settings in the file. */
  panelFile?: ReturnType<PermissionsMenuDeps["readPanel"]>;
  /** Successive reads of the panel file; the last one repeats. */
  panelFiles?: Array<ReturnType<PermissionsMenuDeps["readPanel"]>>;
  /** What a panel write answers; the file's settings with the edit by default. */
  panelWriteResult?: Awaited<ReturnType<PermissionsMenuDeps["writePanel"]>>;
  /** Reads and writes this real config file instead of the scripted panel. */
  path?: string;
  warnings?: string[];
  /** What a panel preview answers instead of `warnings`. */
  panelPreview?: Awaited<ReturnType<PermissionsMenuDeps["previewPanel"]>>;
  /** What a provider preview asks the user to confirm. */
  providerConfirmations?: string[];
  /** Runs inside `writeProvider`, to change the world between read and write. */
  beforeProviderWrite?: () => void;
  /** What a provider preview answers; no warnings by default. */
  providerPreview?: Awaited<ReturnType<PermissionsMenuDeps["previewProvider"]>>;
  /** What a provider write answers; success by default. */
  providerWrite?: Awaited<ReturnType<PermissionsMenuDeps["writeProvider"]>>;
  /** Whether a rule offers "ask"; true by default. `null` answers undefined; "reject" fails. */
  brakeAsk?: boolean | null | "reject";
  /** Which keys reload live; none by default. */
  live?: readonly PanelKey[];
}

export function settings(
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

export interface Option {
  title: string;
  value: unknown;
  category?: string;
  description?: string;
}

interface SetCall {
  options: unknown;
  /** Called right after a select, before its answer returned. */
  afterSelect: boolean;
}

export interface Harness {
  run(): Promise<void>;
  selectCalls: Array<{ title: string; current?: unknown; options: Option[] }>;
  setCalls: SetCall[];
  confirmCalls: Array<{ title: string; message: string }>;
  promptCalls: unknown[];
  toasts: Array<{ variant: string; message: string }>;
  writes: BrakeSettingsEdit[];
  panelWrites: PanelEdit[];
  /** The edits `previewPanel` was asked about. */
  previews: PanelEdit[];
  providerWrites: ProviderEdit[];
  providerExpected: Array<StoredProvider | undefined>;
  /** The settings each panel write was based on. */
  panelExpected: Array<PanelSettings | undefined>;
  waits: number[];
  readonly serverCalls: number;
  readonly reads: number;
}

export function harness(script: Script = {}): Harness {
  const selects = [...(script.selects ?? [])];
  const confirms = [...(script.confirms ?? [])];
  const prompts = [...(script.prompts ?? [])];
  const server = [...(script.server ?? [])];
  const selectCalls: Array<{
    title: string;
    current?: unknown;
    options: Option[];
  }> = [];
  const setCalls: SetCall[] = [];
  let lastDialog = "other";
  let selectSettled = true;
  const confirmCalls: Array<{ title: string; message: string }> = [];
  const promptCalls: unknown[] = [];
  const toasts: Array<{ variant: string; message: string }> = [];
  const writes: BrakeSettingsEdit[] = [];
  const waits: number[] = [];
  const panelWrites: PanelEdit[] = [];
  const previews: PanelEdit[] = [];
  const providerWrites: ProviderEdit[] = [];
  const providerExpected: Array<StoredProvider | undefined> = [];
  const panelExpected: Array<PanelSettings | undefined> = [];
  const panel = [
    ...(script.panel ??
      (script.panelFile?.status === "ok"
        ? [script.panelFile.settings]
        : [PANEL])),
  ];
  const files = [...(script.panelFiles ?? [])];
  const scriptedPanel = (): ReturnType<PermissionsMenuDeps["readPanel"]> =>
    (files.length > 1 ? files.shift() : files[0]) ??
    script.panelFile ?? { status: "ok", settings: PANEL };
  let serverCalls = 0;
  let reads = 0;
  const deps = {
    dialog: {
      select: (call: (typeof selectCalls)[number]) => {
        selectCalls.push(call);
        lastDialog = "select";
        selectSettled = false;
        queueMicrotask(() => {
          selectSettled = true;
        });
        return Promise.resolve(selects.shift());
      },
      set: (options: unknown) => {
        setCalls.push({
          options,
          afterSelect: lastDialog === "select" && !selectSettled,
        });
        lastDialog = "set";
      },
      confirm: async (call: (typeof confirmCalls)[number]) => {
        lastDialog = "other";
        confirmCalls.push(call);
        return confirms.shift();
      },
      prompt: async (call: unknown) => {
        lastDialog = "other";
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
    readPanel: () =>
      script.path === undefined
        ? scriptedPanel()
        : readSettingsFile(script.path),
    writePanel: async (edit: PanelEdit, expected?: PanelSettings) => {
      panelWrites.push(edit);
      panelExpected.push(expected);
      if (script.path !== undefined)
        return writeSetting(script.path, edit, expected);
      const stored =
        script.panelFile?.status === "error"
          ? PANEL
          : (script.panelFile?.settings ?? PANEL);
      return (
        script.panelWriteResult ?? {
          ok: true,
          settings:
            edit.kind === "set"
              ? { ...stored, [edit.key]: edit.value }
              : stored,
          warnings: script.warnings ?? [],
        }
      );
    },
    previewPanel: async (edit: PanelEdit) => {
      previews.push(edit);
      return (
        script.panelPreview ?? {
          ok: true as const,
          settings: PANEL,
          warnings: script.warnings ?? [],
        }
      );
    },
    previewProvider: async () =>
      script.providerPreview ?? {
        ok: true as const,
        settings: PANEL,
        warnings: script.warnings ?? [],
        confirmations: script.providerConfirmations ?? [],
        stored: { value: "stored-as-previewed" },
      },
    writeProvider: async (edit: ProviderEdit, expected?: StoredProvider) => {
      providerWrites.push(edit);
      providerExpected.push(expected);
      script.beforeProviderWrite?.();
      return (
        script.providerWrite ?? {
          ok: true as const,
          settings: PANEL,
          warnings: [],
        }
      );
    },
    panelSettings: async () => {
      if (script.panelRejects) throw new Error("status failed");
      return panel.length > 1 ? panel.shift() : panel[0];
    },
    reloadOf: (key: PanelKey) =>
      script.live?.includes(key) === true ? "live" : "restart",
    serverSettings: async () => {
      serverCalls++;
      return server.length > 1 ? server.shift() : server[0];
    },
    brakeAsk: async () => {
      if (script.brakeAsk === "reject") throw new Error("brakeAsk failed");
      if (script.brakeAsk === null) return undefined;
      return script.brakeAsk ?? true;
    },
    wait: async (ms: number) => {
      waits.push(ms);
    },
  } as unknown as PermissionsMenuDeps;
  return {
    run: () => openPermissionsMenu(deps),
    selectCalls,
    setCalls,
    confirmCalls,
    promptCalls,
    toasts,
    writes,
    panelWrites,
    panelExpected,
    previews,
    providerWrites,
    providerExpected,
    waits,
    get serverCalls(): number {
      return serverCalls;
    },
    get reads(): number {
      return reads;
    },
  };
}

export const rows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.title, option.value]);

export const sectionedRows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.category, option.title, option.value]);

export const options = (call: { options: Option[] } | undefined): string[] =>
  (call?.options ?? []).map((option) => option.title);

export function pickRowIn(
  section: string,
  key: string,
  choice: string,
  more: Script = {},
): ReturnType<typeof harness> {
  return harness({ ...more, selects: [`section:${section}`, key, choice] });
}

const DEFAULTS = resolvePanelSettings({});
export const withDefaults = (patch: PanelSettings = {}): Script => ({
  panelFile: { status: "ok", settings: { ...DEFAULTS, ...patch } },
});

export function prompted(
  section: string,
  key: string,
  input: string | undefined,
  more: Script = {},
): ReturnType<typeof harness> {
  return harness({
    ...more,
    selects: [`section:${section}`, key],
    prompts: [input],
  });
}
