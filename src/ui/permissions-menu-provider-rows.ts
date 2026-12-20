import type { PanelSettings } from "../modules/config/models/panel-keys.ts";

export type Provider = NonNullable<PanelSettings["systemOneProvider"]>;
export type ProviderRow =
  | "providerID"
  | "baseURL"
  | "apiKeyEnv"
  | "modelIDs"
  | "allowInsecureHTTP"
  | "remove"
  | "invalid";

const HOST_CONFIG = "from OpenCode provider config";

const FIELDS = [
  ["providerID", "Provider ID", "not set"],
  ["baseURL", "Base URL", HOST_CONFIG],
  ["apiKeyEnv", "API key variable", HOST_CONFIG],
  ["modelIDs", "Model IDs", "all models"],
  ["allowInsecureHTTP", "Allow plain HTTP", "off"],
] as const;

export const HINTS: Readonly<Record<(typeof FIELDS)[number][0], string>> = {
  providerID: "the OpenCode provider whose models System One decides for",
  baseURL:
    "https or localhost; a trailing slash and /v1 are removed when it is saved",
  apiKeyEnv: "the variable's name, not the key",
  modelIDs: "comma-separated; leave empty for every model on the provider",
  allowInsecureHTTP: "lets the base URL be plain http to a remote host",
};

function shown(
  provider: Provider | undefined,
  field: string,
  fallback: string,
): string {
  const value = provider?.[field as keyof Provider];
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "on" : "off";
  return value ?? fallback;
}

/** `Label  value`, with `· file: value` when the stored value is not the one
 *  the server is running, or a note that the running value is not known. */
function title(
  label: string,
  field: string,
  fallback: string,
  running: PanelSettings | undefined,
  file: Provider | undefined,
): string {
  const stored = shown(file, field, fallback);
  if (running === undefined)
    return `${label}  ${stored} · running value unknown`;
  const now = shown(running.systemOneProvider, field, fallback);
  return now === stored
    ? `${label}  ${now}`
    : `${label}  ${now} · file: ${stored}`;
}

export function providerOptions(
  file: Provider | undefined,
  issue: string | undefined,
  running: PanelSettings | undefined,
): { title: string; value: ProviderRow; description?: string }[] {
  const rows = FIELDS.map(([field, label, fallback]) => ({
    title: title(label, field, fallback, running, file),
    value: field as ProviderRow,
    description: HINTS[field],
  }));
  const invalid =
    issue === undefined
      ? []
      : [{ title: `Provider (invalid)  ${issue}`, value: "invalid" as const }];
  const removable = file !== undefined || issue !== undefined;
  return [
    ...invalid,
    ...rows,
    ...(removable
      ? [{ title: "Remove provider…", value: "remove" as const }]
      : []),
  ];
}
