import { resolve } from "node:path";
import { parseCliArgs } from "./lib/args-parse.ts";
import { messageOf, Report } from "./lib/report.ts";
import { runCheck } from "./lib/run-check.ts";
import { runCompare } from "./lib/run-compare.ts";

const USAGE = `Usage:
  bun run fixed-checks check --list <file> [--list <file>...] [--version <ref>] [--settings defaults|brake-asks|both] [--show] [--summary <file>]
  bun run fixed-checks compare --from <ref> --to <ref> --list <file> [--list <file>...] [--settings defaults|brake-asks|both] [--show] [--summary <file>]`;

const REPO_ROOT = resolve(import.meta.dir, "../..");

export interface RunOptions {
  repoDir?: string;
  print?: (text: string) => void;
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}

function failOptions(
  message: string,
  print: ((text: string) => void) | undefined,
): number {
  const emit = (text: string): void => {
    if (print === undefined) console.error(text);
    else print(text);
  };
  emit(message);
  emit(USAGE);
  return 2;
}

export async function runCli(
  argv: string[],
  options: RunOptions = {},
): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) return failOptions(parsed.message, options.print);
  const repoDir = options.repoDir ?? REPO_ROOT;
  const report = new Report(parsed.options.summary, options.print);
  let code: number;
  try {
    code =
      parsed.options.command === "check"
        ? await runCheck(parsed.options, repoDir, report)
        : await runCompare(parsed.options, repoDir, report);
  } catch (error) {
    report.error(messageOf(error));
    code = 2;
  }
  try {
    await report.flush();
  } catch (error) {
    report.error(messageOf(error));
    return 2;
  }
  return code;
}
