const STAR = 0;
const ANY = 1;
type Token = typeof STAR | typeof ANY | string;

/** Index of the `]` closing the bracket expression that opens at `open`,
 *  or -1. A `]` right after `[`, `[!` or `[^` is a member, and `[:..:]`,
 *  `[=..=]` and `[..]` classes sit inside the expression. */
function bracketEnd(pattern: string, open: number): number {
  let i = open + 1;
  if (pattern[i] === "!" || pattern[i] === "^") i++;
  if (pattern[i] === "]") i++;
  while (i < pattern.length) {
    const char = pattern[i];
    if (char === "]") return i;
    const kind = pattern[i + 1];
    const close =
      char === "[" && (kind === ":" || kind === "=" || kind === ".")
        ? pattern.indexOf(`${kind}]`, i + 2)
        : -1;
    i = close === -1 ? i + 1 : close + 2;
  }
  return -1;
}

/** `*` is any run, `?` one character, and `[..]` one character whatever it
 *  lists, as is a `[` with no `]` after it. */
function tokens(pattern: string): Token[] {
  const found: Token[] = [];
  let i = 0;
  while (i < pattern.length) {
    const char = pattern[i] as string;
    if (char === "[") {
      found.push(ANY);
      i = Math.max(i, bracketEnd(pattern, i));
    } else if (char === "*") found.push(STAR);
    else found.push(char === "?" ? ANY : char);
    i++;
  }
  return found;
}

/** Whether a shell wildcard matches the whole of `text`, in time
 *  proportional to the product of their lengths: on a mismatch the last
 *  `*` takes one more character instead of retrying every split. */
export function wildcardMatches(pattern: string, text: string): boolean {
  const want = tokens(pattern);
  let p = 0;
  let t = 0;
  let star = -1;
  let starText = 0;
  while (t < text.length) {
    const token = want[p];
    if (token === STAR) {
      star = p++;
      starText = t;
    } else if (token !== undefined && (token === ANY || token === text[t])) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++starText;
    } else return false;
  }
  while (want[p] === STAR) p++;
  return p === want.length;
}
