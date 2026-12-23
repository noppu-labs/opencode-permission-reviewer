// Parsed-command and capability-assessment types the bash analyzer produces.

import type { Provenanced } from "../../../../kernel/actor-context-types.ts";
import type { CapabilityActionClass } from "../../../../kernel/reviewer-config.ts";

// Capability facts are evidence for the reviewer prompt and inputs to the
// declarative policy routes, which decide only under
// `enforcementMode: "enforce"`; fields stay "unknown" when no detector
// covers them.

/** How completely the command could be statically analyzed. */
export type ParserCompleteness =
  /** Fully parsed: no variables, globs, substitutions, or heredoc bodies. */
  | "complete-for-supported-form"
  /** Some constructs could not be resolved (variables, partial heredoc). */
  | "partial"
  /** Heavy dynamic constructs (command substitution, eval, dynamic heredoc). */
  | "opaque";

/** A redirection extracted from a parsed command segment. */
export interface Redirection {
  /** `>` `>>` `<` `2>` `&>` etc. */
  operator: string;
  /** Target path (file descriptor targets normalized to a path when possible). */
  target: string;
  /** Whether the target was quoted in the source (affects literal-ness). */
  quoted: boolean;
}

/** A heredoc extracted before lexing so its body never reaches the lexer/brake. */
export interface HeredocRecord {
  /** The literal delimiter token as it appeared (`EOF`, `END`, …). */
  delimiter: string;
  /** `<<` (expansion on) or `<<-` (tabs stripped) — normalized form. */
  operator: string;
  /** Whether the delimiter was quoted, disabling expansion (`<<'EOF'`). */
  expansionDisabled: boolean;
  /** Bounded + redacted body (truncated to a safe length). */
  bodyBounded: string;
  /** SHA-256 of the full, unredacted body (stable identity without leaking it). */
  bodySha256: string;
  /** Whether the body was truncated for storage. */
  truncated: boolean;
  /** Output path associated with the heredoc when a `> path` precedes it. */
  outputTarget?: string;
  /** Whether the body is dynamically constructed (unresolvable expansion). */
  dynamic: boolean;
}

/** A command parsed into a reusable structure. Wraps the existing lexer output
 *  plus pre-extracted redirections and heredocs. */
export interface ParsedCommand {
  /** The command after heredoc bodies were replaced with placeholders. */
  sanitizedCommand: string;
  /** Lexed segments of the sanitized command. */
  segments: import("../../shell/shell-token.ts").ShellSegment[];
  /** Effective commands (wrappers peeled) per segment. */
  effective: import("../../shell/shell-token.ts").ShellToken[][];
  /** For each of `effective`, whether it may carry on a word after a
   *  substitution in the line or command string it came from. */
  tails: readonly boolean[];
  /** Redirections grouped by segment index. */
  redirections: Redirection[][];
  /** Heredocs extracted before lexing. */
  heredocs: HeredocRecord[];
  /** Whether the original command contained any dynamic constructs. */
  hasDynamicConstructs: boolean;
  /** True when the lexer's depth or expansion budget stopped command-string
   *  resolution early; `effective` is then a prefix of the real structure and
   *  deterministic facts do not cover the whole command. */
  analysisTruncated: boolean;
  /** The effective commands that run on the far side of an ssh with no
   *  remote command, from the script it reads. They are among `effective`
   *  too. */
  remoteCommands?: import("../../shell/shell-token.ts").ShellToken[][];
  /** Every command the walk resolves, wrappers among them, at every level:
   *  command strings, `env -S`, `watch` and ssh remote commands. */
  heads: readonly import("../../walk/walk-sink.ts").PeeledHead[];
  /** The redirections each walked segment and command string carries
   *  itself, whether or not it yields an effective command: the shell
   *  opens them before it runs anything (`>f ssh h`). */
  segmentRedirections: readonly (readonly Redirection[])[];
  /** An interpreter among the commands runs code from a heredoc or
   *  here-string. */
  stdinCode?: boolean;
  /** Where each command and redirection runs. Absent, every command runs
   *  from no segment of the line and none leaves its segment's directory. */
  directories?: CommandDirectoryMap;
  /** A word or heredoc delimiter, in the command, a command string or a
   *  substitution, has a `$'…'` escape whose value depends on the shell
   *  (`ansiCShellDependent`). */
  shellDependentQuoting: boolean;
}

/** Which segment of the command's line each command and redirection runs
 *  from, and which run away from it. The fields come together: one read
 *  without the others would narrow where a write may land. */
export interface CommandDirectoryMap {
  /** The segments of the command's own line, as the working-directory
   *  tracker reads them: the lexed segments without those a command
   *  substitution's body adds. */
  directorySegments: readonly import("../../walk/command-segments.ts").DirectorySegment[];
  /** For each of `effective`, the index in `directorySegments` of the
   *  segment it runs from, or -1 when it has none (a command a heredoc body
   *  or an ssh's script runs). */
  effectiveOwners: readonly number[];
  /** For each of `segmentRedirections`, the same index for the segment that
   *  carries it. */
  segmentOwners: readonly number[];
  /** For each of `effective`, the index in `segmentRedirections` of the
   *  walked segment it came from. */
  effectiveSegments: readonly number[];
  /** For each of `segmentRedirections`, why the commands its segment runs
   *  may run away from the segment's directory (a wrapper that moves them, a
   *  remote host, a command string that may change directory), or undefined
   *  when they run in it. */
  segmentDetached: readonly (string | undefined)[];
  /** For each of `segmentRedirections`, how many of its first entries the
   *  segment carries itself, outside its command strings: the segment's own
   *  shell opens those where the segment runs. */
  segmentOwnRedirections: readonly number[];
}

/** What the action can do, what it appears to do, and analysis confidence. */
export interface CapabilityAssessment {
  /** Best single-label summary of the dominant capability. */
  actionClass: Provenanced<CapabilityActionClass>;
  /** Human-readable summary of the detected surface. */
  summary: string;
  /** Executes an interpreter or runtime (sh, python, node, bun, …). */
  executesCode: Provenanced<boolean | "unknown">;
  /** Executes code that lives in the repository (scripts, test files). */
  executesRepositoryCode: Provenanced<boolean | "unknown">;
  /** Executes ad-hoc code generated by the agent (heredoc/inline). */
  createsAdHocCode: Provenanced<boolean | "unknown">;
  /** Invokes a known test runner (pytest, jest, bun test, …). */
  invokesExistingTestRunner: Provenanced<boolean | "unknown">;
  /** Runs a package manager that may execute lifecycle scripts. */
  invokesPackageLifecycleScripts: Provenanced<boolean | "unknown">;
  /** Reads literal credential material through a known file reader. */
  credentialRead: Provenanced<boolean | "unknown">;
  /** Detected file-write surface. */
  writeEffects: {
    temporaryWrite: Provenanced<boolean | "unknown">;
    workspaceWrite: Provenanced<boolean | "unknown">;
    externalWrite: Provenanced<boolean | "unknown">;
    deletion: Provenanced<boolean | "unknown">;
  };
  /** Detected network surface. */
  network: {
    observed: Provenanced<boolean | "unknown">;
    possible: Provenanced<boolean | "unknown">;
    /** Hosts/destinations observed literally in the command. */
    destinations: string[];
    observedAccess: Provenanced<boolean | "unknown">;
    possibleAccess: Provenanced<boolean | "unknown">;
  };
  /** Detected process side-effects. */
  process: {
    childProcesses: Provenanced<boolean | "unknown">;
    persistence: Provenanced<boolean | "unknown">;
    privilegeEscalation: Provenanced<boolean | "unknown">;
  };
  /** Detected remote-operation surface (ssh, etc.). */
  remote: {
    enabled: Provenanced<boolean | "unknown">;
    mutationHint: Provenanced<boolean | "unknown">;
  };
  /** Detected git mutation surface. */
  git: {
    observed: Provenanced<boolean | "unknown">;
    possible: Provenanced<boolean | "unknown">;
    observedAccess: Provenanced<boolean | "unknown">;
    possibleAccess: Provenanced<boolean | "unknown">;
  };
  /** How completely the command could be analyzed. */
  parserCompleteness: ParserCompleteness;
  /** Free-form warnings about analysis limitations. */
  analysisWarnings: string[];
}
