import type { PanelSettings } from "../models/panel-keys.ts";
import { resolveSystemOneProvider } from "../models/system-one-provider-config.ts";
import { resolveConfig } from "./config.ts";
import { parseJsoncStrict } from "./jsonc.ts";
import { readConfigText } from "./layer-read.ts";
import {
  CHANGED,
  newWarnings,
  resolvePanelSettings,
} from "./panel-settings.ts";
import {
  type ProviderEdit,
  planProviderEdit,
  sameValue,
} from "./provider-edit.ts";
import {
  configText,
  EMPTY_OBJECT,
  errorMessage,
  loadChange,
  type PanelWriteResult,
  replaceFile,
} from "./settings-file-io.ts";

function refused(message: string): PanelWriteResult {
  return { ok: false, message };
}

function parseProvider(path: string, text: string): Record<string, unknown> {
  try {
    return parseJsoncStrict(text);
  } catch (error) {
    throw new Error(`${path} is not valid JSONC (${errorMessage(error)})`);
  }
}

async function apply(
  path: string,
  edit: ProviderEdit,
  commit: boolean,
  expected?: PanelSettings,
): Promise<PanelWriteResult> {
  try {
    // Loaded first so nothing is awaited between reading the file and replacing it.
    const change = await loadChange();
    const read = readConfigText(path);
    if (read.status === "error") return refused(read.message);
    const exists = read.status === "ok";
    const text = exists ? configText(read.text) : EMPTY_OBJECT;
    const raw = parseProvider(path, text);
    if (
      expected !== undefined &&
      !sameValue(
        resolvePanelSettings(raw).systemOneProvider,
        expected.systemOneProvider,
      )
    ) {
      return refused(CHANGED);
    }
    const plan = planProviderEdit(raw, edit);
    if (!plan.ok) return refused(plan.message);
    if (plan.changes.length === 0) {
      return {
        ok: true,
        settings: resolvePanelSettings(raw),
        warnings: [],
        confirmations: [],
        unchanged: true,
      };
    }
    let edited = text;
    for (const { path: at, value } of plan.changes) {
      edited = change(edited, [...at], value);
    }
    const after = parseProvider(path, edited);
    if (
      !sameValue(
        resolveConfig(after).systemOneProvider,
        resolveSystemOneProvider(plan.next),
      )
    ) {
      return refused("the provider did not come out as requested");
    }
    if (commit) replaceFile(path, exists ? edited : `${edited}\n`, !exists);
    return {
      ok: true,
      settings: resolvePanelSettings(after),
      warnings: newWarnings(raw, after),
      confirmations: plan.confirmations,
    };
  } catch (error) {
    return refused(errorMessage(error));
  }
}

/** Apply one provider edit to the config file at `path` (the global file),
 *  leaving every byte outside the edited fields as it was. Refuses an edit that
 *  would make a valid escalation reviewer unusable. Asks nothing; the UI owns
 *  confirmation, from `confirmations`. With `expected`, refuses when the stored
 *  provider no longer matches it. */
export function writeProvider(
  path: string,
  edit: ProviderEdit,
  expected?: PanelSettings,
): Promise<PanelWriteResult> {
  return apply(path, edit, true, expected);
}

/** The result `writeProvider` would give, without writing. */
export function previewProvider(
  path: string,
  edit: ProviderEdit,
): Promise<PanelWriteResult> {
  return apply(path, edit, false);
}
