import { saveProvider } from "./permissions-menu-provider-edit.ts";
import {
  addProvider,
  ask,
  editModelIDs,
  editPlainHttp,
  editText,
} from "./permissions-menu-provider-fields.ts";
import {
  HINTS,
  type Provider,
  type ProviderRow,
  providerOptions,
} from "./permissions-menu-provider-rows.ts";
import { selectLarge } from "./permissions-menu-rows.ts";
import type { PanelMenuDeps } from "./permissions-menu-save.ts";

async function editProviderID(
  deps: PanelMenuDeps,
  stored: Provider | undefined,
): Promise<void> {
  const input = (
    await ask(deps, "Provider ID", HINTS.providerID, stored?.providerID)
  )?.trim();
  if (input === undefined) return;
  await saveProvider(
    deps,
    { kind: "set", field: "providerID", value: input },
    "Provider ID",
  );
}

/** Edits to a provider that is in the file (valid or not). */
async function editExisting(
  deps: PanelMenuDeps,
  row: Exclude<ProviderRow, "remove" | "invalid">,
  stored: Provider | undefined,
): Promise<void> {
  switch (row) {
    case "providerID":
      return editProviderID(deps, stored);
    case "baseURL":
      return editText(deps, row, "Base URL", stored?.baseURL);
    case "apiKeyEnv":
      return editText(deps, row, "API key variable", stored?.apiKeyEnv);
    case "modelIDs":
      return editModelIDs(deps, stored);
    case "allowInsecureHTTP":
      return editPlainHttp(deps, stored);
  }
}

async function editRow(
  deps: PanelMenuDeps,
  row: ProviderRow,
  stored: Provider | undefined,
  issue: string | undefined,
): Promise<void> {
  if (row === "invalid") return;
  if (row === "remove")
    return saveProvider(deps, { kind: "remove" }, "Provider");
  if (stored === undefined && issue === undefined) {
    if (row === "providerID") return addProvider(deps);
    deps.toast({ variant: "warning", message: "Add a provider ID first." });
    return;
  }
  return editExisting(deps, row, stored);
}

/** The providers section: reopens after each edit and returns when dismissed. */
export async function openProviders(deps: PanelMenuDeps): Promise<void> {
  for (;;) {
    const file = deps.readPanel();
    if (file.status === "error") {
      deps.toast({
        variant: "error",
        message: `Could not read the settings: ${file.message}`,
      });
      return;
    }
    const stored = file.settings.systemOneProvider;
    // biome-ignore lint/performance/noAwaitInLoops: the section reopens only after the previous edit finished, and reads the settings that edit changed
    const running = await deps.panelSettings();
    const row = await selectLarge<ProviderRow>(deps.dialog, {
      title: "Providers",
      options: providerOptions(stored, file.providerIssue, running),
    });
    if (row === undefined) return;
    await editRow(deps, row, stored, file.providerIssue);
  }
}
