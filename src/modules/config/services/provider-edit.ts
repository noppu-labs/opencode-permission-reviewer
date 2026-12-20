import { isRecord } from "../../../utils/is-record.ts";
import {
  normalizeSystemOneBaseURL,
  resolveSystemOneProvider,
  systemOneProviderIssue,
} from "../models/system-one-provider-config.ts";
import { providerConfirmations } from "./provider-loosening.ts";
import { isValidEscalationReviewer } from "./reviewer-model.ts";

/** An edit to the `systemOneProvider` object. `apiKeyEnv` is a variable name,
 *  never a key. Turning plain HTTP off is an unset, since the loader keeps the
 *  flag only when it is true. */
export type ProviderEdit =
  | { kind: "add"; providerID: string; modelIDs?: string[] }
  | {
      kind: "set";
      field: "providerID" | "baseURL" | "apiKeyEnv";
      value: string;
    }
  | { kind: "set"; field: "modelIDs"; value: string[] }
  | { kind: "set"; field: "allowInsecureHTTP"; value: true }
  | {
      kind: "unset";
      field: "baseURL" | "apiKeyEnv" | "modelIDs" | "allowInsecureHTTP";
    }
  | { kind: "remove" };

/** One change to the file: `value` undefined removes the key. */
interface ProviderChange {
  readonly path: readonly string[];
  readonly value: unknown;
}

export type ProviderPlan =
  | {
      ok: true;
      changes: ProviderChange[];
      next: unknown;
      /** What to ask the user before saving. */
      confirmations: string[];
    }
  | { ok: false; message: string };

const ROOT = "systemOneProvider";

const KEY_VARIABLE =
  "apiKeyEnv expects an environment variable name such as OMNIROUTE_API_KEY, not a key";

function reworded(issue: string, edit: ProviderEdit): string {
  const touchesKey =
    (edit.kind === "set" || edit.kind === "unset") &&
    edit.field === "apiKeyEnv";
  if (touchesKey && issue.includes(".apiKeyEnv ")) return KEY_VARIABLE;
  if (
    edit.kind === "unset" &&
    edit.field === "allowInsecureHTTP" &&
    issue.includes(".baseURL ")
  ) {
    return "plain HTTP cannot be turned off while the base URL needs it; change the base URL first";
  }
  return issue;
}

export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The provider object after `edit`, or why it cannot be built. */
function build(
  current: unknown,
  edit: ProviderEdit,
): { next: Record<string, unknown> | undefined } | string {
  if (edit.kind === "remove") return { next: undefined };
  if (edit.kind === "add") {
    return current === undefined
      ? {
          next: {
            providerID: edit.providerID,
            ...(edit.modelIDs === undefined ? {} : { modelIDs: edit.modelIDs }),
          },
        }
      : "a System One provider is already set; edit it or remove it first";
  }
  if (current === undefined) return "add a provider ID first";
  if (!isRecord(current)) {
    return "systemOneProvider is not an object; remove it first";
  }
  const next = { ...current };
  if (edit.kind === "unset") delete next[edit.field];
  else next[edit.field] = edit.value;
  return { next };
}

/** The URL as the loader reads it: trailing slashes, a final `/v1` or
 *  `/v1/systemone` and the host spelling are normalized, repeatedly, so what is
 *  stored is what the loader would use. An unusable URL is left for the
 *  loader's rule to refuse. */
function withNormalizedURL(edit: ProviderEdit, current: unknown): ProviderEdit {
  if (edit.kind !== "set" || edit.field !== "baseURL") return edit;
  const insecure = isRecord(current) && current.allowInsecureHTTP === true;
  let clean = normalizeSystemOneBaseURL(edit.value, insecure);
  for (let pass = 0; pass < 8 && clean !== undefined; pass++) {
    const again = normalizeSystemOneBaseURL(clean, insecure);
    if (again === clean) break;
    clean = again;
  }
  return clean === undefined ? edit : { ...edit, value: clean };
}

function escalationConflict(
  reviewer: unknown,
  current: unknown,
  next: unknown,
): string | undefined {
  const before = isValidEscalationReviewer(
    reviewer,
    resolveSystemOneProvider(current),
  );
  const after = isValidEscalationReviewer(
    reviewer,
    resolveSystemOneProvider(next),
  );
  return before && !after
    ? "the escalation reviewer's model would become a System One model on this provider and be ignored; change or remove the escalation reviewer first"
    : undefined;
}

function changesFor(
  edit: ProviderEdit,
  current: unknown,
  next: Record<string, unknown> | undefined,
): ProviderChange[] {
  if (edit.kind === "remove") {
    return current === undefined ? [] : [{ path: [ROOT], value: undefined }];
  }
  if (edit.kind === "add") return [{ path: [ROOT], value: next }];
  const value = edit.kind === "unset" ? undefined : edit.value;
  const stored = isRecord(current) ? current[edit.field] : undefined;
  return sameValue(stored, value) ? [] : [{ path: [ROOT, edit.field], value }];
}

/** The refusal for a provider object the edit would produce, if any. */
function problemWith(
  raw: Record<string, unknown>,
  edit: ProviderEdit,
  next: Record<string, unknown>,
): string | undefined {
  const issue = systemOneProviderIssue(next);
  return issue === undefined
    ? escalationConflict(raw.escalationReviewer, raw[ROOT], next)
    : reworded(issue, edit);
}

/** The changes `edit` makes to the file's `raw` settings, or the reason it is
 *  refused. The result is checked with the loader's own provider rules. */
export function planProviderEdit(
  raw: Record<string, unknown>,
  requested: ProviderEdit,
): ProviderPlan {
  const current = raw[ROOT];
  const edit = withNormalizedURL(requested, current);
  const built = build(current, edit);
  if (typeof built === "string") return { ok: false, message: built };
  const problem =
    built.next === undefined
      ? undefined
      : problemWith(raw, requested, built.next);
  return problem === undefined
    ? {
        ok: true,
        changes: changesFor(edit, current, built.next),
        next: built.next,
        confirmations: providerConfirmations(
          requested,
          current,
          built.next,
          raw.escalationReviewer,
        ),
      }
    : { ok: false, message: problem };
}

/** Why a `systemOneProvider` stored in the file is not used, if it is not. */
export function storedProviderIssue(
  raw: Record<string, unknown>,
): string | undefined {
  return raw[ROOT] === undefined
    ? undefined
    : systemOneProviderIssue(raw[ROOT]);
}
