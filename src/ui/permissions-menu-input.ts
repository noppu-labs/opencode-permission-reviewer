import type { KeySpec } from "../modules/config/models/panel-keys.ts";
import { valueProblem } from "../modules/config/services/panel-values.ts";
import type { MenuUi } from "./permissions-menu-rows.ts";
import { type RowSpec, valueText } from "./permissions-menu-sections.ts";

/** A plain decimal such as `0.85`; anything with a sign, exponent, separator
 *  or trailing text is not a number the menu accepts. */
export function parseNumberInput(text: string): number | undefined {
  const trimmed = text.trim();
  return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : undefined;
}

/** Digits only, for a whole number. */
export function parseIntegerInput(text: string): number | undefined {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : undefined;
}

function parsed(keySpec: KeySpec, text: string): string | number | undefined {
  if (keySpec.kind === "number") return parseNumberInput(text);
  if (keySpec.kind === "int") return parseIntegerInput(text);
  const trimmed = text.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Asks for a number or text. Undefined when dismissed, or when the input is
 *  not a value of that kind, in which case a toast says what is accepted. A
 *  value that parses but is out of bounds is left to the caller's validation,
 *  which gives the bounds. */
export async function promptValue(
  deps: MenuUi,
  spec: RowSpec,
  keySpec: KeySpec,
  stored: string | number | boolean | undefined,
): Promise<string | number | undefined> {
  const input = await deps.dialog.prompt({
    title: spec.label,
    ...(spec.hint === undefined ? {} : { description: spec.hint }),
    ...(stored === undefined ? {} : { value: valueText(stored) }),
  });
  if (input === undefined) return undefined;
  const value = parsed(keySpec, input);
  if (value === undefined) {
    deps.toast({
      variant: "warning",
      message:
        valueProblem(
          spec.key,
          keySpec,
          keySpec.kind === "text" ? "" : Number.NaN,
        ) ?? `${spec.label} was not understood`,
    });
  }
  return value;
}
