// The state of the working-directory walk and the frames that save and restore it around
// compound commands: opening and closing a frame, subshell parentheses, and case patterns.

import type { DirectorySegment } from "./command-segments.ts";
import { FUNCTION_OR_EVAL } from "./directory-forms.ts";
import type {
  CaseFrame,
  Frame,
  FrameFields,
  LoopRange,
  ParenFrame,
} from "./directory-frames.ts";
import { AndOrList, same } from "./directory-lists.ts";
import {
  AMBIGUOUS_SUBSHELL,
  type DirectorySpace,
  NOWHERE,
  unknownWhere,
  type Where,
} from "./directory-tracker.ts";

const UNREACHABLE = "command is not reached on any tracked path";

/** A segment as `directorySegment` gives it. */
export type Segment = DirectorySegment;

/** Whether the command a segment holds runs, and whether it still lacks its command word
 *  (`X=$(…) cmd`): a `(` right after it opens a group inside that command. */
export interface SegmentRun {
  readonly runs: boolean;
  readonly pending: boolean;
}

export class FrameStack {
  readonly results: Where[] = [];
  /** Ranges of `results` that a loop makes unknown, applied once the walk ends. */
  protected readonly loops: LoopRange[] = [];
  /** Keywords that did not match the constructs open around them. */
  mismatch = false;
  protected run: Where;
  protected list: AndOrList;
  protected readonly frames: Frame[] = [];
  protected poison: string | undefined;
  /** cd, pushd and popd the enclosing shell can see: a subshell restores the count. */
  protected visible = 0;
  /** The segment just read started a coprocess. */
  protected coproc = false;
  /** Whether a `!` negates the command of the segment being read. */
  protected negated = false;
  /** Set when a `)` closed a group inside a command: what the words after it are. */
  protected continuation: "args" | "head" | undefined;

  protected readonly space: DirectorySpace;

  constructor(space: DirectorySpace, start: Where) {
    this.space = space;
    this.run = start;
    this.list = new AndOrList(start);
  }

  protected report(): void {
    if (this.poison !== undefined) this.results.push(unknownWhere(this.poison));
    else if (this.run.list?.length === 0)
      this.results.push(unknownWhere(UNREACHABLE));
    else this.results.push(this.run);
  }

  protected changed(): void {
    this.visible += 1;
  }

  /** From here on nothing is known, for `reason` (by default, a function or eval that may have
   *  redefined any command). */
  protected poisonNow(reason = FUNCTION_OR_EVAL): void {
    this.poison ??= reason;
  }

  protected open<F extends Frame>(fields: FrameFields<F>, entry: Where): void {
    const frame = {
      ...fields,
      saved: {
        run: this.run,
        list: this.list,
        poison: this.poison,
        visible: this.visible,
      },
      entry,
      subshell: this.coproc || fields.kind === "paren",
    } as F;
    this.coproc = false;
    // A `!` before a compound command negates the compound, whose outcome is symmetric anyway.
    this.negated = false;
    this.frames.push(frame);
    this.run = entry;
    this.list = new AndOrList(entry);
  }

  /** Close the innermost frame with the shell in `after`; the compound becomes one element of
   *  the list it interrupted. A subshell leaves the shell where it started. */
  protected close(after: Where): void {
    const frame = this.frames.pop();
    if (frame === undefined) return;
    const { saved } = frame;
    this.list = saved.list;
    let leaves = after;
    if (frame.subshell) {
      leaves = frame.entry;
      this.poison = saved.poison;
      this.visible = saved.visible;
    }
    this.run = leaves;
    this.list.add(frame.entry, same(leaves));
  }

  /** The innermost frame when it is of `kind`; otherwise the keywords do not match. */
  protected top<K extends Frame["kind"]>(
    kind: K,
  ): Extract<Frame, { kind: K }> | undefined {
    const top = this.frames.at(-1);
    if (top?.kind === kind) return top as Extract<Frame, { kind: K }>;
    this.mismatch = true;
    return undefined;
  }

  // End the list inside the innermost frame and return where the shell is.
  protected endList(): Where {
    this.run = this.list.close(this.space, this.run);
    return this.run;
  }

  protected restart(where: Where): void {
    this.run = where;
    this.list = new AndOrList(where);
  }

  protected joinAll(states: readonly Where[]): Where {
    return states.reduce<Where>(
      (union, state) => this.space.join(union, state),
      NOWHERE,
    );
  }

  // A `)` ending a case pattern: the next branch starts where the case did, or also where the
  // last branch ended when it falls through (`;&`, `;;&`).
  protected patternEnd(frame: CaseFrame, preceding: string | undefined): void {
    const end = this.endList();
    frame.ends.push(end);
    frame.patterns += 1;
    this.restart(
      preceding === ";&" ? this.space.join(frame.entry, end) : frame.entry,
    );
  }

  protected grouping(segment: Segment, head: SegmentRun): void {
    if (segment.endedBy === "(") this.openGroup(segment, head);
    else if (segment.endedBy === ")") this.closeGroup();
  }

  private openGroup(segment: Segment, head: SegmentRun): void {
    const top = this.frames.at(-1);
    // `case WORD in (PATTERN)`: the parenthesis of the first pattern.
    if (
      top?.kind === "case" &&
      top.patterns === 0 &&
      segment.tokens.at(-1) === "in"
    )
      return;
    let entry = this.run;
    const element = this.list.element;
    if (head.runs && element !== undefined && element.succ !== element.fail) {
      // A cd right before the `(`: the group may start in either directory.
      entry = this.space.either(element.fail, element.succ, AMBIGUOUS_SUBSHELL);
      this.list.add(this.run, same(entry));
    }
    this.open<ParenFrame>(
      { kind: "paren", adjacent: head.runs, headPending: head.pending },
      entry,
    );
  }

  private closeGroup(): void {
    const top = this.frames.at(-1);
    if (top === undefined) return;
    if (top.kind === "case") {
      this.patternEnd(top, undefined);
      return;
    }
    if (top.kind !== "paren") {
      this.mismatch = true;
      return;
    }
    const { saved } = top;
    this.frames.pop();
    this.list = saved.list;
    this.poison = saved.poison;
    this.visible = saved.visible;
    let leaves = top.entry;
    const parent = this.frames.at(-1);
    // A pattern parenthesis read as a subshell: the branch after it may start where the case did.
    if (parent?.kind === "case") leaves = this.space.join(leaves, parent.entry);
    this.run = leaves;
    if (!top.adjacent) this.list.add(leaves, same(leaves));
    else {
      if (parent?.kind === "case" && this.list.element !== undefined)
        this.list.add(leaves, same(leaves));
      this.continuation = top.headPending ? "head" : "args";
    }
  }
}
