const STAR = 0;
const ANY = 1;
type Token = typeof STAR | typeof ANY | string;

/** For each index, the first `]` at or after it, or -1. */
function closings(pattern: string): number[] {
  const next: number[] = new Array(pattern.length + 1).fill(-1);
  for (let i = pattern.length - 1; i >= 0; i--) {
    next[i] = pattern[i] === "]" ? i : (next[i + 1] as number);
  }
  return next;
}

/** `*` is any run, `?` one character, and `[..]` one character whatever it
 *  lists, as is a `[` with no `]` after it. */
function tokens(pattern: string): Token[] {
  const next = closings(pattern);
  const found: Token[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i] as string;
    if (char === "[") {
      found.push(ANY);
      i = Math.max(i, next[i + 2] ?? -1);
    } else if (char === "*") found.push(STAR);
    else found.push(char === "?" ? ANY : char);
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
