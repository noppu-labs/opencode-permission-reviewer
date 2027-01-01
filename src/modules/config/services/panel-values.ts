import { lstatSync } from "node:fs";
import { hasErrorCode } from "../../../utils/errno.ts";
import { expandHome, isAbsoluteOrHome } from "../../../utils/expand-home.ts";
import type { KeySpec } from "../models/panel-keys.ts";
import { isProviderModelId, isReviewerModel } from "./reviewer-model.ts";

function describeBounds(spec: KeySpec & { kind: "int" | "number" }): string {
  const noun = spec.kind === "int" ? "an integer" : "a number";
  return `${noun} from ${spec.min} to ${spec.max}`;
}

function textProblem(
  key: string,
  spec: KeySpec & { kind: "text" },
  value: unknown,
): string | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return `${key} must be non-empty text`;
  }
  if (spec.shape === "provider/model" && !isProviderModelId(value))
    return `${key} must look like provider/model`;
  if (spec.shape === "reviewer-model" && !isReviewerModel(value))
    return `${key} must be session or look like provider/model`;
  return undefined;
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

/** Whether `path` names one file whatever the working directory is: the root and
 *  the home directory, with or without slashes after them, are not files. A slash
 *  after a file name is dropped when the path is expanded. */
export function namesFixedFile(path: string): boolean {
  return isAbsoluteOrHome(path) && !/^~?\/*$/.test(path);
}

/** Why `path` cannot be an audit file, checked where the writer will open it
 *  (`~/` expanded, dot-dot segments resolved). Only an absolute or `~/` path is
 *  taken: a relative one would resolve against whatever directory OpenCode runs
 *  in. A path that does not exist is fine; whether its directory exists is left
 *  to the audit writer. One that exists and is not a regular file (a device, a
 *  directory, a pipe, a link), or cannot be checked, is refused. */
export function filePathProblem(key: string, path: string): string | undefined {
  if (path.endsWith("/"))
    return `${key} ${path} ends with a slash; name a file`;
  if (!namesFixedFile(path)) {
    return `${key} must be an absolute path or start with ~/, not ${path}`;
  }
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
