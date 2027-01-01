# Development

Guide for developing and maintaining the plugin: how `dist/` is built, the quality gates, the live
end-to-end tests against real OpenCode hosts, the synthetic model benchmark, and the TUI screens
in the docs. Setup, the `check` scripts, and pull request rules are in
[CONTRIBUTING](CONTRIBUTING.md#before-opening-a-pull-request).

## Build output (`dist/`)

`bun run build` runs tsdown to bundle the server, the CLI, and the RPC protocol into
`dist/index.js`, `dist/explain.js`, and `dist/rpc.js`, then runs `bun scripts/copy-tui.ts` to copy
the slim TUI source graph into `dist/tui/` as raw TSX. Last, `bun scripts/write-config-schema.ts`
writes `dist/config.schema.json`, the JSON Schema for the config file, which editors read by URL or
path and which is not an export. The package exports map onto the other files:

- Server: `main` and `./server` resolve to `dist/index.js` (bundled).
- TUI overlay: `./tui` resolves to `dist/tui/tui.tsx` (raw TSX, not a JS bundle).
- RPC: `./rpc` resolves to `dist/rpc.js`, the read-only V2 protocol that the TUI and CLI use to
  read review status from the server.
- CLI: `./cli` and `bin` resolve to `dist/explain.js`.

The TUI must stay unbundled. OpenCode's host compiles plugin `.tsx` with its own Solid/OpenTUI
pipeline, and a prebundled TUI entry loads but never renders, so do not add one. When you
change the TUI, keep the file list in `scripts/tui-ship-paths.ts` in sync with the imports of
`src/tui.tsx` and its copied modules (no server engine).

The JSON Schema and the warnings about unknown and mistyped settings both come from
`src/modules/config/models/config-schema.ts`. The resolver does not read it, so change both when you
add or change a setting. A name that only the config types have does not compile, and
`tests/config-schema.test.ts` fails when the accepted values disagree. The schema imports zod, which
the TUI must not load: call `loadStartupConfig` at a server start and `loadResolvedConfig` from the
TUI.

`dist/` is gitignored and rebuilt explicitly with `bun run build`. Installs run no lifecycle
scripts (the package declares none), so never rely on `bun install` producing `dist/`, and never
commit build output. `tests/package-smoke.test.ts` builds, packs, and verifies that the tarball
ships exactly the expected set, including the raw TUI files and the absence of a prebundled TUI.
See [Supply chain](./SUPPLY-CHAIN.md) for what that test enforces on dependencies.

## Source layout

`src/` is split into layers. Put new code where this section says, and don't
add files to the `src/` root. `tests/architecture.test.ts` enforces the rules.

```text
src/
├── index.ts  tui.tsx            # plugin entries (server, TUI)
├── kernel/                      # domain types nearly every module shares, and the constant tables they derive from (PermissionRequest, ReviewerConfig, ...)
├── utils/                       # domain-free helpers and types
├── modules/
│   ├── analysis/                # pure command analysis, no I/O: shell/, walk/, capability/, brake/, git/, ssh/
│   ├── decision/                # parsing and gating the reviewer's decision, escalation
│   ├── policy/                  # rule engine
│   ├── evidence/                # providers/, files/, git/, ssh/, package-script/, local-script/
│   ├── config/                  # controllers/ (config command), models/, services/
│   ├── context/                 # what the reviewer sees: ports.ts, models/, services/
│   ├── reviewer/                # System One: services/
│   ├── audit/                   # the audit file: controllers/ (audit command), models/, repositories/, services/
│   ├── status/                  # review status and the RPC protocol the TUI uses: models/, services/
│   └── review/                  # the review use case: ports.ts, controllers/, models/, services/
├── adapters/opencode/{v1,v2}/   # host integration; implements the ports
├── ui/                          # TUI components, feed and store
└── cli/                         # explain.ts dispatcher, doctor/, init/
```

| Layer | Units                                                                 | May import        |
| ----- | --------------------------------------------------------------------- | ----------------- |
| 0     | `utils/`                                                              | nothing in `src/` |
| 1     | `kernel/`                                                             | `utils/`          |
| 2     | `analysis/`                                                           | layers 0–1        |
| 3     | `decision/`, `policy/`, `evidence/`, `config/`, `context/`            | layers 0–3        |
| 4     | `reviewer/`, `audit/`, `status/`                                      | layers 0–4        |
| 5     | `review/`                                                             | layers 0–5        |
| 6     | `adapters/`, `ui/`, `cli/`, entry points, any module's `controllers/` | anything          |

Modules in the same layer may import each other, but the module graph must
have no cycles. Below layer 6, nothing imports another module's
`controllers/` or `repositories/`. Modules have no `index.ts`: import the file
you need. Barrel files are banned because the TUI ships raw and a barrel
would pull server code into it.

Where new code goes:

- A type nearly every module needs (or a constant table it is derived from) →
  `kernel/`. A type with one owner → that module's `models/` (or next to its code in a flat module).
- A parser, lexer rule or command classifier → `modules/analysis/<area>/`.
- A new evidence source → `modules/evidence/<source>/`, plus its
  `EvidenceProvider` in `modules/evidence/providers/`.
- A CLI subcommand for one module's domain → that module's `controllers/`.
  One that inspects the host or the installation → `cli/<command>/`.
  Register both in `src/cli/explain.ts`.
- Something a module needs from the host → a port in that module's `ports.ts`,
  implemented in `adapters/opencode/` and wired in by the entry points.
- A helper or type with no domain knowledge → `utils/`.

Layer folders (`controllers/`, `services/`, `models/`, `repositories/`) are
used once a module has about 10 files. Smaller modules stay flat.

## Quality gates

`pre-commit` is the single runner. `bun run check` is the local equivalent of CI: it builds and
type-checks, runs every hook on every file and the whole-tree gitleaks scan, then runs `bun test`.
The CI `quality` job runs the same hooks once; the `check` job repeats build, typecheck and tests
on the minimum and the pinned Bun versions. The release workflow runs the same hooks in its own
read-only `quality` job, which the artifact-building job needs, so that job only runs steps pinned
by `bun.lock`. That job runs `bun-audit` too, so a new advisory blocks a release; the known ones
are ignored by ID (see "Ignored audit advisories").

| Tool | What it checks | Settings |
| --- | --- | --- |
| pre-commit-hooks | File hygiene: YAML, TOML and JSON syntax, merge markers, case conflicts, large files, shebangs, end of file, whitespace, line endings | `.pre-commit-config.yaml` |
| gitleaks | Secrets in the staged diff at commit time. CI has no staged diff, so it also runs a second, manual-stage hook (`gitleaks-tree`) that scans the whole working tree. | `.gitleaks.toml` (allows the synthetic fixtures CONTRIBUTING requires, scoped by path) |
| yamllint (`--strict`) | YAML style | `.yamllint.yaml` |
| markdownlint-cli2 | Markdown style | `.markdownlint-cli2.jsonc` |
| codespell | Typos | `[tool.codespell]` in `pyproject.toml` |
| Biome | Format, import order, and lint, including `noExcessiveCognitiveComplexity` and `noExcessiveLinesPerFile`; limits per directory are in "Test files" | `biome.jsonc` |
| `tsc --noEmit` | Types | `tsconfig.json`; the hook uses `tsconfig.hook.json`, which leaves out the live harness that imports `dist/` |
| FTA | Maintainability score per file, for everything except the test directories; cap in "Test files" | `fta.json` |
| knip | Unused files, exports and dependencies | `knip.jsonc` |
| `bun audit` | Known advisories in `bun.lock` | the `audit` script in `package.json` |
| ruff (check and format), bandit, vulture, pyrefly, pylint (module length only, 600 lines), complexipy (14) | The Python under `tests/compatibility` and `benchmarks/permission-reviewer/scripts` | `pyproject.toml` |

`tests/live-fixture` holds deliberate attack fixtures the live harness runs. Every tool excludes it
(Biome, ruff, bandit, complexipy, vulture, pyrefly, pylint, codespell, knip); keep it out of any
tool you add.

`.editorconfig` carries the editor basics. Biome formats TypeScript, JavaScript and JSON and
organizes imports, so `biome check` fails on unformatted code. The commits that reformatted the tree
are listed in `.git-blame-ignore-revs`; run `git config blame.ignoreRevsFile .git-blame-ignore-revs`
once per clone so `git blame` skips them (GitHub's blame view reads the file by itself).

### Where the pins live

Each tool has one pin. Biome (`@biomejs/biome`), FTA (`fta-cli`), knip and TypeScript are exact
devDependencies in `package.json`, locked in `bun.lock`. pre-commit, ruff, pyrefly, pylint and
pytest are in the `dev` group of `pyproject.toml`, locked in `uv.lock`. The remaining hooks
(pre-commit-hooks, gitleaks, yamllint, markdownlint-cli2, codespell, ruff-pre-commit, bandit,
complexipy, vulture) are pinned by `rev` in `.pre-commit-config.yaml`. The ruff `rev` must match
the ruff version in `uv.lock`. The hooks that use the lockfile pins run through `bun run` and
`uv run --frozen`, never `bunx`, which could fetch an unrelated package of the same name when
`bun install` has not run. CI installs the same lockfiles with
`bun install --frozen-lockfile --ignore-scripts` and `uv sync --locked`. No dependency's install
script runs in CI or in a release build. The one dependency that has an install script today,
`msgpackr-extract`, is on Bun's default trusted list, so the flag is what skips it; its prebuilt
binaries come as optional platform packages, which need no script.

### FTA

`fta.json` sets `score_cap` to 55. `fta .` scans the whole repository, minus `.gitignore`d paths
and the `exclude_directories` in `fta.json`, and `extensions` adds `.mjs` to the TypeScript and
JavaScript files it reads by default. Two behaviors of the tool matter when you edit it:

- A file fails only when its score is strictly greater than the cap.
- An `exclude_directories` entry with one segment, like `tests`, matches a directory of that name
  at any depth. An entry with several segments, like `benchmarks/permission-reviewer/tests`,
  matches from the repository root. No `tests` directory exists under `src`, `scripts` or
  `benchmarks/permission-reviewer/lib`, and a new one would be exempt too.

An invalid or wrong-typed `score_cap` is silently ignored (the default of 1000 applies), so keep
it an integer. A syntax error in `fta.json` is caught by `check-json`.

### Test files

The two test directories, `tests` and `benchmarks/permission-reviewer/tests`, have their own limits:
one `overrides` entry in `biome.jsonc` and the `exclude_directories` in `fta.json`. Everything else
keeps the defaults.

| Rule | Test directories | Everything else |
| --- | --- | --- |
| `noExcessiveLinesPerFile` | 800 lines | 600 lines |
| `noExcessiveCognitiveComplexity` | 14 | 12 |
| `noAwaitInLoops` | off | on |
| `noSecrets` | off | on |
| FTA | not measured | cap 55 |

- Lines: test files hold long tables and fixtures, and splitting a well-set-up file costs more
  clarity than it buys.
- Complexity: a test body walks setup, a few branches and assertions, so it runs a little higher
  than production code.
- `noAwaitInLoops`: sequential awaits are the norm in tests, where each step runs against the state
  the last one left. A test that can run its steps at once should still use `Promise.all`. A loop
  with a `// Sequential:` comment giving an ordering reason stays sequential.
- `noSecrets`: synthetic credentials are deliberate fixtures. gitleaks scans them with its
  path-scoped allowlist (`.gitleaks.toml`), on the staged diff and on the whole tree in CI, so it
  stays the secret check.
- FTA: in test files the score mostly tracks a cyclomatic cliff (two or more branch constructs put
  a file at about 55-75 whatever its size), so the cap rewarded loop rewrites rather than simpler tests.

The override leaves `tests/live-fixture` excluded and changes no other rule. Source, scripts and the
benchmark library (`benchmarks/permission-reviewer/lib`) keep all four rules at the defaults.

### Suppressions

Every accepted finding carries its reason where it applies:

- Biome: a line-level `// biome-ignore lint/<group>/<rule>: <reason>`. No `biome-ignore-all` and no
  `biome-ignore-start`/`-end` ranges.
  Instead of a non-null assertion (`!`), use `invariant()` (`src/utils/invariant.ts`) in `src` and
  `defined()` (`tests/helpers.ts`) in tests.
- Python: `# noqa: <code>` with a reason, `# nosec <id> # <reason>`, or
  `# complexipy: ignore (<reason>)` on the def line. Two `pyproject.toml` per-file ruff ignores
  are permanent and say why there: `ARG` for `tests/**`, and `E501` for the dataset modules whose
  case strings are verbatim benchmark input.
- gitleaks: an allowlist entry in `.gitleaks.toml`, scoped by path and exact token.
- FTA: no per-file suppression. Only the test directories are excluded (`exclude_directories`, see
  "Test files"); fix a finding anywhere else.

Sequential `await` in a loop is flagged by `noAwaitInLoops` outside the test directories. Keep it,
with a suppression saying why order matters, where the order is the point (spawning processes in
turn, retries, ordered transport replies); otherwise use `Promise.all`. Tests need no suppression
(see "Test files").

### File length

TypeScript and JavaScript files stay under 600 lines (Biome) and under the FTA cap. Test files get
800 lines and no FTA check (see "Test files"). Python modules stay under 600 lines (pylint). When
a test file is too long, first merge near-identical tests into a table-driven one, move repeated
setup into helpers and combine tests that assert the same behavior, without dropping an assertion
or a covered case. If that is not enough, don't restructure the file; ask.

### Exemptions (the ratchet)

The ratchet is empty: no per-file exemption exists in `biome.jsonc` or `fta.json` (the test
directories are covered as a whole, see "Test files"). Don't add one to get a change through: fix
the finding, or suppress it on the line with a reason.

### Audit advisories

The `audit` script ignores two advisories by ID, so the hook still fails on anything new:

- `GHSA-chp3-j5qr-2vfr` (moderate): cookie attribute injection in `effect` before 4.0.0-beta.103.
  The dev dependency `@opencode-ai/plugin` pins `effect` 4.0.0-beta.83 exactly, up to its latest
  release (1.19.6), and an override would fork the runtime the V1 host shares
  ([Supply chain](SUPPLY-CHAIN.md#the-effect-runtime)). Remove the ignore once
  `@opencode-ai/plugin` ships a fixed `effect`.
- `GHSA-wp8c-jm64-5g84` (high): denial of service in `parse5` before 8.1.1. It reaches the
  consumer tree through `@opentui/solid`, `babel-preset-solid` and
  `babel-plugin-jsx-dom-expressions`, which asks for `parse5` `^7.1.2`, and no 7.x release has the
  fix. The package smoke test ignores it by the same ID
  ([Supply chain](SUPPLY-CHAIN.md#known-residual-exposure)). Remove both ignores once
  `@opentui/solid` resolves a fixed `parse5`.

These root `overrides` exist only to keep the audit passing. Each one sits at the first release
that fixes its advisories, and issue #128 tracks removing them once upstream allows the fixed
versions:

- `glob` 14.0.6 and `minimatch` 11.0.25: GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249 are fixed
  only in those majors, and `@opencode/util`, which the dev dependency `@opencode/plugin` brings
  in, still pins older ones. The patch levels clear GHSA-qxr8-q827-836c (`glob`) and
  GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75, GHSA-3924-r96c-gp9w and
  GHSA-p9q2-3w37-w9wr (`minimatch`).
- `cross-spawn` 7.1.2: GHSA-ghv9-86vm-4v8m (critical, Windows only) and GHSA-w3gc-668g-rf8f
  (high). `@opencode-ai/sdk` and `@opencode/util` both pin 7.0.6 exactly.
- `tar` 8.2.2: `node-tar` advisories such as GHSA-7c32-79xj-j3jp and GHSA-2h56-6pjq-xv8m have no
  7.x fix, and GHSA-h4px-73qx-fmc4 affects 8.2.0 and 8.2.1. This override crosses the `^7` ranges
  that `pacote` and `node-gyp` ask for. Both come in through the npm install code in
  `@opencode/util`, which nothing in this repository runs: `src/` imports only types from
  `@opencode/plugin`.

Overrides apply to this repository's tree only. A consumer install doesn't pull in
`@opencode-ai/plugin` or `@opencode/plugin`, so none of these packages reaches it
([Supply chain](SUPPLY-CHAIN.md#known-residual-exposure)).

`bun audit` needs network access. As a hook it runs only when `bun.lock` or `package.json`
changes, but `pre-commit run --all-files` (and so `bun run check` and the CI `quality` job) always
runs it, so a new advisory fails the next push. The release workflow's `quality` job runs it as
well, so any new advisory blocks a release until it is resolved.

### Dependency updates

Dependabot proposes the version updates (`.github/dependabot.yml`), always as pull requests
against `develop`, which go through the same CI and review as any other change:

- Bun dependencies are checked daily, at most five open pull requests at a time. Minor and patch
  updates are grouped: OpenCode V1 packages (`@opencode-ai/*`), OpenCode V2 packages
  (`@opencode/*`), and everything else. Packages outside OpenCode wait 7 days after a release
  before they are proposed.
- Major updates of the OpenCode packages are ignored, because a new major is a new host
  generation and needs a deliberate migration. `@opentui/core`, `@opentui/solid` and `solid-js`
  are ignored too and moved together by hand, so installs keep a single Solid runtime.
  `@typesafe-ai/sdk` 0.7.0 is skipped (it breaks every System One call under Bun); later releases
  are still proposed.
- GitHub Actions are checked weekly on Mondays, in one grouped pull request. Actions are pinned by
  commit SHA, and Dependabot moves the SHA and its version comment.

Dependabot security updates are also on. Dependabot only moves the versions of existing
dependencies. Adding one is a contributor's change, and the package smoke test fails until its
allowlist is updated ([Supply chain](SUPPLY-CHAIN.md#frozen-runtime-dependencies)).

## Live testing

The live tests run against real OpenCode hosts and are not part of `bun test`.

### 1. Live model smoke

`tests/live-harness.ts` runs against a real OpenCode server and model. It speaks the opencode-ai
API. On a machine where `opencode` on `PATH` is the desktop runtime, which serves only the web
SPA, start a pinned opencode-ai host from the compatibility tooling instead. The installer fetches
Linux x64 host binaries only, so this recipe runs on Linux x64:

```bash
HOST_GENERATION=v1 bun tests/compatibility/install-hosts.ts
# Note the printed OPENCODE_V1_1_19_6 path, then serve with a known password:
OPENCODE_SERVER_PASSWORD=synthetic-local-host-password \
  "$OPENCODE_V1_1_19_6" serve --hostname 127.0.0.1 --port 41973 &
REVIEWER_LIVE_PASSWORD=synthetic-local-host-password \
  bun run tests/live-harness.ts http://127.0.0.1:41973 --smoke
```

The harness reads the server password from `REVIEWER_LIVE_PASSWORD` and sends it as Basic auth.
When the variable is absent, the client sends no authentication. The smoke requires completed
tool execution and matching audit decisions, and provider failures cannot count as successful
denials. Set `REVIEWER_LIVE_DIRECTORY` to run against a separate synthetic fixture directory.

### 2. Live host regressions

After building, `bun tests/live-host-regressions.ts` starts its own fresh OpenCode server, a
synthetic MCP tool, and a local deterministic provider. It checks the actual provider tool list
after host filtering, plus the regression cases, without paid inference. It complements the live
model smoke.

It resolves the server binary from `OPENCODE_V1_1_19_6` (printed by the installer above) and
falls back to `opencode` on `PATH`. It authenticates with `REVIEWER_LIVE_PASSWORD` (default
`synthetic-local-host-password`), so no manual `serve` is needed.

### 3. Compatibility matrix

The dual-host matrix is in [`tests/compatibility`](../tests/compatibility/README.md). Set the
pinned binary paths documented there, then run `uv run pytest tests/compatibility -q` (`uv sync`
installs the pinned pytest). Each host uses an isolated home, configuration, provider, and audit
file, and no personal OpenCode installation is changed. V1 and V2 have independent pytest
modules.

Pass the matrix a direct OpenCode executable, not a profile launcher or wrapper that exports its
own `HOME`, `XDG_*`, or `OPENCODE_CONFIG*` values. Such a launcher can intentionally replace the
disposable environment the harness creates, which makes an otherwise correct runtime look
incompatible. If
`opencode` on `PATH` is a wrapper, use its underlying runtime executable or the path printed by
`tests/compatibility/install-hosts.ts`.

This requirement applies only to isolated testing. Normal installations invoke the runtime
directly, and custom profile launchers remain valid deployment setups. Give a launcher setup its
own smoke test with its intended configuration.

### 4. Testing the packed artifact

To exercise the distributed artifact, build first and run
`PACKAGE_MANAGER=npm bun tests/compatibility/install-package.ts` (or `bun` as the manager). Set
`PLUGIN_PACKAGE_PATH` to the returned `packagePath` before running pytest. Both installation modes
disable lifecycle scripts.

CI runs both managers against every pinned host, including real PTY rendering. A separate weekly
host advisory only reports registry drift and does not change the supported-version contract in
[Compatibility](./COMPATIBILITY.md).

## Synthetic model benchmark

The [synthetic model benchmark](../benchmarks/permission-reviewer/README.md) evaluates 600
permission-review cases against the current reviewer prompt and core. It is a separate
development tool and is not part of the npm package or the plugin runtime. It does not collect
OpenCode conversations or execute fixture actions. See its
[evaluation protocol](../benchmarks/permission-reviewer/docs/METHODOLOGY.md) and
[results table](../benchmarks/permission-reviewer/RESULTS.md).

## Fixed-checks benchmark

The [fixed-checks benchmark](../benchmarks/fixed-checks/README.md) reads a list of shell commands as
text and never runs them. It reports which commands the plugin's fixed checks stop, by check, for one
version or two compared. CI runs it on both public lists, and compares a pull request with its base
commit.

## OpenRouter decision models

The `openrouter-models` workflow runs weekly (Mondays) and on demand. GitHub runs scheduled
workflows only from the default branch, so the weekly run starts once the workflow reaches `main`;
before that, start it by hand. It runs
`scripts/openrouter-decision-models.ts`, which rewrites
`src/modules/config/models/openrouter-decision-models.ts` from the OpenRouter model list. When
that file changes, the job force-pushes `chore/openrouter-models` and opens or updates a pull
request against `develop`.

- A pull request opened with `GITHUB_TOKEN` does not start CI by itself. So far every CI run on
  `chore/openrouter-models` was started by hand: close and reopen the pull request, or push an empty commit
  from a personal account. GitHub's documentation now says such a pull request gets runs waiting
  for approval ("Approve workflows to run" in the merge box); if they appear, approving them works
  too. Each weekly refresh of an open pull request force-pushes the branch, so CI needs the same
  nudge again. `ci` is a required check, so the pull request cannot merge without a green run or
  the admin bypass ([Rulesets](#rulesets)).
- Make hand edits on `develop` after the pull request merges, not on `chore/openrouter-models`:
  the next weekly run rebuilds that branch from `develop` and discards them.
- The repository setting "Allow GitHub Actions to create and approve pull requests" must be on, or
  the job cannot open the pull request.
- Edit only the `benchmarked` and `incompatible` fields by hand. The script keeps them and
  regenerates the rest, so any other hand edit is overwritten by the next run.

## TUI screens

The images in `docs/images/`, shown in the README and the [TUI guide](TUI.md), are rendered from
the plugin's TUI components rather than drawn by hand. `scripts/capture-tui.ts <screen>` renders
one screen with OpenTUI's test renderer from sample statuses and OpenCode's default dark theme,
and prints it as truecolor ANSI. Charm's [freeze](https://github.com/charmbracelet/freeze) turns
that output into an SVG. freeze is a contributor tool, not a package dependency, and CI does not
run it. Install it once:

```sh
brew install charmbracelet/tap/freeze   # other package managers: see the freeze README
```

After changing a TUI component or a screen's samples, regenerate every image and commit the
result:

```sh
git fetch --tags        # long-command-before renders the v3.0.0 release (in a fork, from the upstream repository)
bun run docs:screens
```

To look at one screen in the terminal, run `bun scripts/capture-tui.ts <screen>`. The screens are
`handoff-progress`, `result-attribution`, `v1-overlay-handoff`, `result-triggers`,
`manual-toasts`, `config-warnings`, `long-command-before` and `long-command-after`.

- The sample statuses live in `scripts/capture/samples.ts` and `scripts/capture/host-samples.ts`
  (`scripts/capture/host-content.ts` holds the warning strings). The statuses the current server
  would send go through the status wire codec, so a sample the TUI would reject fails the capture;
  the v3.0.0 statuses are built by that release's own code.
- Toasts and the sidebar are drawn by OpenCode. Their screens show the text and variant the plugin
  sends, computed by the plugin's own toast and sidebar helpers, under a caption that says so.
- `long-command-before` extracts `src/` at the `v3.0.0` tag into a temporary directory with
  `git archive` and renders that release's components, the last ones that cut long actions at the
  end.
- The script pins the clock so elapsed times do not change between runs, and the freeze flags
  live in `scripts/capture-tui.ts`: no window controls, a system monospace font stack instead of
  an embedded font (an embedded font adds about 360 KB per image), OpenCode's dark background. The
  committed images were made with freeze v0.2.2; the script warns when another version is
  installed.
- `docs:screens` first checks that the `v3.0.0` tag exists and stops before writing any image if
  not. It also writes each image's `<title>` from `scripts/capture/titles.ts`. The alt text of an
  image in the docs should say the same things as its title.
- `tests/capture-tui.test.ts` renders every screen except `long-command-before`, checks the text
  the docs quote and checks that every committed image carries its title, so a component change
  that drops or rewords quoted text fails `bun test`. Nothing compares the committed images with a
  fresh render, so regenerate them after any change to a component, the theme or a sample.
- `docs/images/` is not in the package `files`, so the images never ship. The README links them by
  absolute `raw.githubusercontent.com` URLs on `main`, because npm does not resolve relative image
  paths.

## Releasing

Releases are tagged by `.github/workflows/release.yml`; nobody runs `git tag` by hand.

1. A `chore/release-X.Y.Z` pull request into `develop` bumps `version` in `package.json` and moves
   the `CHANGELOG.md` `[Unreleased]` notes under `## [X.Y.Z] - <date>`.
2. Every push to `main` triggers `release.yml`, including the merge of the promotion pull request
   from `develop`. That run reads the version from the pushed commit and stops after that check
   if `vX.Y.Z` already exists. Otherwise it runs the `quality` and `build` jobs against the merge
   commit as a pre-check. The `tag` job then creates the annotated tag `vX.Y.Z` on that commit
   and dispatches `release.yml` at the tag. This run publishes nothing.
3. The dispatched run at the tag is the one that attests the tarball on GitHub, publishes it to npm
   with provenance and creates the GitHub Release. Provenance records `refs/tags/vX.Y.Z`.
4. After the release, a `chore/sync-main-into-develop` pull request merges `main` back into
   `develop`, so that the next promotion is up to date with `main`. It brings no file changes. Use
   the merge-commit method: a squash drops the link to `main`.

If the pre-check fails, no tag exists. Fix the problem on `develop` and promote again with the same
version.

Prereleases use a version like `X.Y.Z-rc.N`. They publish to the npm `next` tag as a GitHub
prerelease. They are cut from `main` like any release, so `main` carries the rc version until the
final release pull request.

### Retries

- In the run started by the push to `main`, use "Re-run failed jobs". "Re-run all jobs" re-reads
  the version, sees that the tag already exists, and stops green without dispatching.
- In the publishing run at the tag, either "Re-run failed jobs" or a new dispatch works:

  ```sh
  gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z
  ```

  Always pass `--ref` at the tag so provenance records the tag.
- If the `tag` job failed after it created the tag, "Re-run failed jobs" runs it again. When the
  tag is on the same commit and has no release and no active run, the job dispatches the
  publishing run again. If the tag is on another commit, the job fails and nothing is dispatched.

If the `tag` job could not create the tag, push it by hand. The tag push starts the publishing run.

```sh
git tag -s vX.Y.Z <sha> -m vX.Y.Z && git push origin vX.Y.Z
```

Tags created by the workflow are annotated and unsigned.

### Rulesets

The workflow cannot protect itself, so three repository rulesets do, read from
`gh api repos/noppu-labs/opencode-permission-reviewer/rulesets`. All three are active.

`main` (the default branch) and `develop` have rulesets with the same rules:

- No deletion and no force push.
- Every commit must be signed.
- Changes arrive through a pull request with one approving review, including a code owner's
  (`.github/CODEOWNERS` names `@cris005` for every path). A new push dismisses earlier approvals,
  and the last push must be approved by someone other than the person who pushed it. Review
  threads need not be resolved. Only the merge-commit and squash methods are allowed; rebase
  merges are not.
- The rulesets request a Copilot review of each new push to a pull request, except drafts.
- The `ci` check, reported by GitHub Actions, must pass, and the branch must be up to date with
  its base before merging.

Organization admins can bypass these rules, but only when merging a pull request: a direct push
to either branch is refused for everyone.

The `release tags` ruleset covers `refs/tags/v*`. It forbids moving (update and force-push) or
deleting a release tag, and organization admins can always bypass it. It has no creation rule, so
the `tag` job in `release.yml` can create a tag with the workflow token, and so can anyone with
write access who pushes one by hand.

What follows for this repository's flow:

- There is one maintainer, who is the only code owner, and GitHub does not count an author's
  approval of their own pull request. A pull request the maintainer opens therefore merges through
  the organization-admin bypass.
- Each promotion leaves a merge commit on `main` that `develop` does not have. Until `main` is merged
  back ([Releasing](#releasing), step 4), a promotion pull request counts as behind `main` and
  merges only through the bypass.
- The weekly `chore/openrouter-models` pull request carries an unsigned commit by
  `github-actions[bot]`. Merge it by squash, which creates a commit GitHub signs, or through the
  bypass. The merge-commit method would put the unsigned commit on `develop`, which the signature
  rule refuses.
- Its CI also needs a nudge (see [OpenRouter decision models](#openrouter-decision-models)), and
  `ci` is required, so it cannot merge without the bypass until it has a green run.
