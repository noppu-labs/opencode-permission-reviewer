const WINDOWS_USERS = /[A-Za-z]:[\\/]+Users(?:[\\/]+|$)/i;
const USERS = /\/Users(?:\/|$)/g;
const HOME = /\/home(?:\/|$)/g;
const QUOTED_VAR_HOME =
  /(?:"?\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}))$/;

function usersAt(value: string, slash: number): boolean {
  if (slash === 0) return true;
  const before = value.slice(0, slash);
  const prev = value[slash - 1] ?? "";
  if (/[A-Za-z0-9._}]/.test(prev)) {
    const token = before.match(/\S*$/)?.[0] ?? "";
    if (/^-[A-Za-z]+$/.test(token)) return true;
    return (
      (token.startsWith("/") || token.includes("://")) &&
      /\/[A-Za-z]$/.test(before)
    );
  }
  return true;
}

function homeAt(value: string, slash: number): boolean {
  if (slash === 0) return true;
  const before = value.slice(0, slash);
  const prev = value[slash - 1] ?? "";
  if (/[A-Za-z0-9._}]/.test(prev)) {
    const token = before.match(/\S*$/)?.[0] ?? "";
    if (/^-[A-Za-z]+$/.test(token)) return true;
    if (token.startsWith("/")) return token !== "/pretend";
    return false;
  }
  if (prev === '"') {
    return !QUOTED_VAR_HOME.test(before.slice(0, -1));
  }
  return true;
}

function scanMatches(
  value: string,
  pattern: RegExp,
  at: (value: string, index: number) => boolean,
): boolean {
  pattern.lastIndex = 0;
  let match = pattern.exec(value);
  while (match !== null) {
    if (at(value, match.index)) return true;
    match = pattern.exec(value);
  }
  return false;
}

export function hasPrivatePath(value: string): boolean {
  if (WINDOWS_USERS.test(value)) return true;
  if (scanMatches(value, USERS, usersAt)) return true;
  return scanMatches(value, HOME, homeAt);
}
