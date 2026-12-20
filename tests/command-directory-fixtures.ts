// Helpers shared by the working-directory tracker tests.

import { expect } from "bun:test";
import {
  type CommandDirectory,
  trackCommandDirectories,
} from "../src/modules/analysis/walk/command-directories.ts";
import { directorySegments } from "../src/modules/analysis/walk/command-segments.ts";

export const FUNCTION_OR_EVAL =
  "a function or eval may change the working directory";

export function dirs(command: string): CommandDirectory[] {
  return trackCommandDirectories(directorySegments(command), "/w");
}

/** The entry of the first segment whose words are exactly `words`. */
export function entryOf(
  command: string,
  words: string,
): CommandDirectory | undefined {
  const segments = directorySegments(command);
  const index = segments.findIndex(
    (segment) => segment.tokens.join(" ") === words,
  );
  expect(index).toBeGreaterThan(-1);
  return trackCommandDirectories(segments, "/w")[index];
}

/** The entry of the last segment whose words end with `rm foo`. */
export function rmFoo(command: string): CommandDirectory | undefined {
  const segments = directorySegments(command);
  const index = segments
    .map((segment) => segment.tokens.join(" ").endsWith("rm foo"))
    .lastIndexOf(true);
  expect(index).toBeGreaterThan(-1);
  return trackCommandDirectories(segments, "/w")[index];
}

/** Asserts the first segment ending in `rm foo` is never reported as certain. */
export function expectRmFooNotCertain(command: string): void {
  const segments = directorySegments(command);
  const index = segments.findIndex((segment) =>
    segment.tokens.join(" ").endsWith("rm foo"),
  );
  expect(index).toBeGreaterThan(-1);
  expect(trackCommandDirectories(segments, "/w")[index]?.kind).not.toBe(
    "certain",
  );
}

/** The kind and candidates of an entry, without the reason of an uncertain one. */
export function shape(entry: CommandDirectory | undefined): unknown {
  if (entry?.kind === "uncertain")
    return { kind: "uncertain", candidates: entry.candidates };
  if (entry?.kind === "unknown") return { kind: "unknown" };
  return entry;
}

export function certain(directory: string): CommandDirectory {
  return { kind: "certain", directory };
}

export function either(...candidates: string[]): unknown {
  return { kind: "uncertain", candidates };
}
