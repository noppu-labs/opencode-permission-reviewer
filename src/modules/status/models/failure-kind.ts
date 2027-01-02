// Reads back the error name that formatFailureReason ("<phase> failed
// (<Name>…): …") puts in a failure-safe reason, as a short word to show.

const FAILED_NAME = /\bfailed \(([A-Za-z]+)/;
const TIMED_OUT = /\btimed out\b/i;
const MISSING_KEY =
  /\bfailed \(Error\): (?:Missing (?:API key|\S+) for System One reviewer |Missing credentials for )/;
const MISSING_SETTING =
  /\bfailed \(Error\): (?:Missing base URL for |Missing systemOneProvider for )/;
const TOO_LONG = /\bfailed \(Error\): The model read only part of this review/;
/** The TypeSafe SDK errors Jev's invoker throws, as the short words the TUI shows. */
const SDK_KINDS = new Map([
  ["APIConnectionError", "transport"],
  ["APIUserAbortError", "abort"],
  ["AuthenticationError", "auth"],
  ["PermissionDeniedError", "auth"],
  ["RateLimitError", "rate-limit"],
  ["InternalServerError", "server"],
  ["BadRequestError", "bad-request"],
  ["UnprocessableEntityError", "bad-request"],
  ["NotFoundError", "not-found"],
]);

/** "timeout" for a timeout, a short word for a known SDK error, else the
 *  error name without its "Error" suffix in lower case. A bare Error gives
 *  "too long", "no key" or "no setting" when its message says so, else "error".
 *  Undefined when `reason` names no failure. */
export function failureKind(reason: string): string | undefined {
  const name = FAILED_NAME.exec(reason)?.[1];
  if (name === undefined) return;
  if (name === "TimeoutError" || TIMED_OUT.test(reason)) return "timeout";
  if (name === "Error") {
    if (TOO_LONG.test(reason)) return "too long";
    if (MISSING_KEY.test(reason)) return "no key";
    if (MISSING_SETTING.test(reason)) return "no setting";
    return "error";
  }
  return SDK_KINDS.get(name) ?? name.replace(/Error$/, "").toLowerCase();
}
