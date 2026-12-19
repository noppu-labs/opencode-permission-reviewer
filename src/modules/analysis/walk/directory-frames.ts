// The compound commands the working-directory tracker opens and closes: subshells, brace groups,
// `if`, loops and `case`. Each frame saves the list it interrupts and the state
// the shell returns to.

import type { AndOrList, Outcome } from "./directory-lists.ts";
import { unknownWhere, type Where } from "./directory-tracker.ts";

/** What a frame restores: the list it interrupts and, for a subshell, the state around it. */
interface Saved {
  readonly run: Where;
  readonly list: AndOrList;
  readonly poison: string | undefined;
  readonly visible: number;
}

interface FrameBase {
  readonly saved: Saved;
  /** Where the compound command starts. */
  readonly entry: Where;
  /** A subshell or a coprocess: nothing inside reaches the shell after it. */
  readonly subshell: boolean;
}

export interface ParenFrame extends FrameBase {
  readonly kind: "paren";
  /** Opened inside a command (`$(`, `<(`, `x=(`): what follows the `)` continues it. */
  readonly adjacent: boolean;
  /** The command it sits in has no command word yet (`X=$(…) cmd`). */
  readonly headPending: boolean;
}

export interface BraceFrame extends FrameBase {
  readonly kind: "brace";
}

export interface IfFrame extends FrameBase {
  readonly kind: "if";
  phase: "condition" | "branch";
  /** Where the last condition succeeded and failed. */
  condition: Outcome;
  /** Where each finished branch left the shell. */
  readonly ends: Where[];
  hasElse: boolean;
}

export interface LoopFrame extends FrameBase {
  readonly kind: "loop";
  readonly word: string;
  phase: "condition" | "body";
  /** The index of the first result inside the loop. */
  readonly mark: number;
}

export interface CaseFrame extends FrameBase {
  readonly kind: "case";
  readonly ends: Where[];
  patterns: number;
}

export type Frame = ParenFrame | BraceFrame | IfFrame | LoopFrame | CaseFrame;

/** A frame of each kind, with the fields every frame shares filled in. */
export type FrameFields<F extends Frame> = Omit<F, keyof FrameBase>;

/** Entries `from` up to `to` of the results, made unknown by a loop that moves the shell or
 *  poisons. */
export interface LoopRange {
  readonly from: number;
  readonly to: number;
  readonly reason: string;
}

/** Make the loop ranges unknown. Loops nest or are apart, so the outermost range that covers an
 *  entry gives its reason, and one pass over the entries does it. */
export function applyLoopRanges(
  results: Where[],
  ranges: readonly LoopRange[],
): void {
  const ordered = [...ranges].sort((a, b) => a.from - b.from || b.to - a.to);
  let end = 0;
  for (const range of ordered) {
    if (range.from < end) continue;
    const unknown = unknownWhere(range.reason);
    for (let index = range.from; index < range.to; index += 1)
      results[index] = unknown;
    end = range.to;
  }
}
