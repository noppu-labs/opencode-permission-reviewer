import { isRecord } from "../../../utils/is-record.ts";
import { resolveSystemOneProvider } from "../models/system-one-provider-config.ts";
import { SYSTEM_ONE_PROVIDERS } from "../models/system-one-providers.ts";
import type { ProviderEdit } from "./provider-edit.ts";
import { isValidEscalationReviewer } from "./reviewer-model.ts";

/** A name that looks like a key pasted in: long, mixed case, without an
 *  underscore, or with many digits. The loader refuses over 128 characters and
 *  the built-in key shapes outright; this asks about the rest. Stricter is
 *  safe: the edit is still allowed after a confirmation. */
export function keyShapedName(name: string): boolean {
  return (
    name.length >= 40 ||
    !name.includes("_") ||
    (name.match(/\d/g)?.length ?? 0) >= 8 ||
    (/[a-z]/.test(name) && /[A-Z]/.test(name))
  );
}

const KEY_WORD = /^(?:API)?(?:KEY|TOKEN|SECRET|PAT)S?\d{0,2}$/;
const WORD_BEFORE = /^(?:[A-Z]{1,14}\d{0,2}|[A-Z\d]{1,3})$/;
const WORD_AFTER =
  /^(?:[A-Z]{1,6}\d{0,2}|\d{1,4}|DEFAULT|DEVELOPMENT|PERSONAL|PRIMARY|PRODUCTION|SECONDARY|STAGING|TESTING)$/;

/** Capitals with a word such as KEY or TOKEN: at most five words before it and
 *  two after it. Longer or mixed parts may be a key. */
function isPlainName(name: string): boolean {
  const words = name.split("_");
  const key = words.map((word) => KEY_WORD.test(word)).lastIndexOf(true);
  return (
    key > 0 &&
    key <= 5 &&
    words.length - key <= 3 &&
    words.slice(0, key).every((word) => WORD_BEFORE.test(word)) &&
    words.slice(key + 1).every((word) => WORD_AFTER.test(word)) &&
    !keyShapedName(name)
  );
}

/** `apiKeyEnv` may hold a pasted key, so this returns it whole only when it is
 *  plainly a name. */
export function shownKeyVariable(name: string): string {
  if (isPlainName(name)) return name;
  return name.length < 16 ? "name not shown" : `${name.slice(0, 4)}…`;
}

const COPY = {
  http: "Requests to this endpoint may travel over plain HTTP, which can expose prompts and the API key on the network.",
  remove:
    "Models on this provider stop being treated as System One models. With no model IDs listed, that is every model.",
  allModels:
    "Every model on this provider will be treated as a System One model.",
  keyShaped:
    "This looks like a key, not a variable name. The panel stores the name of an environment variable, never the key. The name will be shown in the menu and in `config print-effective` output.",
  shadows:
    "This is a built-in System One provider ID. Setting it here changes how that provider's models are routed.",
  activates:
    "This also makes the escalation reviewer usable again: it was being ignored because its model counted as a System One model.",
} as const;

function originOf(url: unknown): string | undefined {
  try {
    return typeof url === "string" ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
}

/** Sent to a different host than before: with no stored base URL the host
 *  config decides, so any set URL counts as a change. */
function movesTheKey(
  edit: ProviderEdit,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  if (edit.kind !== "set" || typeof after.apiKeyEnv !== "string") return false;
  return originOf(before.baseURL) !== originOf(after.baseURL);
}

const builtIn = (id: string): boolean =>
  Object.hasOwn(SYSTEM_ONE_PROVIDERS, id);

function setConfirmation(
  edit: Extract<ProviderEdit, { kind: "set" }>,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string | undefined {
  switch (edit.field) {
    case "allowInsecureHTTP":
      return before.allowInsecureHTTP === true ? undefined : COPY.http;
    case "apiKeyEnv":
      return keyShapedName(edit.value) && before.apiKeyEnv !== edit.value
        ? COPY.keyShaped
        : undefined;
    case "providerID":
      return builtIn(edit.value) && before.providerID !== edit.value
        ? COPY.shadows
        : undefined;
    case "baseURL":
      return movesTheKey(edit, before, after)
        ? `The API key named ${String(after.apiKeyEnv)} will be sent to ${originOf(after.baseURL) ?? "the new base URL"}.`
        : undefined;
    case "modelIDs":
      return undefined;
  }
}

function fieldConfirmation(
  edit: ProviderEdit,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string | undefined {
  if (edit.kind === "add")
    return builtIn(edit.providerID) ? COPY.shadows : undefined;
  if (edit.kind === "set") return setConfirmation(edit, before, after);
  const dropsModels = edit.kind === "unset" && edit.field === "modelIDs";
  return dropsModels && before.modelIDs !== undefined
    ? COPY.allModels
    : undefined;
}

/** What to ask before saving `edit`, worked out from the stored object as it
 *  is in the file (valid or not, so repairing an ignored provider asks too) and
 *  the object the edit produces. */
export function providerConfirmations(
  edit: ProviderEdit,
  stored: unknown,
  next: unknown,
  escalationReviewer: unknown,
): string[] {
  const before = isRecord(stored) ? stored : {};
  const after = isRecord(next) ? next : {};
  const asks: (string | undefined)[] = [];
  if (edit.kind === "remove") {
    asks.push(stored === undefined ? undefined : COPY.remove);
  } else {
    asks.push(fieldConfirmation(edit, before, after));
  }
  const wasUsable = isValidEscalationReviewer(
    escalationReviewer,
    resolveSystemOneProvider(stored),
  );
  const isUsable = isValidEscalationReviewer(
    escalationReviewer,
    resolveSystemOneProvider(next),
  );
  if (!wasUsable && isUsable) asks.push(COPY.activates);
  return asks.filter((ask): ask is string => ask !== undefined);
}
