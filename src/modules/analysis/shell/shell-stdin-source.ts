// What a command's stdin may carry after its redirections: every input on descriptor 0, and a duplicate takes what its descriptor holds.

import { elementAt } from "../../../utils/element-at.ts";
import type { ShellRedirection } from "./shell-redirections.ts";

/** A redirection with the placeholder of the heredoc body it reads, when it
 *  is a heredoc whose body was recorded. */
export interface ScriptRedirection extends ShellRedirection {
  placeholder?: string;
}

export type StdinSource =
  /** A heredoc body, recorded under its placeholder. */
  | { kind: "script"; placeholder: string }
  /** A here-string's word. */
  | { kind: "text"; text: string }
  /** What the command inherits, a pipe when one feeds it. */
  | { kind: "pipe" }
  /** A heredoc that has no placeholder: one in text that was lexed as written. */
  | { kind: "unrecorded" };

/** Where earlier walks followed each descriptor: the redirections they came
 *  to with it. What it carries from there on is read already. A descriptor
 *  whose inherited input was replaced is kept apart, under `~descriptor`. */
export type SeenRedirections = Map<number, Set<ShellRedirection>>;

/** A file that stands for a descriptor. */
const STDIN_DEVICE = /^\/dev\/(?:stdin|fd\/(\d+))$/;
const PIPE: StdinSource = { kind: "pipe" };
const UNRECORDED: StdinSource = { kind: "unrecorded" };

/** The descriptors a walk still follows, each with whether an input that the
 *  same command writes after this point replaces the inherited one. */
type Followed = Map<number, boolean>;

/** What the command's stdin may carry, files left out. zsh gives a command all
 *  the inputs written on it one after another, a pipe included (MULTIOS, on by
 *  default); bash and dash give it only the last one, which is the first in
 *  the list. In every shell they replace what a command string hands down.
 *  `<&N` adds what descriptor N holds at that point, and `<&-` takes away what
 *  came before it. `placeholders[k]` is the placeholder of redirection `k`
 *  when that one does not carry its own. The list is read from its end. What
 *  an earlier call with the same `seen` read is left out: the lists of the
 *  commands in a command string share their start. */
export function stdinSources(
  redirections: readonly ScriptRedirection[],
  placeholders: readonly (string | undefined)[] = [],
  seen: SeenRedirections = new Map(),
): StdinSource[] {
  const followed: Followed = new Map([[0, false]]);
  const sources: StdinSource[] = [];
  let depth: number | undefined = -1;
  for (let index = redirections.length - 1; index >= 0; index -= 1) {
    const redirection = elementAt(redirections, index, "redirections");
    const descriptor = descriptorOf(redirection.operator);
    if (redirection.depth !== depth) dropInherited(followed, redirection, seen);
    else if (!followed.has(descriptor)) continue;
    else dropRead(followed, descriptor, redirection, seen);
    if (followed.size === 0) return sources;
    depth = redirection.depth;
    if (followed.has(descriptor))
      sources.push(
        ...follow(followed, descriptor, redirection, placeholders[index]),
      );
  }
  if (readsPipe(followed, depth)) sources.push(PIPE);
  return sources;
}

/** Whether the command reads the stdin it was started with and no pipe feeds
 *  it: the last redirection on descriptor 0 decides, as in bash and dash. zsh
 *  reads the inherited stdin as well in `3<&0 <&3 <file`. `<&N` reads what
 *  descriptor N holds at that point. */
export function keepsInheritedStdin(
  redirections: readonly ShellRedirection[],
): boolean {
  let wanted = 0;
  for (const { operator, target } of [...redirections].reverse()) {
    if (descriptorOf(operator) !== wanted) continue;
    const copied = operator.endsWith("&")
      ? copiedDescriptor(target)
      : undefined;
    if (copied === undefined) return false;
    wanted = copied;
  }
  return wanted === 0;
}

/** Whether stdin is still what the command was started with, once the walk is
 *  past redirections of `depth`. A pipe joins the inputs of a command, but not
 *  those of one in its command string. */
function readsPipe(followed: Followed, depth: number | undefined): boolean {
  const replaced = followed.get(0);
  return replaced === false || (replaced === true && depth === undefined);
}

/** Goes on to the redirections of the command around, which end at `last`: a
 *  descriptor is dropped when its inherited input was replaced or read. */
function dropInherited(
  followed: Followed,
  last: ShellRedirection,
  seen: SeenRedirections,
): void {
  for (const [descriptor, replaced] of followed)
    if (replaced) followed.delete(descriptor);
    else dropRead(followed, descriptor, last, seen);
}

/** Drops `descriptor` when an earlier walk followed it on from `redirection`,
 *  and notes that this one does when not. */
function dropRead(
  followed: Followed,
  descriptor: number,
  redirection: ShellRedirection,
  seen: SeenRedirections,
): void {
  const key = followed.get(descriptor) ? ~descriptor : descriptor;
  const given = seen.get(key) ?? new Set();
  if (given.has(redirection) || seen.get(descriptor)?.has(redirection))
    followed.delete(descriptor);
  else seen.set(key, given.add(redirection));
}

/** The inputs that `redirection` gives the followed `descriptor`. */
function follow(
  followed: Followed,
  descriptor: number,
  redirection: ScriptRedirection,
  placeholder: string | undefined,
): StdinSource[] {
  const { operator, target } = redirection;
  followed.set(descriptor, true);
  const device = STDIN_DEVICE.exec(target);
  if (operator.endsWith("&")) duplicate(target, descriptor, followed);
  else if (device && !operator.endsWith("<<") && operator.endsWith("<"))
    followed.set(Number(device[1] ?? 0), false);
  if (operator.endsWith("<<<")) return [{ kind: "text", text: target }];
  if (operator.endsWith("<<") || operator.endsWith("<<-"))
    return [heredocSource(redirection.placeholder ?? placeholder)];
  return [];
}

/** Follows the duplicate `target` of `descriptor`. One with no known target
 *  may copy the inherited input. */
function duplicate(
  target: string,
  descriptor: number,
  followed: Followed,
): void {
  if (target === "-") {
    followed.delete(descriptor);
    return;
  }
  followed.set(copiedDescriptor(target) ?? descriptor, false);
}

function heredocSource(placeholder: string | undefined): StdinSource {
  return placeholder === undefined
    ? UNRECORDED
    : { kind: "script", placeholder };
}

/** The descriptor `<&N` and `<&N-` copy. A target that is not a descriptor
 *  number reads nothing known. */
function copiedDescriptor(target: string): number | undefined {
  const digits = target.endsWith("-") ? target.slice(0, -1) : target;
  return digits === "" || !isDigits(digits) ? undefined : Number(digits);
}

/** The length of the descriptor number that `written` starts with. */
function digitsEnd(written: string): number {
  let end = 0;
  while (end < written.length && isDigitCode(written.charCodeAt(end))) end += 1;
  return end;
}

/** The descriptor an operator `written` acts on: its number, or 0 for an
 *  input operator and 1 for an output one. A number of up to 15 digits is
 *  summed exactly, so only a longer one is cut out of the text. */
function descriptorOf(written: string): number {
  const digits = digitsEnd(written);
  if (digits === 0) return written.startsWith("<") ? 0 : 1;
  if (digits > 15) return Number(written.slice(0, digits));
  let value = 0;
  for (let index = 0; index < digits; index += 1)
    value = value * 10 + written.charCodeAt(index) - 48;
  return value;
}

function isDigits(text: string): boolean {
  for (let index = 0; index < text.length; index += 1)
    if (!isDigitCode(text.charCodeAt(index))) return false;
  return true;
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}
