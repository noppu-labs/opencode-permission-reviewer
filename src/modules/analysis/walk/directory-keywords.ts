// The shell keywords of the working-directory walk: `if`/`then`/`elif`/`else`/`fi`, loops, `case`,
// brace groups, `!` and `coproc`, each opening or closing a frame; `function` is not modelled.

import type { HeaderWord } from "../shell/command-header.ts";
import { FrameStack } from "./directory-frame-stack.ts";
import type {
  BraceFrame,
  CaseFrame,
  IfFrame,
  LoopFrame,
} from "./directory-frames.ts";
import { same } from "./directory-lists.ts";
import { unknownWhere } from "./directory-tracker.ts";

const LOOP = "working directory changes inside a loop";

export class KeywordWalk extends FrameStack {
  protected headerWord(word: HeaderWord): void {
    switch (word.keyword) {
      case "if":
        this.open<IfFrame>(
          {
            kind: "if",
            phase: "condition",
            condition: same(this.run),
            ends: [],
            hasElse: false,
          },
          this.run,
        );
        return;
      case "then":
      case "elif":
      case "else":
        this.ifBranch(word.keyword);
        return;
      case "while":
      case "until":
        this.openLoop(word.keyword);
        return;
      case "do":
        this.loopBody();
        return;
      default:
        this.otherHeaderWord(word);
    }
  }

  private otherHeaderWord(word: HeaderWord): void {
    if (word.keyword === "{")
      this.open<BraceFrame>({ kind: "brace" }, this.run);
    else if (word.keyword === "}") {
      if (this.top("brace") !== undefined) this.close(this.endList());
    } else if (word.keyword === "!") this.negated = !this.negated;
    else if (word.keyword === "coproc") this.coproc = true;
    // A function definition is not modelled: its body runs wherever it is called.
    else if (word.keyword === "function") this.poisonNow();
  }

  private ifBranch(keyword: "then" | "elif" | "else"): void {
    const frame = this.top("if");
    if (frame === undefined) return;
    const end = this.endList();
    if (keyword === "then") {
      if (frame.phase !== "condition") this.mismatch = true;
      frame.condition = this.list.last ?? same(end);
      frame.phase = "branch";
      this.restart(frame.condition.succ);
      return;
    }
    if (frame.phase !== "branch") this.mismatch = true;
    frame.ends.push(end);
    if (keyword === "else") frame.hasElse = true;
    else frame.phase = "condition";
    this.restart(frame.condition.fail);
  }

  private openLoop(word: string): void {
    this.open<LoopFrame>(
      { kind: "loop", word, phase: "condition", mark: this.results.length },
      this.run,
    );
  }

  private loopBody(): void {
    const frame = this.top("loop");
    if (frame === undefined) return;
    if (frame.phase !== "condition") this.mismatch = true;
    const end = this.endList();
    const condition = this.list.last ?? same(end);
    frame.phase = "body";
    if (frame.word === "while") this.restart(condition.succ);
    else if (frame.word === "until") this.restart(condition.fail);
    else this.restart(end);
  }

  /** A closing or opening keyword in command position. Returns whether the word was one. */
  protected keywordWord(word: string | undefined): boolean {
    if (word === "fi") this.closeIf();
    else if (word === "done") this.closeLoop();
    else if (word === "esac") this.closeCase();
    else if (word === "for" || word === "select") this.openLoop(word);
    else if (word === "case")
      this.open<CaseFrame>({ kind: "case", ends: [], patterns: 0 }, this.run);
    else return false;
    return true;
  }

  private closeIf(): void {
    const frame = this.top("if");
    if (frame === undefined) return;
    if (frame.phase !== "branch") this.mismatch = true;
    const ends = [...frame.ends, this.endList()];
    if (!frame.hasElse) ends.push(frame.condition.fail);
    this.close(this.joinAll(ends));
  }

  private closeLoop(): void {
    const frame = this.top("loop");
    if (frame === undefined) return;
    if (frame.phase !== "body") this.mismatch = true;
    this.endList();
    // A loop that changes the directory runs each pass from wherever the last one ended; one
    // that poisons runs the passes after the first behind the poison.
    const reason =
      this.visible !== frame.saved.visible
        ? LOOP
        : this.poison !== frame.saved.poison
          ? this.poison
          : undefined;
    if (reason === undefined) {
      this.close(frame.entry);
      return;
    }
    this.loops.push({ from: frame.mark, to: this.results.length, reason });
    this.close(unknownWhere(reason));
  }

  private closeCase(): void {
    const frame = this.top("case");
    if (frame === undefined) return;
    this.close(this.joinAll([frame.entry, ...frame.ends, this.endList()]));
  }
}
