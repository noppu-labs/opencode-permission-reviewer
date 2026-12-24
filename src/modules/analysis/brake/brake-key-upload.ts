// Whether a request may upload a key. Every file it uploads has to be written out, and no curl configuration may come from the request itself; an upload whose file is not written out counts as one of a key.

import type { ShellToken } from "../shell/shell-token.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import { commandName } from "./brake-arguments.ts";
import { matchesSecret, readInputs } from "./brake-network-export.ts";
import { KEY_NAME } from "./brake-transfer-options.ts";

/** An option and the value a word gives it. */
export interface OptionValue {
  option: string;
  value: string;
}

/** A long option, with its value after `=`, or a cluster up to its first
 *  letter that takes a value in curl, with the value right after it. */
const OPTION =
  /^(?:(--[\w-]+)(?:=([\s\S]*))?|-[^-\sAbcCdDeEFhHKmoPQrtTuUwxXyYz]*([AbcCdDeEFhHKmoPQrtTuUwxXyYz])([\s\S]+)?)$/;
/** The options that name the file they upload. curl and wget also take long
 *  options shortened, and curl takes them with `--expand-` before the name. */
export const UPLOAD_OPTION =
  /^(?:-T|--(?:expand-)?(?:up|post-f|body-f)[\w-]*)$/;
const CONFIG_OPTION = /^(?:-K|--(?:expand-)?conf[\w-]*)$/;
/** The options whose value names a file only when it starts with `@`.
 *  `--data-raw` never does, and is read as if it did. */
export const LEADING_AT_OPTION =
  /^(?:-d|-H|--header|--json|--data(?:-raw|-binary|-ascii)?)$/;
/** The options whose value reads a file after `NAME@`. */
export const NAMED_AT_OPTION = /^--(?:expand-)?(?:data-u|url-q|var)[\w-]*$/;
const USER_OPTION = /^(?:-u|-U|--user|--proxy-user)$/;
const SETTING_NAMES: string = ["uploadfile", "postfile", "bodyfile"]
  .map((name) => [...name].join("[-_]*"))
  .join("|");
/** An upload option as a setting of a configuration, read without `-` and `_`
 *  as wget does, and the file after its `=`. */
const UPLOAD_SETTING = new RegExp(
  String.raw`(?:${SETTING_NAMES})(?:[^=]*=([\s\S]*))?`,
  "i",
);
/** The files of a form, and of any word that may be one. */
const FORM_FILE = /(?:(?:^|=)@|=<)([^;]*)/g;

const VARIABLE = /\$(?:[A-Za-z_]\w*|[1-9]|\{[A-Za-z_]\w*\})/g;
const WRITTEN_FILE = /^[\w./~@+,:% -]+$/;
const DEVICE = /\/(?:dev|proc)\//;
/** The socat addresses that are a network connection. */
const NETWORK_ADDRESS =
  /^(?:(?:tcp|udp|udplite|sctp|dccp)[46]?(?:-(?:connect|listen|l|datagram|sendto|recvfrom|recv))?|(?:openssl|ssl)(?:-(?:connect|listen|l))?|socks(?:4a?|5)(?:-connect)?|proxy(?:-connect)?):/i;

/** Whether the reading may upload a key. Every word counts, whichever command
 *  it stands at. */
export function mayUploadKey(analyzed: readonly AnalyzedSegment[]): boolean {
  const socat = analyzed.some(({ effective }) =>
    effective.some((command) => commandName(command) === "socat"),
  );
  return analyzed.some((segment) => {
    const added = segment.heads.some(({ head }) => head === "xargs");
    return (
      readsSecret(segment) ||
      [segment.segment.tokens, ...segment.effective]
        .map(wordsOf)
        .some((words) =>
          words.some(
            (word, index) =>
              (socat && !isNetworkOnly(word)) ||
              readsOpenConfig(words, index) ||
              uploadedFiles(words, index).some(
                (file) => added || !isWrittenOut(file),
              ),
          ),
        )
    );
  });
}

/** What the word at `index` gives an option: its own, or the one before it. */
export function optionValues(
  words: readonly string[],
  index: number,
): OptionValue[] {
  const own = readOption(words[index]);
  const before = readOption(words[index - 1]);
  const values: OptionValue[] = [];
  if (own?.value !== undefined)
    values.push({ option: own.option, value: own.value });
  if (before !== undefined && before.value === undefined)
    values.push({ option: before.option, value: words[index] ?? "" });
  return values;
}

function readOption(
  word = "",
): { option: string; value: string | undefined } | undefined {
  const parts = OPTION.exec(word);
  if (parts === null) return undefined;
  const [, long, longValue, letter, shortValue] = parts;
  return long === undefined
    ? { option: `-${letter}`, value: shortValue }
    : { option: long, value: longValue };
}

/** The files the word at `index` may upload, as written. An http(s) address
 *  names none, unless an option takes it as its value. */
function uploadedFiles(words: readonly string[], index: number): string[] {
  const values = optionValues(words, index);
  if (values.length > 0) return values.flatMap(filesOfOption);
  const word = words[index] ?? "";
  return /^https?:\/\//i.test(word) ? [] : possibleFiles(word);
}

function filesOfOption({ option, value }: OptionValue): string[] {
  if (UPLOAD_OPTION.test(option)) return [value];
  if (LEADING_AT_OPTION.test(option))
    return value.startsWith("@") ? [value.slice(1)] : [];
  if (NAMED_AT_OPTION.test(option))
    return /^[^=@]*@/.test(value) ? [value.slice(value.indexOf("@") + 1)] : [];
  return USER_OPTION.test(option) ? [] : possibleFiles(value);
}

/** The files of a word whose option is another or not known: the files of a
 *  form, of an upload setting, and what names a key after an `@` or `<`. */
function possibleFiles(value: string): string[] {
  const files = [...value.matchAll(FORM_FILE)].map(([, file = ""]) => file);
  const setting = UPLOAD_SETTING.exec(value);
  if (setting !== null)
    files.push(setting[1] ?? value.slice(value.lastIndexOf("=") + 1));
  const mark = value.search(/[@<]/);
  if (mark >= 0 && KEY_NAME.test(value.slice(mark)))
    files.push(value.slice(mark));
  return files;
}

/** Whether a file name holds only plain characters and variables, and names
 *  no key. */
function isWrittenOut(file: string): boolean {
  return !KEY_NAME.test(file) && WRITTEN_FILE.test(file.replace(VARIABLE, "v"));
}

/** Whether the word at `index` names a curl configuration that is not a
 *  written-out file. */
function readsOpenConfig(words: readonly string[], index: number): boolean {
  return optionValues(words, index).some(
    ({ option, value }) =>
      CONFIG_OPTION.test(option) &&
      (value === "-" || !WRITTEN_FILE.test(value) || DEVICE.test(value)),
  );
}

export function isTransfer(command: readonly ShellToken[]): boolean {
  return ["curl", "wget"].includes(commandName(command) ?? "");
}

/** The words, with an empty one after a curl or wget, so that a last option
 *  without its file has one that is not written out. */
function wordsOf(command: readonly ShellToken[]): string[] {
  const words = command.map(({ value }) => value);
  return isTransfer(command) ? [...words, ""] : words;
}

function readsSecret(segment: AnalyzedSegment): boolean {
  return [segment.segmentRedirections, ...segment.redirections].some((own) =>
    matchesSecret(readInputs(own)),
  );
}

/** Whether each address of a socat word that names a key is a connection. */
function isNetworkOnly(word: string): boolean {
  return word
    .split("!!")
    .every(
      (address) => !KEY_NAME.test(address) || NETWORK_ADDRESS.test(address),
    );
}
