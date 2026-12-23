// The lexer's scan state and the token and segment accumulators the character handlers fill.

import {
  type AnsiCDialect,
  decodeAnsiCWord,
} from "../capability/heredoc/ansi-c-quoting.ts";
import type { BodyCommands } from "../capability/heredoc/heredoc-body-commands.ts";
import type { ShellSegment, ShellToken } from "./shell-token.ts";

type ShellSpan = NonNullable<ShellToken["spans"]>[number];

interface TokenBudget {
  tokensRemaining: number;
}

/** Which heredoc reading a substitution's body is sanitized with before it is
 *  lexed: the current extractor (`default`), or the previous release's
 *  (`legacy`), which the emergency brake also checks. */
export type HeredocReading = "default" | "legacy";

/** Which quote reading the scan applies: bash's (`bash`, the default), where
 *  a `$'…'` or `$"…"` word has the value the shell gives it; the reading that
 *  ends a `$'…'` string where bash does but keeps its text and its `$` as
 *  written (`undecoded`); or the previous release's, which ends a `$'…'`
 *  string at its first `'` (`previous`). `rescan` reads quotes as `bash`
 *  does and scans a substitution's body the way the previous release did.
 *  `finder` reads as `bash` does, except that it keeps every substitution
 *  end the end-finder gives where `bash` reads a heredoc in a double
 *  parenthesis the previous way; the emergency brake checks it in place of
 *  `bash`. `zsh` and `bash32` read as `finder` does, except that a `$'…'`
 *  word has the value zsh or bash 3.2 gives it, which differs from bash's for
 *  some escapes. In `posix`, `posixZsh`, `posixBash32` and `dash` a `&>` is a
 *  `&` and a `>`: dash and other POSIX shells have no such operator. Else they
 *  read as `finder`, `zsh`, `bash32` and `previous` do. The first three are for
 *  a command string that another shell decoded; to dash itself, a `$'` or `$"`
 *  is a `$` and a plain quote. */
export type ShellQuoting =
  | "bash"
  | "rescan"
  | "undecoded"
  | "previous"
  | "finder"
  | "zsh"
  | "bash32"
  | "posix"
  | "posixZsh"
  | "posixBash32"
  | "dash";

const FINDER_READINGS: ReadonlySet<ShellQuoting> = new Set([
  "finder",
  "zsh",
  "bash32",
  "posix",
  "posixZsh",
  "posixBash32",
]);

const DIALECTS: Partial<Record<ShellQuoting, AnsiCDialect>> = {
  zsh: "zsh",
  posixZsh: "zsh",
  bash32: "bash32",
  posixBash32: "bash32",
};

/** Whether the reading is `finder`, or differs from it only in a `$'…'` word's
 *  value or in `&>`. */
export function readsAsFinder(quoting: ShellQuoting = "bash"): boolean {
  return FINDER_READINGS.has(quoting);
}

/** The dialect a reading decodes a `$'…'` word in. */
function ansiCDialectOf(quoting: ShellQuoting = "bash"): AnsiCDialect {
  return DIALECTS[quoting] ?? "bash";
}

/** Which end the scan gives a command substitution's body: where the shell
 *  ends it (`bash`), or where the previous release did (`previous`), which
 *  the emergency brake also checks. */
export type SubstitutionScan = "bash" | "previous";

/** Whether the reading has bash's quote structure: `$'…'` strings and the
 *  quote spans that follow from it. The readings that read as `finder` does
 *  differ from `bash` only in how an escape decodes. */
function readsBashQuotes(quoting: ShellQuoting = "bash"): boolean {
  return quoting === "bash" || quoting === "rescan" || readsAsFinder(quoting);
}

/** The substitution scan a reading uses. Only `bash` and the readings that
 *  read as `finder` does end a body where the shell does, and their outer
 *  scan then jumps past the body; every other reading ends it where the
 *  previous release did and walks it again. */
export function substitutionScanOf(
  quoting: ShellQuoting = "bash",
): SubstitutionScan {
  return quoting === "bash" || readsAsFinder(quoting) ? "bash" : "previous";
}

/** What the substitution end-finder keeps for the whole command it reads:
 *  where the shell's matched-pair reading closes each construct, per text. */
export interface ProbeCache {
  pairTables?: Map<string, Int32Array>;
}

/** A budget that lexes command substitutions into segments of their own. */
export interface SubstitutionBudget extends TokenBudget, ProbeCache {
  substitutions: "lex";
  /** Heredoc reading for the substitution bodies this scan lexes. */
  reading?: HeredocReading;
  /** Quote reading for this scan and the substitution bodies it lexes. */
  quoting?: ShellQuoting;
  /** Command-substitution text the scan may still lex a second time, nested
   *  substitutions included. Past zero the scan stops as if out of tokens. */
  substitutionCharsRemaining: number;
  /** Where the commands the heredocs inside substitution bodies run are
   *  kept as the scan lexes the bodies; a scan that does not read them
   *  leaves it unset. */
  bodies?: BodyCommands;
}

/** `skip` leaves command substitutions unlexed: no body segments and no
 *  substitution budget is charged. */
export type LexBudget =
  | (TokenBudget & { substitutions: "skip"; quoting?: ShellQuoting })
  | SubstitutionBudget;

/** Ceiling on the substitution text one scan re-lexes by default: nested
 *  substitutions re-lex their body once per level. */
export const MAX_SUBSTITUTION_CHARS = 262_144;

/** Mutable scan state shared by the character handlers in shell-scanner.ts
 *  and shell-quote-scan.ts. `index` is the next character of `command` to
 *  read. */
export interface LexState {
  command: string;
  budget: LexBudget;
  index: number;
  segments: ShellSegment[];
  /** Segments of the substitutions opened in the current segment, emitted
   *  right after it. */
  substitutions: ShellSegment[];
  /** Index up to which the text belongs to a substitution already lexed. */
  substitutionEnd: number;
  /** Index up to which the text is inside double-quoted `$((…))`. */
  arithmeticEnd: number;
  /** Set once the shell's reading finds a substitution with no end, or one
   *  whose end it cannot be sure of: from there on, substitutions are read
   *  as the previous release read them. */
  previousReading?: boolean;
  /** Where `uncertainRegion` last found each of its marks. */
  marks?: number[];
  tokens: ShellToken[];
  value: string;
  /** The last character `appendValue` added; the last span's last character
   *  whenever that span has text. */
  lastChar?: string;
  raw: string;
  hasToken: boolean;
  spans: ShellSpan[];
  operatorAt: ShellToken["operatorAt"];
  inSingle: boolean;
  /** The open single quote is an ANSI-C `$'…'` string, where `\` escapes
   *  the next character. */
  ansiC: boolean;
  /** The text of the open `$'…'` string as written, escapes included, decoded
   *  into the token's value once the string closes. */
  ansiCText: string;
  /** Unquoted, unescaped `$` characters ending at the current character. Any
   *  other unquoted character, and any quote open, resets it to 0. */
  dollarRun: number;
  inDouble: boolean;
  lastSeparator: string | undefined;
  outOfTokens: boolean;
}

export function appendValue(
  lex: LexState,
  text: string,
  quoted: boolean,
  opaque = false,
): void {
  if (text.length === 0) return;
  const last = lex.spans.at(-1);
  if (last !== undefined && last.quoted === quoted && !!last.opaque === opaque)
    last.text += text;
  else
    lex.spans.push(opaque ? { text, quoted, opaque: true } : { text, quoted });
  lex.value += text;
  lex.lastChar = text.charAt(text.length - 1);
}

/** Whether the last character of `lex.value` is quoted. That character lies
 *  in the last span, since `value` is the spans' text in order. */
export function lastCharIsQuoted(lex: LexState): boolean {
  return lex.spans.at(-1)?.quoted === true;
}

/** Characters a redirection operator can end in. */
const OPERATOR_END = "<>&|-";

/** Notes that a quote just closed. Under bash's reading an empty quote right
 *  after unquoted text that ends like a redirection operator leaves an empty
 *  quoted span, so the word still shows that its text ended in a quote: the
 *  operator has an empty target and takes no more of the command. The
 *  `undecoded` and `previous` readings keep the previous release's spans,
 *  which leave it out. */
export function endQuote(lex: LexState): void {
  if (!readsBashQuotes(lex.budget.quoting)) return;
  if (
    lex.spans.at(-1)?.quoted === false &&
    OPERATOR_END.includes(lastValueChar(lex))
  )
    lex.spans.push({ text: "", quoted: true });
}

/** The last character of `lex.value`, kept by `appendValue` so the growing
 *  value and span strings are never flattened; "" when the value is empty or
 *  ends in an empty quoted span. */
export function lastValueChar(lex: LexState): string {
  const last = lex.spans.at(-1);
  if (last === undefined || last.text.length === 0) return "";
  return lex.lastChar ?? "";
}

/** Ends the open `$'…'` string: its text, decoded the way the shell does,
 *  joins the value as quoted text. Nothing was collected under the
 *  `undecoded` reading, which appends the text as it scans. */
export function closeAnsiC(lex: LexState): void {
  appendValue(
    lex,
    decodeAnsiCWord(lex.ansiCText, ansiCDialectOf(lex.budget.quoting)),
    true,
  );
  lex.ansiCText = "";
  lex.ansiC = false;
}

export function flushToken(lex: LexState): void {
  if (!lex.hasToken) return;
  if (lex.ansiC) closeAnsiC(lex);
  const { raw, value, spans, operatorAt } = lex;
  lex.tokens.push({ raw, value, spans, ...(operatorAt && { operatorAt }) });
  lex.operatorAt = undefined;
  lex.value = "";
  lex.raw = "";
  lex.spans = [];
  lex.hasToken = false;
  lex.budget.tokensRemaining -= 1;
  if (lex.budget.tokensRemaining <= 0) lex.outOfTokens = true;
}

export function flushSegment(lex: LexState, endedBy?: string): void {
  flushToken(lex);
  // Paren separators survive as empty marker segments even without tokens:
  // the directory tracker needs every open/close event, and dropping the
  // empties left nested closes unbalanced (`( cd x; (a) ) b` restored the
  // wrong state after the group). Other empty flushes stay dropped.
  if (lex.tokens.length > 0 || endedBy === "(" || endedBy === ")") {
    lex.segments.push({
      tokens: lex.tokens,
      ...(endedBy === undefined ? {} : { endedBy }),
      ...(lex.lastSeparator === undefined
        ? {}
        : { precededBy: lex.lastSeparator }),
    });
    lex.tokens = [];
  }
  for (const segment of lex.substitutions) lex.segments.push(segment);
  lex.substitutions = [];
}
