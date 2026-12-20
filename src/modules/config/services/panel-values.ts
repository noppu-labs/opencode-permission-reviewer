import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";
import { expandHome } from "../../../utils/expand-home.ts";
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

/** Why `path` cannot be an audit file, checked where the writer will open it
 *  (`~/` expanded, dot-dot segments resolved). Only an absolute or `~/` path is
 *  taken: a relative one would resolve against whatever directory OpenCode runs
 *  in. A path that does not exist is fine; whether its directory exists is left
 *  to the audit writer. One that exists and is not a regular file (a device, a
 *  directory, a pipe, a link), or cannot be checked, is refused. */
export function filePathProblem(key: string, path: string): string | undefined {
  if (!(isAbsolute(path) || path.startsWith("~/"))) {
    return `${key} must be an absolute path or start with ~/, not ${path}`;
  }
  if (path.endsWith("/"))
    return `${key} ${path} ends with a slash; name a file`;
  const resolved = expandHome(path);
  try {
    return lstatSync(resolved).isFile()
      ? undefined
      : `${key} ${resolved} is a link or not a regular file`;
  } catch (error) {
    return hasErrorCode(error, "ENOENT")
      ? undefined
      : `${key} ${resolved} cannot be checked`;
  }
}
