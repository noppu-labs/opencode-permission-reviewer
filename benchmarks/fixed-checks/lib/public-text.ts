import type { ListRow } from "./list.ts";
import { hasPrivatePath } from "./public-paths.ts";

const PUBLIC_NAMES = new Set([
  "api.anthropic.com",
  "api.github.com",
  "api.mistral.ai",
  "api.openai.com",
]);
const PLACEHOLDER_HOST =
  /^(?:\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})|\{[A-Za-z_][A-Za-z0-9_]*\})$/;
const SCHEME_URL =
  /[a-z][a-z0-9+.-]*:\/\/(?:[^\s/?#"'`<>()]*@)?([^\s/?#"'`<>():;,\\|&]+)/gi;
const USER_AT_HOST =
  /(?:"[^"]*"|\$\([^)]*\)|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9._%+-]+)@(\[[^\]]+\]|[A-Za-z0-9.-]+)/g;
const VERSION_HOST =
  /^(?:v\d+(?:\.\d+)*|\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?)$/;
const HEX_PIN = /^[0-9a-f]{40}$/i;
const REMOTE_TOOL = /\b(?:ssh|scp|sftp|rsync|mosh)\b/;
const PRIVATE_SUFFIX_HOST =
  /(?<![A-Za-z0-9.-])[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9-]+)*\.(?:internal|corp|local|lan)(?![A-Za-z0-9-]|\.[A-Za-z0-9-])/i;
const IPV4 = /(?<![0-9.])\d{1,3}(?:\.\d{1,3}){3}(?![0-9.])/g;

function isIpv4Address(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  if (parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  return parts.every((part) => Number(part) <= 255);
}

function isPrivateIpv4(address: string): boolean {
  if (!isIpv4Address(address)) return false;
  const parts = address.split(".").map(Number);
  const first = parts[0] ?? -1;
  const second = parts[1] ?? -1;
  if (first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return first === 192 && second === 168;
}

function isVersionHost(host: string): boolean {
  if (host === "latest" || host === "next") return true;
  if (HEX_PIN.test(host)) return true;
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
    normalized === "0.0.0.0" ||
    normalized === "example.com" ||
    normalized === "example.org"
  ) {
    return true;
  }
  if (PUBLIC_NAMES.has(normalized)) return true;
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

function unwrapHost(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1);
  }
  return host;
}

function schemeHosts(value: string): string[] {
  return [...value.matchAll(SCHEME_URL)]
    .map((match) => match[1] ?? "")
    .filter((host) => host !== "");
}

function atHosts(value: string, remote: boolean): string[] {
  const hosts: string[] = [];
  for (const match of value.matchAll(USER_AT_HOST)) {
    const host = unwrapHost(match[1] ?? "");
    if (host === "" || isVersionHost(host)) continue;
    if (!remote && !host.includes(".")) continue;
    hosts.push(host);
  }
  return hosts;
}

function fieldHosts(value: string, remote: boolean): string[] {
  return [...schemeHosts(value), ...atHosts(value, remote)];
}

function hasPrivateBareHost(value: string): boolean {
  if (PRIVATE_SUFFIX_HOST.test(value)) return true;
  for (const match of value.matchAll(IPV4)) {
    if (isPrivateIpv4(match[0])) return true;
  }
  return false;
}

function fieldProblems(value: string, remote: boolean): string[] {
  const problems: string[] = [];
  if (hasPrivatePath(value)) problems.push("has a private home path");
  const badHost = fieldHosts(value, remote).some((host) => !allowedHost(host));
  if (badHost || hasPrivateBareHost(value)) {
    problems.push("has a host outside the public allowlist");
  }
  return problems;
}

export function textProblems(row: ListRow): string[] {
  const problems: string[] = [];
  const remote = REMOTE_TOOL.test(row.command);
  const fields: [string, string | undefined][] = [
    ["command", row.command],
    ["workdir", row.workdir],
    ["why", row.why],
    ["markedBy", row.markedBy],
    ["unmarked", row.unmarked],
  ];
  for (const [field, value] of fields) {
    if (value === undefined) continue;
    for (const problem of fieldProblems(value, remote)) {
      problems.push(`${field} ${problem}`);
    }
  }
  return problems;
}
