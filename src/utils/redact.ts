/*
 * Always-on secret redaction for review evidence.
 *
 * The reviewer is a normal model invocation and may run on a *different*
 * provider than the primary agent. Anything the user pasted into the session
 * — a Bearer token, an AWS key, a private key, a password in a config — would
 * otherwise travel verbatim to that second provider. This module scrubs the
 * common credential formats from the final evidence string before it is
 * wrapped into the reviewer prompt.
 *
 * Redaction is conservative and lossy by design: a `[REDACTED:type]` marker
 * preserves enough signal ("there was a credential here of kind X") for the
 * reviewer to reason about authorization, while never exposing the value.
 * It is applied at the truncate boundary (see context.ts) and to the reviewer
 * session title, so no copy of the evidence reaches the model unredacted.
 *
 * Limitations (intentional): variables, globs, command substitutions and
 * arbitrary prose secrets are not detected; only literal credential formats.
 * The marker is stable (idempotent) thanks to `(?!\[REDACTED)` guards.
 */

export const REDACT = (type: string): string => `[REDACTED:${type}]`;

const OPENCODE_SESSION_KEY = /^(?:session[_-]?id|session|sid)$/i;
const OPENCODE_SESSION_ID =
  /^ses_[0-9a-f]{12}[A-Za-z0-9]{14}(?:[A-Za-z0-9]{6})?$/;

// A whole private-key block, bounded to avoid pathological backtracking. The
// optional ` BLOCK` arm covers ASCII-armored GPG secret keys
// (`-----BEGIN PGP PRIVATE KEY BLOCK-----`). The group captures the body.
export const PEM_BLOCK: RegExp =
  /-----BEGIN (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----([\s\S]{0,8192}?)-----END (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----/g;
export const PEM_HEADER: RegExp =
  /-----BEGIN (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----/;
// A BEGIN or END private-key marker, including the `PGP PRIVATE KEY BLOCK`
// form. The capture group makes `split` keep it.
export const PEM_MARKER: RegExp =
  /(-----(?:BEGIN|END) (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?)-----)/;
// What a key looks like within 256 characters of its header: a run of 24 or
// more base64 characters that holds a digit and a capital letter in its first
// 64 characters, wherever it sits on its line (after a line number, a `# `, a quote or an escaped `\n`),
// or an encrypted-PEM or armor header field. A command that only names the
// header, such as a secret scan, has words, flags and short paths there.
const PEM_KEY_START: string = String.raw`[\s\S]{0,256}?(?:(?=[A-Za-z0-9+/]{24})(?=[A-Za-z+/]{0,63}[0-9])(?=[a-z0-9+/]{0,63}[A-Z])|(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset):)`;
// A header with key text after it and no end marker: the key runs to the end.
export const PEM_TRUNCATED: RegExp = new RegExp(
  `${PEM_HEADER.source}(?=${PEM_KEY_START})[\\s\\S]*`,
  "g",
);
// Every header the two key rules leave in place, for splitting the text.
export const PEM_HEADERS: RegExp = new RegExp(PEM_HEADER.source, "g");
// PEM_BLOCK, PEM_TRUNCATED and PEM_HEADERS carry the `g` flag for `replace`
// and `split`. A predicate that calls `test` or `exec` on one of them must use
// a non-global copy or reset `lastIndex` first.
// A base64 run long enough to be a line of key body. Runs are matched whole
// and the character classes checked afterwards, so the scan stays linear.
export const BASE64_RUN: RegExp = /[A-Za-z0-9+/]{40,}={0,2}/g;
// Key text after a header the key rules leave in place: a run of 16 or more,
// so a body wrapped narrower than a full line counts too. A run under 40 is
// key-shaped only with upper, lower and a digit (see isKeyShapedRun).
export const KEY_TEXT_RUN: RegExp = /[A-Za-z0-9+/]{16,}={0,2}/g;

// A run is key-shaped when it mixes upper- and lower-case letters and either
// holds a digit or is at least 60 characters long: a full line of key body
// can happen to contain no digit.
export function isKeyShapedRun(run: string): boolean {
  if (!/[A-Z]/.test(run) || !/[a-z]/.test(run)) return false;
  return /[0-9]/.test(run) || run.replace(/=+$/, "").length >= 60;
}

function redactKeyShapedRuns(text: string): string {
  return text.replace(KEY_TEXT_RUN, (run) =>
    isKeyShapedRun(run) ? REDACT("pem") : run,
  );
}

type Rule = {
  re: RegExp;
  replace: (match: string, groups: string[]) => string;
};

// Private keys run first, on the whole text.
export const KEY_RULES: ReadonlyArray<Rule> = [
  // PEM private key blocks, redacted in place.
  { re: PEM_BLOCK, replace: () => REDACT("pem") },
  // Truncated PEM (BEGIN with no matching END within the complete-block
  // window above, and key text after it): redact from the BEGIN marker to the
  // end of the string so a long private key whose END was chopped by an
  // upstream truncation cannot leak its tail. The lookahead scans at most 256
  // characters and each of its checks at most 64, and the `*` tail is a single
  // greedy linear scan, so the rule is safe from pathological backtracking.
  { re: PEM_TRUNCATED, replace: () => REDACT("pem") },
];

// Order matters: run specific token formats first, then URL userinfo, then
// auth headers, then generic credential assignments. Each value-level rule
// carries a `(?!\[REDACTED)` guard so a second pass is a no-op.
const RULES: ReadonlyArray<Rule> = [
  // AWS access key ids: long-term (AKIA) and temporary/session (ASIA).
  { re: /\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g, replace: () => REDACT("aws") },
  // GitHub tokens (ghu_ covers user-to-server OAuth tokens).
  {
    re: /\b(?:ghp|gho|ghs|ghr|ghu)_[A-Za-z0-9]{36,251}\b/g,
    replace: () => REDACT("github"),
  },
  {
    re: /\bgithub_pat_[A-Za-z0-9_]{22,251}\b/g,
    replace: () => REDACT("github"),
  },
  // OpenRouter.
  { re: /\bsk-or-v1-[0-9a-f]{64}\b/g, replace: () => REDACT("openrouter") },
  // OpenAI: project keys and long bare `sk-…` keys (excludes Anthropic).
  { re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g, replace: () => REDACT("openai") },
  { re: /\bsk-(?!ant-)[A-Za-z0-9]{30,}\b/g, replace: () => REDACT("openai") },
  // Anthropic.
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, replace: () => REDACT("anthropic") },
  // Slack tokens.
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: () => REDACT("slack") },
  // Google API key.
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/g, replace: () => REDACT("google") },
  // Stripe live/test restricted/secret keys.
  {
    re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
    replace: () => REDACT("stripe"),
  },
  // GitLab, NVIDIA, Telegram bot tokens.
  { re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g, replace: () => REDACT("gitlab") },
  { re: /\bnvapi-[A-Za-z0-9_-]{20,}\b/g, replace: () => REDACT("nvidia") },
  {
    re: /\b\d{8,12}:AA[A-Za-z0-9_-]{30,}\b/g,
    replace: () => REDACT("telegram"),
  },
  // Liquid AI keys; shorter liquid_ names are template identifiers.
  { re: /\bliquid_[A-Za-z0-9]{32,}\b/g, replace: () => REDACT("liquid") },
  // JWT (three base64url segments).
  {
    re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: () => REDACT("jwt"),
  },
  // Credentials embedded in a URL userinfo component. A password is optional:
  // token-as-username URLs are credentials too, while SCP-style git@host paths
  // have no URL scheme and stay untouched. The user part takes the `:password`
  // too: a group of its own for it would only cost time.
  {
    re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@[\]]+@/gi,
    replace: (_m: string, g: string[]) => `${g[0] ?? ""}${REDACT("userinfo")}@`,
  },
  // Auth-scheme prefixes (Bearer / Basic / Token) followed by a token.
  // Case-insensitive so lowercase "bearer", "basic", "token" are caught too.
  {
    re: /\b(Bearer|Basic|Token)\s+(?!\[REDACTED)[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: (_m: string, g: string[]) => {
      const scheme = g[0] ?? "";
      return `${scheme} ${REDACT(scheme.toLowerCase())}`;
    },
  },
  // Cookie headers.
  {
    re: /(^|[^A-Za-z0-9_])(Cookie|Set-Cookie)(\s*[:=]\s*)(["']?)(?!\[REDACTED)([A-Za-z0-9._~+/%=-]{8,})(["']?)/g,
    replace: (_m: string, g: string[]) =>
      `${g[0] ?? ""}${g[1] ?? ""}${g[2] ?? ""}${g[3] ?? ""}${REDACT("credential")}${g[5] ?? ""}`,
  },
  // Authorization-style headers and JSON/YAML keys.
  {
    re: /(^|[^A-Za-z0-9_])(authorization|proxy-authorization|x-api-key|x-auth-token)(\s*[:=]\s*)(["']?)(?!\[REDACTED)([A-Za-z0-9._~+/-]{8,})(["']?)/gi,
    replace: (_m: string, g: string[]) =>
      `${g[0] ?? ""}${g[1] ?? ""}${g[2] ?? ""}${g[3] ?? ""}${REDACT("credential")}${g[5] ?? ""}`,
  },
  // Generic credential assignments (covers compound env names like DB_PASSWORD,
  // AWS_SECRET_ACCESS_KEY, GITHUB_TOKEN via the underscore-tolerant prefix).
  // First, compound variable names whose identifier contains a credential word.
  // Case-insensitive so lowercase forms (ssh_private_key, passphrase,
  // service_credentials) are caught alongside their UPPER_CASE counterparts.
  {
    re: /(^|[^A-Za-z0-9_])([A-Za-z][A-Za-z0-9_]*(?:SECRET|PASSWORD|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|CLIENT_SECRET|PASSPHRASE|CREDENTIALS?)[A-Za-z0-9_]*)(\s*[:=]\s*)(["']?)(?!\[REDACTED)([^$`{}()\s"'#[\]]{8,})(["']?)/gi,
    replace: (_m: string, g: string[]) =>
      `${g[0] ?? ""}${g[1] ?? ""}${g[2] ?? ""}${g[3] ?? ""}${REDACT("credential")}${g[5] ?? ""}`,
  },
  // Then lowercase credential keywords as standalone-ish keys (also catches the
  // bare forms private_key / passphrase / credential that the compound rule
  // above misses because it requires a leading identifier). An OpenCode session
  // ID under a session key is kept: the reviewer needs it for intent and lineage.
  {
    re: /(^|_|[^A-Za-z0-9_])(api[_-]?key|access[_-]?token|secret[_-]?key|client[_-]?secret|secret|password|passwd|token|cookie|csrf[_-]?token|session[_-]?id|sessionid|session|sid|private[_-]?key|passphrase|credentials?)(["']?\s*[:=]\s*["']?)(?!\[REDACTED)([^$`{}()\s"'#[\]]{8,})/gi,
    replace: (m: string, g: string[]) =>
      OPENCODE_SESSION_KEY.test(g[1] ?? "") &&
      OPENCODE_SESSION_ID.test(g[3] ?? "")
        ? m
        : `${g[0] ?? ""}${g[1] ?? ""}${g[2] ?? ""}${REDACT("credential")}`,
  },
];

export function applyRules(input: string, rules: ReadonlyArray<Rule>): string {
  let result = input;
  for (const rule of rules) {
    rule.re.lastIndex = 0;
    result = result.replace(rule.re, (match, ...rest) => {
      // rest ends with (offset, string) when a full function is used; keep only
      // the captured groups. The number of trailing items depends on whether
      // named groups exist, but the capture groups always come first.
      const groups = rest.slice(0, rest.length - 2);
      return rule.replace(match, groups);
    });
  }
  return result;
}

/** The credential rules alone: every rule but the two key rules, with no
 *  backstop. */
export function redactCredentialsOnly(input: string): string {
  return applyRules(input, RULES);
}

export function redactSecrets(input: string): string {
  // A header the key rules leave in place is either only named, as by a
  // secret scan, or starts a key whose text begins more than 256 characters
  // later. Each such header becomes a marker on its own and the text around
  // it stays readable. The text between headers goes through the credential
  // rules first, so a credential there is redacted whole, and only then
  // through the backstop: every key-shaped base64 run after a header is
  // redacted on its own.
  return applyRules(input, KEY_RULES)
    .split(PEM_HEADERS)
    .map((part, index) => {
      const redacted = applyRules(part, RULES);
      return index === 0 ? redacted : redactKeyShapedRuns(redacted);
    })
    .join(REDACT("pem"));
}
