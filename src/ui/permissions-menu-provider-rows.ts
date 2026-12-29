import type { PanelSettings } from "../modules/config/models/panel-keys.ts";

export type Provider = NonNullable<PanelSettings["systemOneProvider"]>;
const HOST_CONFIG = "from OpenCode provider config";

const FIELDS = [
  ["providerID", "Provider ID", "not set"],
  ["baseURL", "Base URL", HOST_CONFIG],
  ["apiKeyEnv", "API key variable", HOST_CONFIG],
  ["modelIDs", "Model IDs", "all models"],
  ["allowInsecureHTTP", "Allow plain HTTP", "off"],
] as const;

export type ProviderField = (typeof FIELDS)[number][0];
export type ProviderRow = ProviderField | "remove" | "invalid";

export const HINTS: Readonly<Record<ProviderField, string>> = {
  providerID: "the OpenCode provider whose models System One decides for",
  baseURL:
    "https or localhost; a trailing slash, a final /v1 or /v1/systemone are removed when it is saved",
  apiKeyEnv: "the variable's name, not the key",
  modelIDs: "comma-separated; leave empty for every model on the provider",
  allowInsecureHTTP: "lets the base URL be plain http to a remote host",
};

const ROW_HINTS: Readonly<Record<ProviderField, string>> = {
  providerID: "OpenCode provider with the models",
  baseURL: "https, or localhost",
  apiKeyEnv: "name only, not the key",
  modelIDs: "comma-separated; empty means all",
  allowInsecureHTTP: "lets the base URL be plain http to a remote host",
};

function shown(
  provider: Provider | undefined,
  field: ProviderField,
  fallback: string,
): string {
  const value = provider?.[field];
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "on" : "off";
  return value ?? fallback;
}

/** `Label  value`, with `· file: value` when it differs from the running one. */
function title(
  label: string,
  field: ProviderField,
  fallback: string,
  running: PanelSettings | undefined,
  file: Provider | undefined,
  issue: string | undefined,
): string {
  if (issue !== undefined) {
    return issue.includes(`systemOneProvider.${field} `)
      ? `${label}  invalid: ${issue}`
      : `${label}  not used while the provider is invalid`;
  }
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
    title: title(label, field, fallback, running, file, issue),
    value: field,
    description: ROW_HINTS[field],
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
