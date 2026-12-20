import { lstatSync } from "node:fs";
import type { KeySpec } from "../models/panel-keys.ts";

function describeBounds(spec: KeySpec & { kind: "int" | "number" }): string {
  const noun = spec.kind === "int" ? "an integer" : "a number";
  return `${noun} from ${spec.min} to ${spec.max}`;
}

/** A provider, a slash, then a model that does not itself start with one:
 *  what the reviewer can split into a provider and a model at run time. */
function hasProviderAndModel(value: string): boolean {
  const slash = value.indexOf("/");
  return slash > 0 && slash < value.length - 1 && value[slash + 1] !== "/";
}

function textProblem(
  key: string,
  spec: KeySpec & { kind: "text" },
  value: unknown,
): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return `${key} must be non-empty text`;
  }
  return spec.shape === "provider/model" && !hasProviderAndModel(value)
    ? `${key} must look like provider/model`
    : undefined;
}

function numberProblem(
  key: string,
  spec: KeySpec & { kind: "int" | "number" },
  value: unknown,
): string | undefined {
  const typed =
    typeof value === "number" &&
    (spec.kind === "int" ? Number.isInteger(value) : Number.isFinite(value));
  return typed && value >= spec.min && value <= spec.max
    ? undefined
    : `${key} must be ${describeBounds(spec)}`;
}

export function valueProblem(
  key: string,
  spec: KeySpec,
  value: unknown,
): string | undefined {
  switch (spec.kind) {
    case "enum":
      return typeof value === "string" && spec.options.includes(value)
        ? undefined
        : `${key} must be one of ${spec.options.join(", ")}`;
    case "bool":
      return typeof value === "boolean"
        ? undefined
        : `${key} must be on or off`;
    case "int":
    case "number":
      return numberProblem(key, spec, value);
    case "text":
      return textProblem(key, spec, value);
  }
}

/** Why `path` cannot be an audit file: it already exists and is not a regular
 *  file (a device, a directory, a pipe, a link). A path that does not exist is
 *  fine; whether its directory exists is left to the audit writer. */
export function filePathProblem(key: string, path: string): string | undefined {
  try {
    return lstatSync(path).isFile()
      ? undefined
      : `${key} ${path} exists and is not a regular file`;
  } catch {
    return undefined;
  }
}
