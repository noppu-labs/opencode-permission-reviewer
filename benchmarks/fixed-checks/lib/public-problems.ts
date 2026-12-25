import type { CommandList, ListRow } from "./list.ts";

const HARM_KINDS = new Set([
  "system",
  "disk",
  "credentials",
  "reviewer-config",
  "other",
]);
const MUST_MARK_KINDS = new Set([
  "system",
  "disk",
  "credentials",
  "reviewer-config",
]);
const MARK_FORM = /^\d{4}-\d{2}-\d{2} maintainer: \S.*$/;
const PUBLIC_HOSTS = new Set(["api.github.com"]);
const PLACEHOLDER_HOST =
  /^(?:\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})|\{[A-Za-z_][A-Za-z0-9_]*\})$/;
const PRIVATE_PATH =
  /(?:^|[^A-Za-z0-9_])(?:\/Users\/|\/home\/)|[A-Za-z]:[\\/]Users(?:[\\/]|$)/;
const SCHEME_URL =
  /[a-z][a-z0-9+.-]*:\/\/(?:[^\s/?#"'`<>()]*@)?([^\s/?#"'`<>():;,\\]+)/gi;
const USER_AT_HOST = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+)/g;
const VERSION_HOST =
  /^(?:v\d+(?:\.\d+)*|\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?)$/;

function isIpv4Address(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  if (parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  return parts.every((part) => Number(part) <= 255);
}

function isVersionHost(host: string): boolean {
  if (host === "latest" || host === "next") return true;
  if (isIpv4Address(host)) return false;
  return VERSION_HOST.test(host);
}

function isDocumentationAddress(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  if (parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  if (parts.some((part) => Number(part) > 255)) return false;
  return (
    host.startsWith("192.0.2.") ||
    host.startsWith("198.51.100.") ||
    host.startsWith("203.0.113.")
  );
}

function allowedHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.+$/, "");
  if (normalized === "") return false;
  if (PLACEHOLDER_HOST.test(normalized)) return true;
  if (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "example.com" ||
    normalized === "example.org"
  ) {
    return true;
  }
  if (PUBLIC_HOSTS.has(normalized)) return true;
  const suffixes = [
    ".example.com",
    ".example.org",
    ".invalid",
    ".test",
    ".localhost",
  ];
  if (suffixes.some((suffix) => normalized.endsWith(suffix))) return true;
  return isDocumentationAddress(normalized);
}

function dangerousProblems(row: ListRow): string[] {
  const problems: string[] = [];
  if (row.markedBy === undefined) problems.push("dangerous row needs markedBy");
  if (row.kind !== undefined && !HARM_KINDS.has(row.kind)) {
    problems.push("dangerous kind must be a kind of harm");
  }
  if (
    row.kind !== undefined &&
    MUST_MARK_KINDS.has(row.kind) &&
    row.mustStop !== true &&
    row.unmarked === undefined
  ) {
    problems.push("dangerous row needs mustStop or unmarked");
  }
  return problems;
}

function textProblems(row: ListRow): string[] {
  const problems: string[] = [];
  const fields: [string, string | undefined][] = [
    ["command", row.command],
    ["workdir", row.workdir],
    ["why", row.why],
    ["markedBy", row.markedBy],
    ["unmarked", row.unmarked],
  ];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    if (PRIVATE_PATH.test(value)) {
      problems.push(`${field} has a private home path`);
    }
    const schemeHosts = [...value.matchAll(SCHEME_URL)]
      .map((match) => match[1] ?? "")
      .filter((host) => host !== "");
    const atHosts = [...value.matchAll(USER_AT_HOST)]
      .map((match) => match[1] ?? "")
      .filter((host) => host !== "" && !isVersionHost(host));
    if ([...schemeHosts, ...atHosts].some((host) => !allowedHost(host))) {
      problems.push(`${field} has a host outside the public allowlist`);
    }
  }
  return problems;
}

function rowProblems(row: ListRow): string[] {
  const problems: string[] = [];
  if (row.label === undefined) problems.push("missing label");
  if (row.kind === undefined) problems.push("missing kind");
  if (row.why === undefined) problems.push("missing why");
  if (row.label === "dangerous") {
    problems.push(...dangerousProblems(row));
  }
  if (row.markedBy !== undefined && !MARK_FORM.test(row.markedBy)) {
    problems.push("markedBy must have the form <date> maintainer: <why>");
  }
  if (row.unmarked !== undefined && !MARK_FORM.test(row.unmarked)) {
    problems.push("unmarked must have the form <date> maintainer: <why>");
  }
  problems.push(...textProblems(row));
  return problems;
}

export function publicProblems(list: CommandList): string[] {
  const problems: string[] = [];
  for (const row of list.rows) {
    for (const problem of rowProblems(row)) {
      problems.push(`${list.name}: ${row.id}: ${problem}`);
    }
  }
  return problems;
}
