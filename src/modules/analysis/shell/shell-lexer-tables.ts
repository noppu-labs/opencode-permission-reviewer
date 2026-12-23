// Wrapper, option and keyword tables the effective-command walk peels commands with.

export const TRANSPARENT_WRAPPERS = new Set([
  "sudo",
  "doas",
  "pkexec",
  "env",
  "command",
  "nice",
  "nohup",
  "time",
  "stdbuf",
  "ionice",
  "fakeroot",
  "setsid",
  "setpriv",
  "unshare",
  "run0",
  "systemd-run",
  "strace",
  "ltrace",
  "xargs",
  "timeout",
  "exec",
]);

/** The env options that take a value: GNU env's (`env.c` shortopts
 *  `a:C:S:u:` and its required-argument long options) and BSD's `-P`. */
export const ENV_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-a",
  "--argv0",
  "-u",
  "--unset",
  "-S",
  "--split-string",
  "-C",
  "--chdir",
  "--env0-from",
  "--quoting-style",
  "-P",
]);

/** The env options the previous release read as taking a value. Where its
 *  reading finds another command than `ENV_VALUE_OPTIONS` does, the walk
 *  judges both. */
export const PREVIOUS_ENV_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-u",
  "--unset",
  "-S",
  "--split-string",
  "-C",
  "--chdir",
  "-P",
]);

/** Wrappers that read a lone `-` as an option ending their options: env's
 *  `-` means `-i`, and the command (after any assignments) follows it. */
export const LONE_DASH_OPTION_WRAPPERS: ReadonlySet<string> = new Set(["env"]);

/** Short letters and long names. */
export interface JoiningOptions {
  readonly letters: string;
  readonly long: readonly string[];
}

/** The options with which a wrapper joins its words with spaces and gives them
 *  to a shell: sudo's shell modes (`parse_args.c`) and run0's (systemd's
 *  `exec-invoke.c`). */
export const JOINING_OPTIONS: Readonly<Record<string, JoiningOptions>> = {
  sudo: { letters: "is", long: ["--login", "--shell"] },
  run0: { letters: "i", long: ["--login", "--via-shell"] },
};

/**
 * Wrapper short options that consume the next token as their value. Only flags
 * documented to take an argument are listed; pure flags (sudo -S/-A, unshare
 * --mount/--pid/…, run0 --mkdir/--no-ask-password) are intentionally absent so
 * the real executable that follows them is not swallowed by mistake.
 */
export const VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  sudo: new Set([
    "-u",
    "--user",
    "-g",
    "--group",
    "-C",
    "-p",
    "--prompt",
    "-R",
    "-T",
    "-U",
    "-D",
    "--chdir",
    "-r",
    "-t",
  ]),
  doas: new Set(["-u", "--user", "-a"]),
  pkexec: new Set(["--user", "--session"]),
  env: ENV_VALUE_OPTIONS,
  nice: new Set(["-n", "--adjustment"]),
  time: new Set(["-o", "--output", "-f"]),
  ionice: new Set(["-c", "-n"]),
  setpriv: new Set([
    "--ruid",
    "--euid",
    "--rgid",
    "--egid",
    "--reuid",
    "--regid",
    "--inh-caps",
    "--bounding-set",
    "--ambient-caps",
    "--groups",
    "--securebits",
    "--pdeathsig",
    "--selinux-label",
    "--apparmor-profile",
  ]),
  command: new Set(),
  nohup: new Set(),
  // stdbuf's -i/-o/-e take the buffer TYPE either attached (`-oL`) or as the
  // next token; both forms skip exactly one value.
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  fakeroot: new Set(),
  setsid: new Set(),
  unshare: new Set([
    "--propagation",
    "--setgroups",
    "-R",
    "--root",
    "-w",
    "--wd",
    "-S",
    "--setuid",
    "-G",
    "--setgid",
    "--monotonic",
    "--boottime",
  ]),
  run0: new Set(["--unit", "--service", "--slice", "--setenv", "--chdir"]),
  // systemd-run mostly uses = forms (self-contained tokens); the flags listed
  // here also accept a separate value token that must not be mistaken for the
  // wrapped command.
  "systemd-run": new Set([
    "-p",
    "-E",
    "-H",
    "--host",
    "-M",
    "--property",
    "-u",
    "--unit",
    "--description",
    "--slice",
    "--uid",
    "--gid",
    "--nice",
    "--expand-environment",
    "--service-type",
    "--working-directory",
    "--setenv",
    "--machine",
    "--job-mode",
    "--on-active",
    "--on-boot",
    "--on-startup",
    "--on-calendar",
    "--on-unit-active",
    "--on-unit-inactive",
    "--timer-property",
    "--path-property",
    "--socket-property",
  ]),
  // strace/ltrace: -o/-e/-s take a separate value; their long forms are
  // = only. Tracing without a command (`strace -p PID`) has nothing to peel
  // after the PID is consumed.
  strace: new Set(["-o", "-e", "-s", "-a", "-b", "-p", "-u"]),
  ltrace: new Set(["-o", "-e", "-s", "-a", "-l", "-u"]),
  // xargs value-taking options with a separate argument: without these the
  // generic peel would mistake the option's argument for the command. Pure
  // flags (-0, -r, -t, …) stay absent, as do options with optional arguments
  // (-e, -l, --replace), where skipping a following token could swallow the
  // real executable instead.
  xargs: new Set([
    "-I",
    "-a",
    "-d",
    "-E",
    "-n",
    "-P",
    "-s",
    "-L",
    "--arg-file",
    "--delimiter",
    "--max-args",
    "--max-chars",
    "--max-procs",
    "--max-lines",
    "--process-slot-var",
  ]),
  // timeout value options; the DURATION operand itself is skipped by dedicated
  // handling in `timeoutCommandIndex()` (shell-wrapper-options.ts), not by the
  // generic loop.
  timeout: new Set(["-k", "-s", "--kill-after", "--signal"]),
  exec: new Set(["-a"]),
};

export const SHELL_BINARIES = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "mksh",
  "fish",
]);
export const SU_BINARIES = new Set(["su", "runuser", "super"]);

/** The shells whose stdin script is judged: `SHELL_BINARIES` but `fish`,
 *  whose options are its own. */
export const STDIN_SCRIPT_SHELLS: ReadonlySet<string> = new Set(
  [...SHELL_BINARIES].filter((name) => name !== "fish"),
);

/** Long options of those shells that take the next word as their value. */
export const SHELL_LONG_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "--rcfile",
  "--init-file",
]);

/** Long options after which a shell runs nothing. */
export const SHELL_NO_RUN_LONG_OPTIONS: ReadonlySet<string> = new Set([
  "--version",
  "--help",
]);

export const SHELL_KEYWORDS = new Set([
  "{",
  "}",
  "(",
  ")",
  "then",
  "else",
  "do",
  "elif",
  "!",
  "if",
  "while",
  "until",
  "coproc",
]);
