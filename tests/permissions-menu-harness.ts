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

export interface Script {
  selects?: unknown[];
  confirms?: Array<boolean | undefined>;
  prompts?: Array<string | undefined>;
  /** Successive answers; the last one repeats. */
  server?: Array<EmergencyBrakeSettings | undefined>;
  file?: Read;
  /** What a write answers; the file's settings after the edit by default. */
  writeResult?: Awaited<ReturnType<PermissionsMenuDeps["write"]>>;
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
}

export interface Harness {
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

export const rows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.title, option.value]);

export const sectionedRows = (options: Option[]): unknown[][] =>
  options.map((option) => [option.category, option.title, option.value]);
