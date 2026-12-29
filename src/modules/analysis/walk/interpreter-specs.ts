// Per-runtime interpreter specs: the subcommands that take a file operand or
// never do, and the options that consume a value, never do, or make the
// executed file undeterminable.

// Bun subcommands whose operand names a package or workspace, never a local
// script file. `run` is absent: it accepts a direct file target and is handled
// by the interpreter spec below.
const BUN_SUBCOMMANDS = new Set([
  "add",
  "build",
  "create",
  "install",
  "link",
  "pm",
  "publish",
  "remove",
  "test",
  "unlink",
  "update",
  "x",
]);

export interface ShortOptionGrammar {
  // Letters that stop the option search without a script operand: inline
  // code and modules. A letter may also be in takesValue, so readers that
  // keep looking past the option still skip its value.
  ends: string;
  // Letters whose value is the rest of the option word, or the next word when
  // the rest is empty.
  takesValue: string;
  // Letters whose value is only the rest of the option word.
  takesRest: string;
  // Value-taking letters whose value names the folder for the script.
  folders?: string;
}

export interface InterpreterSpec {
  // Subcommands whose first non-option operand executes a local file.
  fileTargetSubcommands?: ReadonlySet<string>;
  // Options that consume the next token as their value; the value is never
  // the script target.
  valueOptions?: ReadonlySet<string>;
  // Tokens that the shared value options consume for other interpreters but this
  // runtime treats as non-consuming flags (their value syntax is `=`, or they
  // are repeated permission shorts).
  noConsumeOptions?: ReadonlySet<string>;
  // Options after which the executed file cannot be determined reliably;
  // gathering nothing beats attaching the wrong file.
  bailOptions?: ReadonlySet<string>;
  // Subcommands whose operand is never a local file.
  nonFileSubcommands?: ReadonlySet<string>;
  // A subcommand-less invocation still executes a file operand: require the
  // path-like shape so unrecognized subcommands gather nothing.
  directRequiresPathLike?: boolean;
  // Options whose value is a file the runtime loads and runs before the
  // script (`node -r ./setup.js`).
  preloadOptions?: ReadonlySet<string>;
  // Short-option words read letter by letter, such as `python3 -IX dev`.
  shortOptions?: ShortOptionGrammar;
  // Long options that take the next word when written without `=`.
  longValueOptions?: ReadonlySet<string>;
  // A POSIX-style shell: short flags cluster (`-eo pipefail`), `+` spells an
  // option off, and `-o`/`-O` take the next token as a value.
  shellOptions?: true;
  // `--test` runs node's test runner over the operands (`tsx` passes it on).
  testRunner?: true;
}

// Deno permission shorts and require-equals flags never consume the next
// token even though other runtimes use the same spellings with a value.
const DENO_NO_CONSUME = new Set(["-r", "-W", "-I"]);

// Node flags that consume the next token when written without `=`; tsx
// forwards every flag it does not own, so tsx inherits the same table.
const NODE_VALUE_OPTIONS = new Set([
  "-C",
  "--conditions",
  "--env-file",
  "--env-file-if-exists",
  "--experimental-loader",
  "--test-reporter-destination",
  "--test-reporter",
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard",
  "--input-type",
  "--inspect-port",
  "--inspect-publish-uid",
  "--diagnostic-dir",
  "--snapshot-blob",
  "--icu-data-dir",
  "--openssl-config",
  "--redirect-warnings",
  "--heapsnapshot-signal",
  "--title",
  "--allow-fs-read",
  "--allow-fs-write",
  "--disable-warning",
  "--max-old-space-size",
  "--stack-size",
  "--report-dir",
  "--report-filename",
  "--watch-path",
  "--unhandled-rejections",
  "--dns-result-order",
  "--trace-event-categories",
  "--test-global-setup",
  "--test-coverage-include",
  "--test-coverage-exclude",
  "--test-rerun-failures",
]);

const NODE_PRELOAD_OPTIONS = new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "--test-global-setup",
]);

const SHELL_SPEC: InterpreterSpec = { shellOptions: true };

const PYTHON_SHORT_OPTIONS: ShortOptionGrammar = {
  ends: "cm",
  takesValue: "WXm",
  takesRest: "",
};

const PERL_SHORT_OPTIONS: ShortOptionGrammar = {
  ends: "eE",
  takesValue: "IMm",
  takesRest: "CdDFix",
};

const RUBY_SHORT_OPTIONS: ShortOptionGrammar = {
  ends: "e",
  takesValue: "IrECX",
  takesRest: "FiKTWx",
  folders: "CX",
};

const RUBY_LONG_VALUE_OPTIONS = new Set([
  "--encoding",
  "--external-encoding",
  "--internal-encoding",
  "--enable",
  "--disable",
]);

export const INTERPRETER_SPECS: Readonly<Record<string, InterpreterSpec>> = {
  bash: SHELL_SPEC,
  sh: SHELL_SPEC,
  zsh: SHELL_SPEC,
  dash: SHELL_SPEC,
  ksh: SHELL_SPEC,
  ash: SHELL_SPEC,
  node: {
    valueOptions: NODE_VALUE_OPTIONS,
    preloadOptions: NODE_PRELOAD_OPTIONS,
    testRunner: true,
  },
  bun: {
    fileTargetSubcommands: new Set(["run"]),
    valueOptions: new Set([
      "-F",
      "--filter",
      "--elide-lines",
      "--shell",
      "--env-file",
      "--preload",
      "--tsconfig-override",
    ]),
    preloadOptions: new Set(["-r", "--preload", "--require", "--import"]),
    bailOptions: new Set(["--cwd", "--config"]),
    nonFileSubcommands: BUN_SUBCOMMANDS,
  },
  deno: {
    fileTargetSubcommands: new Set(["run", "serve", "watch"]),
    valueOptions: new Set([
      "-c",
      "--config",
      "--import-map",
      "--importmap",
      "--conditions",
      "--location",
      "--cert",
      "--ext",
      "--seed",
      "-L",
      "--log-level",
      "--preload",
      "--minimum-dependency-age",
      "--min-dep-age",
      "--inspect-publish-uid",
      "--cpu-prof-dir",
      "--cpu-prof-name",
      "--cpu-prof-interval",
      "--lock",
      "--port",
      "--host",
    ]),
    preloadOptions: new Set(["--preload"]),
    noConsumeOptions: DENO_NO_CONSUME,
    directRequiresPathLike: true,
  },
  python: {
    shortOptions: PYTHON_SHORT_OPTIONS,
    longValueOptions: new Set(["--check-hash-based-pycs"]),
  },
  perl: {
    shortOptions: PERL_SHORT_OPTIONS,
  },
  ruby: {
    shortOptions: RUBY_SHORT_OPTIONS,
    longValueOptions: RUBY_LONG_VALUE_OPTIONS,
  },
  tsx: {
    fileTargetSubcommands: new Set(["watch"]),
    preloadOptions: NODE_PRELOAD_OPTIONS,
    testRunner: true,
    valueOptions: new Set([
      "--tsconfig",
      "--include",
      "--exclude",
      "--ignore",
      "--env-file",
      "--env-file-if-exists",
      "-C",
      "--conditions",
      "--watch-path",
      "--experimental-loader",
      ...NODE_VALUE_OPTIONS,
    ]),
  },
};
