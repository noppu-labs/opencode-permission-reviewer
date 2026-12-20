// The working-directory walk over one command's segments: each segment's operator, header
// keywords and command word move the set of directories the shell may be in. A form the walk
// does not model makes every later command unknown.

import { ASSIGNMENT } from "../shell/shell-wrapper-options.ts";
import {
  type SegmentHead,
  segmentHead,
  setsUnmodelledState,
} from "./command-heads.ts";
import {
  closesCompound,
  continuedHeadMoves,
  definesFunction,
  evaluates,
  UNMODELLED,
  unmodelledSegment,
} from "./directory-forms.ts";
import type { Segment, SegmentRun } from "./directory-frame-stack.ts";
import { applyLoopRanges, type Frame } from "./directory-frames.ts";
import { KeywordWalk } from "./directory-keywords.ts";
import {
  listOperator,
  type Outcome,
  same,
  sameWhere,
} from "./directory-lists.ts";
import { NOWHERE, type Where } from "./directory-tracker.ts";

/** The operators a line break may follow without ending the list. */
const CONTINUING: ReadonlySet<string> = new Set(["&&", "||", "|", "|&"]);

export class DirectoryWalk extends KeywordWalk {
  /** Whether the segment being read has a redirection, which can fail. */
  private redirected = false;
  /** Whether a line break the lexer read as `;` followed `&&`, `||` or `|`. */
  private continued = false;
  /** The `()` segment of a function header, which opens no subshell. */
  private marker = -1;

  visit(segments: ReadonlyArray<Segment>, index: number): void {
    const segment = segments[index];
    if (segment === undefined) return;
    this.negated = false;
    this.coproc = false;
    this.redirected = segment.redirected;
    this.continued =
      segment.preceding === ";" &&
      CONTINUING.has(segments[index - 1]?.endedBy ?? "");
    this.run = this.list.operator(
      this.space,
      listOperator(segment.preceding, segments[index - 1]?.endedBy),
      this.run,
    );
    const continuation =
      segment.preceding === ")" ? this.continuation : undefined;
    this.continuation = undefined;
    if (index === this.marker) {
      this.report();
      return;
    }
    const top = this.frames.at(-1);
    if (
      continuation === undefined &&
      top?.kind === "case" &&
      segment.endedBy === ")" &&
      segment.tokens[0] !== "case"
    ) {
      this.report();
      this.patternEnd(top, segment.preceding);
      return;
    }
    const run = this.segmentBody(segment, continuation, segments[index + 1]);
    // The lexer read a line break after `&&`, `||` or `|` as `;`: the list after it is not
    // the one the shell runs.
    if (this.continued) this.poisonNow(UNMODELLED);
    if (definesFunction(segment, segments[index + 1])) this.marker = index + 1;
    else this.grouping(segment, run);
  }

  finish(): void {
    if (this.frames.some((frame) => frame.kind !== "paren"))
      this.mismatch = true;
    applyLoopRanges(this.results, this.loops);
  }

  // Report and run what the segment holds.
  private segmentBody(
    segment: Segment,
    continuation: "args" | "head" | undefined,
    next: Segment | undefined,
  ): SegmentRun {
    if (continuation === "args") {
      this.report();
      return { runs: true, pending: false };
    }
    if (continuation === "head") {
      this.report();
      return this.continuedHead(segment.tokens);
    }
    const head = segmentHead(segment.tokens);
    const unmodelled = unmodelledSegment(segment, head, next);
    if (unmodelled !== undefined) this.poisonNow(unmodelled);
    // The redirection binds to the compound the last closing word ends.
    const closers = segment.redirected ? closesCompound(head) : 0;
    const closing = closers > 0 ? this.frames.at(-closers) : undefined;
    for (const word of head.header) this.headerWord(word);
    // After an assignment or a `command`/`builtin` prefix a reserved word is an ordinary command.
    const keyword = !head.prefixed && this.keywordWord(head.word);
    if (closing !== undefined) this.redirectedClose(closing);
    this.report();
    if (!keyword) this.command(head);
    if (setsUnmodelledState(head)) this.poisonNow(UNMODELLED);
    return { runs: head.runs, pending: head.runs && head.word === undefined };
  }

  // A redirection on the closing word can fail, and the compound then never runs: that is
  // harmless only when running it leaves the shell where it started. An unknown state already
  // covers the compound running or not.
  private redirectedClose(closing: Frame): void {
    if (this.run.list === undefined) return;
    if (
      this.visible !== closing.saved.visible ||
      !sameWhere(this.run, closing.entry)
    )
      this.poisonNow(UNMODELLED);
  }

  // The words after a `)` that closed a group inside a command whose command word has not
  // appeared yet (`X=$(…) cd /x`). The group may have glued a word's tail to the first word, so
  // the command word is one of the first two; a word that may move the shell there is not
  // modelled.
  private continuedHead(tokens: readonly string[]): SegmentRun {
    const words = tokens.filter((token) => !ASSIGNMENT.test(token));
    if (words.length === 0) return { runs: true, pending: true };
    if (
      words
        .slice(0, 2)
        .some((word, index) => continuedHeadMoves(word, words.slice(index + 1)))
    )
      this.poisonNow(UNMODELLED);
    else this.list.add(this.run, same(this.run));
    return { runs: true, pending: false };
  }

  private command(head: SegmentHead): void {
    if (!head.runs) return;
    const run = this.run;
    const word = head.word;
    if (word === undefined || this.coproc) {
      // An assignment, `command -v`, or a coprocess, which runs in a subshell.
      this.list.add(run, same(run));
      return;
    }
    if (run.list?.length === 0) {
      this.list.add(run, same(NOWHERE));
      return;
    }
    const outcome = this.outcome(word, head, run);
    this.list.add(
      run,
      this.negated ? { succ: outcome.fail, fail: outcome.succ } : outcome,
    );
  }

  private outcome(word: string, head: SegmentHead, run: Where): Outcome {
    if (word === "cd" || word === "pushd" || word === "popd") {
      this.changed();
      const target = this.space.target(word, head.args, run);
      // `time` may run as the external program (bash 3.2 does after `!`), and the cd then in a
      // child: keep both directories.
      if (head.timed) return same(this.space.join(run, target));
      return { succ: target, fail: run };
    }
    // `time` may run as the external program (bash 3.2 does after `!`), so `exit` may not exit.
    if (word === "exit")
      return !head.timed && this.exits(head.args) ? same(NOWHERE) : same(run);
    if (evaluates(word, head.args)) this.poisonNow();
    return same(run);
  }

  // `exit` ends the path only when nothing can make it fail or skip: no redirection, no
  // operator the lexer dropped before it, and no argument that can be more than one status.
  private exits(args: readonly string[]): boolean {
    if (this.redirected || this.continued) return false;
    return (
      args.length === 0 ||
      (args.length === 1 && /^(?:\d+|\$\?)$/.test(args[0] ?? ""))
    );
  }
}
