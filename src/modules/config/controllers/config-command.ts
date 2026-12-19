// The `config print-effective` subcommand: the resolved config, its sources and the effective policy hash.
import { parseArgs } from "node:util";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import {
  filterProjectAllowRules,
  hashEffectivePolicy,
} from "../../policy/policy-engine.ts";
import { loadResolvedConfig } from "../services/loader.ts";
import { inspectConfigSources } from "./config-sources.ts";

export async function runConfig(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      project: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: true,
  });
  if (values.help || positionals[0] !== "print-effective") {
    console.error("Usage: config print-effective [--project <dir>]");
    return 2;
  }
  const directory = values.project ?? process.cwd();
  const config = loadResolvedConfig(undefined, directory);
  const sources = inspectConfigSources(directory);
  const report = {
    command: "print-effective",
    directory,
    sources,
    config: redactConfig(config),
    policy: {
      ruleCount: config.policyRules.length,
      effectivePolicyHash: hashEffectivePolicy(
        filterProjectAllowRules(config.policyRules),
        config,
      ),
    },
  };
  console.log(JSON.stringify(report, null, 2));
  return 0;
}

/** A provider base URL may carry a token in its path, so only its origin is
 *  printed, as `doctor` does. Every other field is printed as resolved. */
function redactConfig(config: ReviewerConfig): ReviewerConfig {
  const provider = config.systemOneProvider;
  if (provider?.baseURL === undefined) return config;
  return {
    ...config,
    systemOneProvider: {
      ...provider,
      baseURL: new URL(provider.baseURL).origin,
    },
  };
}
