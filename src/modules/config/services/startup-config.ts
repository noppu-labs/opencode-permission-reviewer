import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { loadResolvedConfig } from "./loader.ts";
import { settingWarnings } from "./setting-warnings.ts";
import type { InlineOptionsTrust } from "./sources.ts";

/** `loadResolvedConfig` with warnings about unknown and mistyped settings, for
 *  a server start and the commands that report on the config. */
export function loadStartupConfig(
  inlineOptions: Record<string, unknown> | undefined,
  directory?: string,
  inlineTrust: InlineOptionsTrust = "trusted",
): ReviewerConfig {
  return loadResolvedConfig(inlineOptions, directory, inlineTrust, {
    checkSettings: settingWarnings,
  });
}
