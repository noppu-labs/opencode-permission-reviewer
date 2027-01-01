import type { ProviderEdit } from "../modules/config/services/provider-edit.ts";
import {
  parseModelIDs,
  saveProvider,
} from "./permissions-menu-provider-edit.ts";
import { HINTS, type Provider } from "./permissions-menu-provider-rows.ts";
import type { PanelMenuDeps } from "./permissions-menu-save.ts";

export async function ask(
  deps: PanelMenuDeps,
  label: string,
  description: string,
  value: string | undefined,
): Promise<string | undefined> {
  return deps.dialog.prompt({
    title: label,
    description,
    ...(value === undefined ? {} : { value }),
  });
}

/** For a field that may be absent and is set: change it or fall back. */
async function changeOrFallBack(
  deps: PanelMenuDeps,
  label: string,
): Promise<"change" | "fallback" | undefined> {
  return deps.dialog.select<"change" | "fallback">({
    title: label,
    options: [
      { title: "Change…", value: "change" },
      { title: "Use the OpenCode provider config", value: "fallback" },
    ],
  });
}

export async function editText(
  deps: PanelMenuDeps,
  field: "baseURL" | "apiKeyEnv",
  label: string,
  stored: string | undefined,
): Promise<void> {
  if (stored !== undefined) {
    const action = await changeOrFallBack(deps, label);
    if (action === undefined) return;
    if (action === "fallback") {
      await saveProvider(deps, { kind: "unset", field }, label);
      return;
    }
  }
  const input = await ask(deps, label, HINTS[field], stored);
  const value = input?.trim();
  if (value === undefined) return;
  if (value === "") {
    deps.toast({ variant: "warning", message: `${label} cannot be empty` });
    return;
  }
  await saveProvider(deps, { kind: "set", field, value }, label);
}

export async function editModelIDs(
  deps: PanelMenuDeps,
  stored: Provider | undefined,
): Promise<void> {
  const input = await ask(
    deps,
    "Model IDs",
    HINTS.modelIDs,
    stored?.modelIDs?.join(", "),
  );
  if (input === undefined) return;
  const ids = parseModelIDs(input);
  const edit: ProviderEdit =
    ids.length === 0
      ? { kind: "unset", field: "modelIDs" }
      : { kind: "set", field: "modelIDs", value: ids };
  await saveProvider(deps, edit, "Model IDs");
}

export async function addProvider(deps: PanelMenuDeps): Promise<void> {
  const providerID = (
    await ask(deps, "Provider ID", HINTS.providerID, undefined)
  )?.trim();
  if (providerID === undefined) return;
  const input = await ask(deps, "Model IDs", HINTS.modelIDs, undefined);
  if (input === undefined) return;
  const ids = parseModelIDs(input);
  await saveProvider(
    deps,
    { kind: "add", providerID, ...(ids.length === 0 ? {} : { modelIDs: ids }) },
    "Provider",
  );
}

export async function editPlainHttp(
  deps: PanelMenuDeps,
  stored: Provider | undefined,
): Promise<void> {
  const chosen = await deps.dialog.select<"on" | "off">({
    title: "Allow plain HTTP",
    current: stored?.allowInsecureHTTP === true ? "on" : "off",
    options: [
      {
        title: "on",
        value: "on",
        description: "plain http to a remote host",
      },
      {
        title: "off",
        value: "off",
        description: "https or localhost only",
      },
    ],
  });
  if (chosen === undefined) return;
  await saveProvider(
    deps,
    chosen === "on"
      ? { kind: "set", field: "allowInsecureHTTP", value: true }
      : { kind: "unset", field: "allowInsecureHTTP" },
    "Allow plain HTTP",
  );
}
