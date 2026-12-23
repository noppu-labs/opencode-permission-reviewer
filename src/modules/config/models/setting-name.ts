import { MAX_NAME_CHARS } from "../../../utils/closest-name.ts";
import { redactSecrets } from "../../../utils/redact.ts";

/** No setting name has a digit and nearly every API key does, so an API key
 *  pasted as a name is not shown. */
const SHOWN_NAME = /^[A-Za-z_$-]+$/;

/** For a layer that others may write: "-" or "_" could join words into a
 *  sentence. */
const SHOWN_UNTRUSTED_NAME = /^[A-Za-z]+$/;

export const HIDDEN_NAME = "(name not shown)";

export function canShowName(name: string, trusted: boolean): boolean {
  const shown = trusted ? SHOWN_NAME : SHOWN_UNTRUSTED_NAME;
  return (
    name.length <= MAX_NAME_CHARS &&
    shown.test(name) &&
    redactSecrets(name) === name
  );
}

/** Only for a setting that no untrusted layer can set. */
export function quotedTrustedName(name: string): string {
  return canShowName(name, true) ? `"${name}"` : HIDDEN_NAME;
}
