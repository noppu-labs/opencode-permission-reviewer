import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CONFIG_SCHEMA } from "../src/modules/config/models/config-schema.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";

/** The JSON Schema that `$schema` in a config file points an editor at. */
export function configJsonSchema(): Record<string, unknown> {
  const { properties, ...schema } = z.toJSONSchema(CONFIG_SCHEMA, {
    io: "input",
    target: "draft-07",
  });
  const defaults: Partial<Record<string, unknown>> = { ...DEFAULT_CONFIG };
  // `variant` has no default of its own: `medium` goes with a fixed model and
  // none is sent when the reviewer follows the session.
  delete defaults.variant;
  return {
    ...schema,
    title: "OpenCode permission reviewer configuration",
    // Read by VS Code; the config file is JSONC.
    allowTrailingCommas: true,
    properties: Object.fromEntries(
      Object.entries(properties ?? {}).map(([key, property]) => [
        key,
        typeof property === "boolean" || defaults[key] === undefined
          ? property
          : { ...property, default: defaults[key] },
      ]),
    ),
  };
}

if (import.meta.main)
  writeFileSync(
    join(import.meta.dir, "..", "dist", "config.schema.json"),
    `${JSON.stringify(configJsonSchema(), null, 2)}\n`,
  );
