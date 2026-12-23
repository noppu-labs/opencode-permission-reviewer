// The scripts each effective command runs, from the heredoc or here-string its stdin reads: the shells, and an ssh that has no remote command.

import { catPassesStdin, shellReadsStdin } from "./shell-script-readers.ts";
import {
  type ScriptRedirection,
  type SeenRedirections,
  type StdinSource,
  stdinSources,
} from "./shell-stdin-source.ts";
import type { ShellToken } from "./shell-token.ts";

/** One script a command runs. `remote` marks the login shell on the far side
 *  of an ssh that has no remote command. */
export interface ScriptFeed {
  script: string;
  remote: boolean;
}

/** A command that reads stdin but is not an effective command of its own: an
 *  ssh with no remote command, or a shell run with `-c` and `-s`. */
export interface StdinReader {
  redirections: readonly ScriptRedirection[];
  pipedFrom: number | undefined;
  /** The placeholder of each of its first redirections that is a heredoc. */
  placeholders?: readonly (string | undefined)[];
}

export interface ScriptFeedInput {
  effective: readonly (readonly ShellToken[])[];
  /** Per effective command, inherited ones first. */
  redirections: readonly (readonly ScriptRedirection[])[];
  /** Per effective command, the index of the one whose stdout feeds it. */
  pipedFrom: readonly (number | undefined)[];
  /** Per effective command, the placeholder of each of its first
   *  redirections that is a heredoc and carries none of its own. */
  placeholders?: readonly (readonly (string | undefined)[])[];
  /** The readings of each heredoc body, by placeholder. */
  scripts: ReadonlyMap<string, readonly string[]>;
  /** The ssh commands with no remote command. */
  remote?: readonly StdinReader[];
  /** The shells run with `-c` and `-s`. */
  shells?: readonly StdinReader[];
  /** A word of the command holds a placeholder together with other text, so
   *  the command was not read the way it was written. */
  glued?: boolean;
}

export interface ScriptFeedResult {
  feeds: ScriptFeed[];
  /** A heredoc that feeds a command has no recorded body. */
  unresolved: boolean;
}

/** The script readings a command's stdin carries. */
export interface StdinScripts {
  scripts: string[];
  unresolved: boolean;
  /** A heredoc or here-string is among the inputs, whatever its text. */
  fed: boolean;
}

/** The scripts that run, one feed per distinct reading. */
export function scriptFeeds(input: ScriptFeedInput): ScriptFeedResult {
  const feeds: ScriptFeed[] = [];
  const known = { local: new Set<string>(), remote: new Set<string>() };
  const seen = { local: newSeenInputs(), remote: newSeenInputs() };
  let unresolved = false;
  const take = (found: StdinScripts, remote: boolean): void => {
    unresolved = unresolved || found.unresolved;
    const taken = remote ? known.remote : known.local;
    for (const script of found.scripts) {
      if (taken.has(script)) continue;
      taken.add(script);
      feeds.push({ script, remote });
    }
  };
  input.effective.forEach((words, index) => {
    if (shellReadsStdin(words))
      take(stdinScripts(input, index, seen.local), false);
  });
  for (const reader of input.shells ?? [])
    take(scriptsOf(input, reader, seen.local), false);
  for (const reader of input.remote ?? [])
    take(scriptsOf(input, reader, seen.remote), true);
  return { feeds, unresolved: unresolved || input.glued === true };
}

/** The inputs that a group of readers was given so far. Readers can share a
 *  redirection or a pipe, and each input is read once for the group. */
export interface SeenInputs {
  redirections: SeenRedirections;
  producers: Set<number>;
}

export function newSeenInputs(): SeenInputs {
  return { redirections: new Map(), producers: new Set() };
}

/** The script readings the stdin of effective command `index` may carry, the
 *  head not considered: those of its own inputs, and those of a plain `cat`
 *  before it in the pipeline. Inputs already in `seen` are left out. */
export function stdinScripts(
  input: ScriptFeedInput,
  index: number,
  seen = newSeenInputs(),
): StdinScripts {
  const reader: StdinReader = {
    redirections: input.redirections[index] ?? [],
    pipedFrom: input.pipedFrom[index],
    placeholders: input.placeholders?.[index] ?? [],
  };
  return scriptsOf(input, reader, seen);
}

function scriptsOf(
  input: ScriptFeedInput,
  reader: StdinReader,
  seen: SeenInputs,
): StdinScripts {
  const { redirections, placeholders, pipedFrom } = reader;
  const found: StdinScripts = { scripts: [], unresolved: false, fed: false };
  const add = (sources: readonly StdinSource[]): void => {
    for (const source of sources) addReadings(source, input.scripts, found);
  };
  const own = stdinSources(redirections, placeholders, seen.redirections);
  add(own);
  if (pipedFrom === undefined || seen.producers.has(pipedFrom)) return found;
  if (!own.some(({ kind }) => kind === "pipe")) return found;
  seen.producers.add(pipedFrom);
  add(pipedSources(input, pipedFrom));
  return found;
}

/** What a pipe from effective command `producer` may carry, when that is a
 *  plain `cat`: what its own stdin reads. */
function pipedSources(
  input: ScriptFeedInput,
  producer: number,
): readonly StdinSource[] {
  const words = input.effective[producer];
  if (words === undefined) return [];
  if (!catPassesStdin(words)) return [];
  return stdinSources(
    input.redirections[producer] ?? [],
    input.placeholders?.[producer],
  );
}

/** Adds the readings of `source` to `found`. A pipe adds none: only the
 *  command right before a reader is looked at. */
function addReadings(
  source: StdinSource,
  scripts: ReadonlyMap<string, readonly string[]>,
  found: StdinScripts,
): void {
  if (source.kind === "pipe") return;
  found.fed = true;
  if (source.kind === "text") found.scripts.push(source.text);
  if (source.kind !== "script") return;
  const held = scripts.get(source.placeholder);
  if (held === undefined) found.unresolved = true;
  else for (const script of held) found.scripts.push(script);
}
