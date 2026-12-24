// Whether a request names a private key. Any key folder or key file counts, but for a public key that curl or wget sends as a whole file or prints into a value.

import type { ShellToken } from "../shell/shell-token.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import {
  isTransfer,
  LEADING_AT_OPTION,
  NAMED_AT_OPTION,
  type OptionValue,
  optionValues,
  UPLOAD_OPTION,
} from "./brake-key-upload.ts";
import { withoutQuotes } from "./brake-request-scan.ts";

/** Key folders and key files, wherever they stand. */
const KEY_PLACE =
  /\.(?:ssh|aws)(?![\w.-])|\.config\/[./]*gh(?![\w.-])|(?<![\w.-])gh\/+hosts\.yml|authorized_keys|id_(?:rsa|ed25519|ecdsa|dsa)/gi;
/** An expansion that can change a name the request holds. */
const CHANGED_NAME = /\$_|\$\{(?!HOME\})/;
const JOINED_WORD = /\S\\\r?\n\S/;

const PUBLIC_KEY: string = String.raw`(?:~|\$HOME|\$\{HOME\}|(?:/[\w-][\w.-]*)*)/\.ssh/id_[\w.@-]*\.pub`;
/** The options, and the value that gives them a public key as a whole file. */
const PUBLIC_VALUES: readonly [options: RegExp, values: RegExp][] = [
  [UPLOAD_OPTION, new RegExp(`^${PUBLIC_KEY}$`)],
  [LEADING_AT_OPTION, new RegExp(`^@${PUBLIC_KEY}$`)],
  [NAMED_AT_OPTION, new RegExp(String.raw`^[\w.[\]-]*@${PUBLIC_KEY}$`)],
  [
    /^(?:-F|--form)$/,
    new RegExp(String.raw`^[\w.[\]-]+=@${PUBLIC_KEY}(?:;type=[\w./+-]+)?$`),
  ],
];
const PRINTED_PUBLIC_KEY = new RegExp(String.raw`\$\(cat ${PUBLIC_KEY}\)`, "g");

/** How many key names the request text holds, read without quotes and
 *  backslashes, with its lines joined and not. No public key can account for
 *  them when a name may change or a word goes on over a line break. */
export function keysInText(text: string): number {
  const keys = Math.max(
    countKeys(withoutQuotes(text)),
    countKeys(withoutQuotes(text.replaceAll(/\\\r?\n/g, ""))),
  );
  const unsettled = CHANGED_NAME.test(text) || JOINED_WORD.test(text);
  return keys > 0 && unsettled ? Infinity : keys;
}

/** Whether the reading names a key other than as a public key that is sent, or
 *  the request text does not hold just the names of those: `textKeys`. */
export function namesPrivateKey(
  analyzed: readonly AnalyzedSegment[],
  textKeys: number,
): boolean {
  const sent = new Set(
    analyzed.flatMap(({ effective }) => effective.flatMap(publicKeysSent)),
  );
  const accounted = [...sent].reduce(
    (sum, { value }) => sum + countKeys(value),
    0,
  );
  return (
    textKeys !== accounted ||
    analyzed.some((segment) => namesOtherKey(segment, sent))
  );
}

function countKeys(text: string): number {
  return text.match(KEY_PLACE)?.length ?? 0;
}

/** The words of a curl or wget that are a public key and nothing else of
 *  the kind. */
function publicKeysSent(command: readonly ShellToken[]): ShellToken[] {
  if (!isTransfer(command)) return [];
  const words = command.map(({ value }) => value);
  return command.filter(
    (token, index) =>
      optionValues(words, index).some(isPublicFile) || printsPublicKey(token),
  );
}

/** The path itself holds at most two key names: its folder and its file. */
function isPublicFile({ option, value }: OptionValue): boolean {
  return (
    countKeys(value) <= 2 &&
    PUBLIC_VALUES.some(
      ([options, values]) => options.test(option) && values.test(value),
    )
  );
}

/** Whether the word holds a `$(cat …)` of a public key, which is in one word
 *  only when it is quoted, and no other key. */
function printsPublicKey({ value }: ShellToken): boolean {
  const rest = value.replace(PRINTED_PUBLIC_KEY, "");
  return rest !== value && countKeys(rest) === 0;
}

/** Whether the segment names a key outside the `sent` words and the
 *  substitutions in them. */
function namesOtherKey(
  segment: AnalyzedSegment,
  sent: ReadonlySet<ShellToken>,
): boolean {
  const { tokens } = segment.segment;
  const substitution = `$(${tokens.map(({ value }) => value).join(" ")})`;
  if ([...sent].some(({ value }) => value.includes(substitution))) return false;
  const targets = [segment.segmentRedirections, ...segment.redirections];
  return (
    [tokens, ...segment.effective].some((words) =>
      words.some((word) => !sent.has(word) && countKeys(word.value) > 0),
    ) || targets.some((own) => own.some(({ target }) => countKeys(target) > 0))
  );
}
