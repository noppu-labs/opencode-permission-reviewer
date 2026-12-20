import type { KeySpec } from "../models/panel-keys.ts";
import { isProviderModelId } from "./reviewer-model.ts";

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
  return spec.shape === "provider/model" && !isProviderModelId(value)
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
