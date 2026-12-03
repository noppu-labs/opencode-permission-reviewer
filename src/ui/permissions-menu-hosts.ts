import {
  type EmergencyBrakeSettings,
  normalizeHostPattern,
} from "../kernel/emergency-brake-settings.ts";
import type { MenuUi } from "./permissions-menu-rows.ts";

const ADD_HOST = "add";

type Save = (
  edit: { kind: "addHost" | "removeHost"; host: string },
  done: string,
) => Promise<void>;

async function addHost(
  deps: MenuUi,
  settings: EmergencyBrakeSettings,
  save: Save,
): Promise<void> {
  const input = await deps.dialog.prompt({
    title: "Add trusted host",
    description:
      "A host name such as api.example.com, or *.example.com for its subdomains.",
    placeholder: "api.example.com",
  });
  if (input === undefined) return;
  const host = normalizeHostPattern(input);
  if (host === undefined) {
    deps.toast({
      variant: "warning",
      message: `"${input.trim()}" is not a host pattern. Use a name such as api.example.com or *.example.com.`,
    });
    return;
  }
  if (settings.trustedHosts.includes(host)) {
    deps.toast({ variant: "warning", message: `${host} is already trusted` });
    return;
  }
  await save({ kind: "addHost", host }, `Trusted host added: ${host}`);
}

/** The trusted hosts dialog: pick a host to remove, or add one. */
export async function editHosts(
  deps: MenuUi,
  settings: EmergencyBrakeSettings,
  save: Save,
): Promise<void> {
  const chosen = await deps.dialog.select<string>({
    title: "Trusted hosts",
    options: [
      ...settings.trustedHosts.map((host) => ({ title: host, value: host })),
      { title: "Add host…", value: ADD_HOST },
    ],
  });
  if (chosen === undefined) return;
  if (chosen === ADD_HOST) {
    await addHost(deps, settings, save);
    return;
  }
  const confirmed = await deps.dialog.confirm({
    title: "Remove trusted host?",
    message: `Credential export checks will flag network commands to ${chosen} again.`,
  });
  if (confirmed !== true) return;
  await save(
    { kind: "removeHost", host: chosen },
    `Trusted host removed: ${chosen}`,
  );
}
