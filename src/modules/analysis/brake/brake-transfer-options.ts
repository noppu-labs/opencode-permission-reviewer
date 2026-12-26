// The curl and wget options a trusted transfer may use, and the words that read as credential material. Every option absent here fails the trusted-host check.

export const KEY_NAME =
  /(?:api[_-]?key|access[_-]?token|private[_-]?key|session[_-]?cookie)/i;

/** Words that name credential material: key files and credential stores,
 *  and the names of keys, tokens and cookies. */
export const SECRET_EXPORT_TARGETS: readonly RegExp[] = [
  /(?:\.ssh\/(?:id_|authorized_keys)|\.aws\/credentials|\.config\/gh\/hosts\.yml)/i,
  KEY_NAME,
];

/** One option: its long names, its short letter, and whether it takes a
 *  value. A short of more than one letter (wget's `-nv`) only matches as a
 *  whole word, never inside a cluster. */
export interface TransferOption {
  long: string[];
  short?: string;
  value: boolean;
}

const CURL_OPTIONS: readonly TransferOption[] = [
  { long: ["silent"], short: "s", value: false },
  { long: ["show-error"], short: "S", value: false },
  { long: ["fail"], short: "f", value: false },
  { long: ["fail-with-body"], value: false },
  { long: ["location"], short: "L", value: false },
  { long: ["verbose"], short: "v", value: false },
  { long: ["include"], short: "i", value: false },
  { long: ["head"], short: "I", value: false },
  { long: ["get"], short: "G", value: false },
  { long: ["no-buffer"], short: "N", value: false },
  { long: ["progress-bar"], short: "#", value: false },
  { long: ["remote-name"], short: "O", value: false },
  { long: ["remote-header-name"], short: "J", value: false },
  { long: ["globoff"], short: "g", value: false },
  { long: ["disable"], short: "q", value: false },
  { long: ["compressed"], value: false },
  { long: ["http1.1"], value: false },
  { long: ["http2"], value: false },
  { long: ["fail-early"], value: false },
  { long: ["no-progress-meter"], value: false },
  { long: ["header"], short: "H", value: true },
  { long: ["data"], short: "d", value: true },
  { long: ["data-raw"], value: true },
  { long: ["data-binary"], value: true },
  { long: ["data-urlencode"], value: true },
  { long: ["form"], short: "F", value: true },
  { long: ["json"], value: true },
  { long: ["request"], short: "X", value: true },
  { long: ["user-agent"], short: "A", value: true },
  { long: ["output"], short: "o", value: true },
  { long: ["write-out"], short: "w", value: true },
  { long: ["max-time"], short: "m", value: true },
  { long: ["connect-timeout"], value: true },
  { long: ["retry"], value: true },
  { long: ["user"], short: "u", value: true },
  { long: ["referer"], short: "e", value: true },
  { long: ["cookie"], short: "b", value: true },
  { long: ["cookie-jar"], short: "c", value: true },
  { long: ["range"], short: "r", value: true },
  { long: ["url"], value: true },
];

const WGET_OPTIONS: readonly TransferOption[] = [
  { long: ["quiet"], short: "q", value: false },
  { long: ["server-response"], short: "S", value: false },
  { long: ["no-verbose"], short: "nv", value: false },
  { long: ["continue"], short: "c", value: false },
  { long: ["content-on-error"], value: false },
  { long: ["output-document"], short: "O", value: true },
  { long: ["header"], value: true },
  { long: ["post-data"], value: true },
  { long: ["post-file"], value: true },
  { long: ["method"], value: true },
  { long: ["body-data"], value: true },
  { long: ["body-file"], value: true },
  { long: ["user-agent"], short: "U", value: true },
  { long: ["timeout"], short: "T", value: true },
  { long: ["tries"], short: "t", value: true },
  { long: ["user"], value: true },
  { long: ["password"], value: true },
  { long: ["max-redirect"], value: true },
];

export const TRANSFER_OPTIONS: Readonly<
  Record<"curl" | "wget", readonly TransferOption[]>
> = { curl: CURL_OPTIONS, wget: WGET_OPTIONS };
