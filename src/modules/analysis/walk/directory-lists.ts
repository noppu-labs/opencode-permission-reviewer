// One `&&`/`||` list for the working-directory tracker: the states in which the last pipeline
// succeeded and failed, the pipeline in progress, and where the next element runs.

import type { DirectorySpace, Where } from "./directory-tracker.ts";

/** Where an element leaves the shell when it succeeds and when it fails. */
export interface Outcome {
  readonly succ: Where;
  readonly fail: Where;
}

/** The operator before a segment. A line break after `&` is lexed as `;`, and the `&` survives
 *  only as the previous segment's `endedBy`: the list before it still ran in the background. */
export function listOperator(
  preceding: string | undefined,
  previousEnd: string | undefined,
): string | undefined {
  return preceding === ";" && previousEnd === "&" ? "&" : preceding;
}

export function same(where: Where): Outcome {
  return { succ: where, fail: where };
}

export class AndOrList {
  /** Where the list started; a list run with `&` leaves the shell here, joined with where the
   *  list ended. */
  private entry: Where;
  private ok: Where | undefined;
  private bad: Where | undefined;
  private joinOp: string | undefined;
  /** Where the elements of the pipeline in progress start, widened by what earlier ones did. */
  private pipeState: Where | undefined;
  /** The last element, not yet combined into the list. */
  element: Outcome | undefined;
  elementRun: Where | undefined;
  /** The success and failure states of the last list that ended. */
  last: Outcome | undefined;

  constructor(entry: Where) {
    this.entry = entry;
  }

  /** Record an element that ran in `run`. */
  add(run: Where, outcome: Outcome): void {
    this.element = outcome;
    this.elementRun = run;
  }

  /** Apply the operator before the next element and return where that element runs. `(` and
   *  `)` are groupings, handled by the caller. */
  operator(space: DirectorySpace, op: string | undefined, run: Where): Where {
    if (op === undefined || op === "(" || op === ")") return run;
    const element = this.element;
    if (element === undefined) return run;
    this.element = undefined;
    if (op === "|" || op === "|&") {
      // Each element runs in a subshell, so a cd in one moves no other. The next element still
      // starts from the union of the start and what earlier elements did, which covers the last
      // element running in the current shell under lastpipe.
      const start = this.pipeState ?? this.elementRun ?? run;
      this.pipeState = space.join(
        space.join(start, element.succ),
        element.fail,
      );
      return this.pipeState;
    }
    const pipeline = this.endPipeline(space, element);
    this.combine(space, pipeline);
    if (op === "&&") return this.continueWith(op, this.ok);
    if (op === "||") return this.continueWith(op, this.bad);
    return this.end(space, op === "&");
  }

  /** End the list at a keyword that closes the construct holding it, and return where the
   *  shell is. */
  close(space: DirectorySpace, run: Where): Where {
    return this.element === undefined ? run : this.operator(space, ";", run);
  }

  private endPipeline(space: DirectorySpace, element: Outcome): Outcome {
    const start = this.pipeState;
    this.pipeState = undefined;
    if (start === undefined) return element;
    return same(space.join(space.join(start, element.succ), element.fail));
  }

  private combine(space: DirectorySpace, pipeline: Outcome): void {
    if (this.ok === undefined || this.bad === undefined) {
      this.ok = pipeline.succ;
      this.bad = pipeline.fail;
    } else if (this.joinOp === "&&") {
      this.ok = pipeline.succ;
      this.bad = space.join(this.bad, pipeline.fail);
    } else {
      this.ok = space.join(this.ok, pipeline.succ);
      this.bad = pipeline.fail;
    }
  }

  private continueWith(op: string, where: Where | undefined): Where {
    this.joinOp = op;
    return where ?? this.entry;
  }

  // The list ended: the shell is wherever it succeeded or failed. A list run with `&` ran in a
  // subshell; joining its states with the entry keeps every state it could leave.
  private end(space: DirectorySpace, background: boolean): Where {
    const ok = this.ok ?? this.entry;
    const bad = this.bad ?? this.entry;
    let after = space.join(bad, ok);
    if (background) after = space.join(this.entry, after);
    this.last = background ? same(after) : { succ: ok, fail: bad };
    this.entry = after;
    this.ok = undefined;
    this.bad = undefined;
    this.joinOp = undefined;
    return after;
  }
}

/** Whether two known states hold the same directories. */
export function sameWhere(a: Where, b: Where): boolean {
  if (a.list === undefined || b.list === undefined) return false;
  const other = b.list;
  return (
    a.list.length === other.length &&
    a.list.every((directory) => other.includes(directory))
  );
}
