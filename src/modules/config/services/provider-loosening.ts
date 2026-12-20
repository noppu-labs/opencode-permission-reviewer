import type { SystemOneProviderConfig } from "../../../kernel/reviewer-config.ts";
import type { ProviderEdit } from "./provider-edit.ts";

/** A name that looks like a key pasted in: long, without an underscore, or
 *  with many digits. The edit is allowed after a confirmation. */
export function keyShapedName(name: string): boolean {
  return (
    name.length > 64 ||
    !name.includes("_") ||
    (name.match(/\d/g)?.length ?? 0) >= 8
  );
}

const COPY = {
  http: "Requests to this endpoint may travel over plain HTTP, which can expose prompts and the API key on the network.",
  remove: "Models on this provider stop being treated as System One models.",
  allModels:
    "Every model on this provider will be treated as a System One model.",
  keyShaped:
    "This looks like a key, not a variable name. The panel stores the name of an environment variable, never the key. The name will be shown in the menu and in the status.",
} as const;

function setConfirmation(
  edit: Extract<ProviderEdit, { kind: "set" }>,
  stored: SystemOneProviderConfig | undefined,
): string | undefined {
  if (edit.field === "allowInsecureHTTP") {
    return stored?.allowInsecureHTTP === true ? undefined : COPY.http;
  }
  const keyLike = edit.field === "apiKeyEnv" && keyShapedName(edit.value);
  return keyLike && stored?.apiKeyEnv !== edit.value
    ? COPY.keyShaped
    : undefined;
}

/** The sentence to confirm before saving `edit` against the stored provider. */
export function providerConfirmation(
  edit: ProviderEdit,
  stored: SystemOneProviderConfig | undefined,
): string | undefined {
  if (stored === undefined) return undefined;
  if (edit.kind === "remove") return COPY.remove;
  if (edit.kind === "set") return setConfirmation(edit, stored);
  const dropsModels = edit.kind === "unset" && edit.field === "modelIDs";
  return dropsModels && stored.modelIDs !== undefined
    ? COPY.allModels
    : undefined;
}
