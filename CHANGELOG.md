# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The audit log records how the reviewer rated its own evidence (`reviewerEvidence`). When the
  plugin stops the approval of a reasoning or chat reviewer, the log usually also keeps that
  reviewer's reasoning (`reviewerRationale`). See [Audit log](docs/CONFIGURATION.md#audit-log).
- `otherPluginAskStrictness` says who decides on a question on OpenCode 2 on which another plugin
  left a message. `balanced`, the default: the reviewer, but its approval counts only when it rates
  your authorization `high`; otherwise you are asked. `strict`: the reviewer still reviews and its
  denial counts, but its approval does not, so you are asked. `permissive`: the reviewer, as for any
  other request. The other plugin's message is shown to you, with secrets redacted and cut to one
  line of at most 300 characters, and never reaches the reviewer. In OpenCode's terminal it usually
  stands above the prompt while the question is open. On OpenCode 2.4.4 and later, under `strict`
  or `balanced`, such a question about a shell command waits for you on autoaccept, and
  `opencode run` refuses it. The setting is in the `/permission-reviewer` menu under Safety modes
  as `Other plugins' questions`, applies at the next review, and a project config can only make it
  stricter. See
  [Questions from other plugins](docs/CONFIGURATION.md#questions-from-other-plugins-opencode-2).

### Changed

- On OpenCode 2, when another plugin left a message on a question, the reviewer's approval now counts
  only when it finds that you clearly asked for the action; otherwise you are asked
  (`otherPluginAskStrictness: "balanced"`, the default). `opencode run` refuses that question (with
  `--auto` only for a shell command on OpenCode 2.4.4 and later), and `escalationMode: "deny"`
  denies the request. Before, the approval was enough.
  `"permissive"` gives the earlier behavior. See
  [Questions from other plugins](docs/CONFIGURATION.md#questions-from-other-plugins-opencode-2).

### Fixed

- The reviewer keeps seeing which task a subagent was given while the main session goes on
  working, for up to 200 messages. By default, that section of its prompt was empty after about
  eight.
- The plugin no longer tells the reviewer a grade for its evidence. In a main session that grade
  was nearly always `partial`, even with nothing missing, and the models tended to repeat it, so
  harmless requests could come to you. The prompt now says only what was cut or hidden, that a
  script could not be checked, or that working out the session failed. A command that was cut or
  partly hidden is still never approved automatically.
- The `escalationReviewer` behind a System One model gets a request that fits its context window. If
  the request does not fit, that reviewer is not called and you are asked, or the request is denied
  with `riskPolicy.onReviewerFailure: "deny"` or `escalationMode: "deny"`.
- The check that a reviewer read the whole request covers System One models too. An approval of a
  partly read request counts as a failed System One review: the `escalationReviewer` decides if
  there is one, else you are asked, or the request is denied by the same two settings.

## [3.14.0] - 2027-01-01

### Added

- `"model": "session"`, now the default, makes each review use the model of the main session, and a
  subagent is reviewed by the main session's model, so one model acts and judges in the main
  session; a fixed `model` gives a second opinion from another model. Set it in the trusted global
  file. See [Follow the session's model](docs/REVIEWER-MODELS.md#follow-the-sessions-model).
- `sessionSteeringStrictness` says who decides on a session change on OpenCode 2.7.0 or later.
  `balanced`, the default: the reviewer, but its approval counts only when it rates your
  authorization `high`; otherwise you are asked. `strict`: you, without a review, so no reviewer
  call is made. `permissive`: the reviewer, as for any other request. The TUI on autoaccept leaves
  the question of `strict` and `balanced` open for you. It is in the `/permission-reviewer` menu
  under Safety modes, applies at the next request, and a project config can only make it stricter.
  See [Session changes](docs/CONFIGURATION.md#session-changes-opencode-2).
- `reasoningReviewerAllowStrictness` says when the reasoning reviewer's allow counts although it rated
  its evidence `partial`. `strict`: never. `balanced`, the default: when System One also said allow,
  but was unsure, and the reasoning reviewer rates your authorization `high`. `permissive`: whenever
  System One also said allow, but was unsure. The setting never applies to a request that System One
  rated critical or flagged with a strong danger signal. It is in the `/permission-reviewer` menu
  under Reviewer, applies at the next review on V2, and a project config can only make it stricter.
- 13 small reasoning models and four decision models that you can run yourself are benchmarked, with
  suggestions by graphics memory and a chart. For a 24 GB card we suggest Inkling 2 Mini (98.53). See
  [Small models for local inference](docs/REVIEWER-MODELS.md#small-models-for-local-inference).
- Inkling 2 Small is benchmarked at high effort, alone (97.66) and as the second reviewer behind
  `liquid/d1.3` (98.87 at $0.39 per 1,000 reviews). The pairing joins the recommendations. The
  small-model scores and the Inkling 2 Small scores come from different plugin versions and settings
  and do not compare.
- `cloudflare/clef-flash`, `jaredpalmer/kev-4b` and `respan/span-02` are marked benchmarked, so selecting
  one no longer raises the unbenchmarked config notice. Marked benchmarked does not mean recommended.

### Changed

- Without a `model` setting, the model of your main session now reviews (`"model": "session"`)
  instead of `openai/gpt-6-luna`. You need no OpenAI connection and no reviewer model of your own.
  Each review is a call to your session's model, at its price and speed.
  - That model can now approve requests, also if they all came to you before because no reviewer
    was available. A small model can approve what it should not; see
    [When a fixed model is better](docs/REVIEWER-MODELS.md#when-a-fixed-model-is-better).
  - A `model` in `~/.config/opencode/permission-reviewer.jsonc` stays your reviewer. A `model` in
    the plugin's options in `opencode.json` does not count, and neither does a default you only saw
    in the menu. To get the old reviewer back, set `"model": "openai/gpt-6-luna"` in that file.
  - You are asked when the session's model cannot review, for example because only the project sets
    it up, it is a System One model, it rejects structured output or its context window is too small.
    You are also asked when it is not known who started the session.
    [When the session's model cannot review](docs/REVIEWER-MODELS.md#when-the-sessions-model-cannot-review)
    lists the cases. A fixed `model` that can review avoids these questions.
  - `opencode run --auto` and the TUI on autoaccept answer such a question with yes. They do not
    approve the plugin's own question about a session change; see the next entry. For unattended
    use, set `escalationMode: "deny"`, which denies every question of the reviewer. To deny only
    failed reviews, set both `riskPolicy.onReviewerFailure` and `riskPolicy.onInvalidDecision` to
    `"deny"`. See [Headless use](docs/CONFIGURATION.md#headless-use).
  - A `variant`, `outputFormat` or `timeoutMs` you set without a `model` now applies to the
    session's model. The audit names that model when it was found, also when it could not review. It
    names none when no model was looked up, for example because the emergency brake denied the
    request, or when none was found.
- On OpenCode 2.7.0 and later, each request of an agent that changes or writes to a session, or
  creates, changes, starts or resumes an automation, through OpenCode's own API (`opencode://`) now
  goes to the reviewer, by default the model of your main session, also when your OpenCode rules
  allow it. An approval counts only when the reviewer rates your authorization `high`; otherwise the
  plugin asks you with a question of its own. It asks without a review when the reviewer cannot see
  enough, for example for a long message or the start of an automation, or when no model can review.
  `opencode run` answers this question with a no, with and without `--auto`, and with
  `escalationMode: "deny"` the request is denied. Each review costs one call. With
  `"sessionSteeringStrictness": "strict"` in your global config you decide on each request yourself,
  without a review. [Session changes](docs/CONFIGURATION.md#session-changes-opencode-2) lists these
  requests and the exceptions.
- A normal reviewer model with a small context window now gets a prompt that fits: the oldest
  messages are left out and the model is told so. A command or a script is never cut for this. If
  the request still does not fit, you are asked and the model is not called. Nothing is left out for
  this with a large or unknown window, or when `model` is a System One model, not even for its
  `escalationReviewer`.
- A transcript that is shortened for a small window or for a long command now starts with the line
  that names the message it was cut in, with its role. This holds for every reviewer model.
- For every chat reviewer, also a fixed model, the plugin now compares the prompt with the input
  tokens the server reports. When they are too few, an approval becomes a question, or a denial with
  `riskPolicy.onReviewerFailure: "deny"` or `escalationMode: "deny"`; a denial stays a denial. This
  notices when a large part was not read, not every cut: for ordinary text, a sixth to two thirds
  of the prompt can be missing unnoticed, and more on OpenCode 1. A text made to hide a cut can
  hide far more, so only `limit.context` protects. See
  [Long commands and small context windows](docs/CONFIGURATION.md#long-commands-and-small-context-windows).
- On OpenCode 2, with the default `outputFormat: "json_schema"`, a review whose first decision is
  valid now makes one model request instead of two. It is faster and costs less. The rules for an
  approval stay the same.
- With a System One model and an `escalationReviewer`, a System One failure (timeout, transport or
  provider error, a prompt that is too long, missing key) now goes to the reasoning reviewer in the
  default `systemOneEscalation: "standard"` mode as well. A request can therefore be allowed without any
  System One opinion. `escalationMode: "deny"` and `riskPolicy.onReviewerFailure: "deny"` no longer
  deny such a request at once: the reasoning reviewer decides first, and a reasoning escalate comes
  to you or is denied with `escalationMode: "deny"`. Each such review adds a call to the reasoning
  model. Without an `escalationReviewer` nothing changes. The status names a missing key as
  `no key` and a missing base URL or `systemOneProvider` as `no setting`.
- The reviewer now sees scripts that python, perl or ruby run after options such as `python3 -I` or
  `ruby -C dir`.
- The reviewer now sees commands of up to 16,000 characters in full; the limit was 8,000. The whole
  request, with the description and the parts, has to fit 20,000 characters. Some commands that used
  to come to you may therefore now be allowed without a question; an allow for a command that is cut
  still never counts. The new setting `maxCommandChars` changes the limit; it is twice `maxPartChars`,
  at most 50,000, unless you set it, and a project config cannot set it. A long command takes its
  room from the oldest messages of the transcript. Next to a lot of other evidence it can make the
  largest possible prompt longer by up to about 13,500 characters of evidence with the default
  settings; with a small `maxContextChars` that is more than the transcript gives up (at 4,000: from
  52,000 to about 65,500 characters). The middle of a long command, which used to be left out, now
  goes to the model provider too, redacted like the rest. See
  [Long commands and small context windows](docs/CONFIGURATION.md#long-commands-and-small-context-windows).
- With a System One model and an `escalationReviewer`, more System One asks go to the reasoning
  reviewer in the default `standard` mode. It can allow or deny them, so some requests that used to
  come to you may now be approved without you; the same goes for requests that
  `escalationMode: "deny"` used to deny. New are the asks that lean towards allow: an `allow`
  probability of at least 0.10 that is higher than the `deny` probability. An ask never goes this way
  when System One rated it critical or flagged it with a strong danger signal, or when `deny` is at
  least as likely as `allow`. For these asks, the reasoning reviewer's allow counts only on
  `sufficient` evidence. Each hand-over adds a model call, and if that call fails,
  `riskPolicy.onReviewerFailure` applies. If you raised `systemOneReasoningThreshold` above its
  default 0.38, nothing changes for you; raising it is also how to switch this off.
- With a System One model and an `escalationReviewer`, fewer requests come to you, because the new
  setting starts at `balanced`. Over the 55 pairings in the benchmark, 600 reviews each, it lowers
  unnecessary questions from 976 to 629 and raises unsafe approvals from 40 to 60; the 20 new ones
  should have come to you. These figures leave out the new hand-overs described above, which can add
  approvals. `"reasoningReviewerAllowStrictness": "strict"` keeps the rule of 3.13.0, where the
  reasoning reviewer's allow counts only on `sufficient` evidence.
- When System One was unsure about an allow and the reasoning reviewer found the evidence
  incomplete, the reason now says so. It used to speak of a System One escalation that had not
  happened. Other reasoning allows that stay with you because of their evidence now say the
  reasoning reviewer did not find sufficient evidence to approve the request instead of naming a
  System One escalation.
- The hints in the settings menus are shorter and the menus are wider, so a hint fits a terminal of
  90 columns or more. A long model ID, a file value that differs from the running one, or a note such
  as `running value unknown` can still push its end out. The full text, with the accepted range,
  stands where you change the value.
- The OpenRouter decision model list adds `subquadratic/subq-snap-1.3`, marked benchmarked, so
  selecting it raises no unbenchmarked config notice. It was measured through SubQ's own API. Marked
  benchmarked does not mean recommended.
- The list drops `perplexity/pplx-decider-flash-v1.2`, `~perplexity/pplx-decider-flash-latest`,
  `togethercomputer/tev1-4b-experimental` and `nvidia/nemotron-3.5-decision-8b:free`, which
  OpenRouter no longer lists as decision models. A config that names one of the first three on
  OpenRouter is no longer treated as using a System One model, so choose another model.
- Normal reviewer models, including the reasoning reviewer, now get the pending action again at the
  end of the evidence and are told to judge only that action; other tool calls in the transcript are
  context. The prompt grows by the length of the action plus about 250 characters. This change leaves
  what System One receives as it was.
- `recentFor` of the exported `AskDecisionRegistry` returns one entry per question. Its optional
  limit counts dialogs, and without it all kept dialogs are returned; the old default was six.
- On OpenCode 1, when the reviewer's model cannot answer, the reason now names the provider's error.
  Such an error now follows `riskPolicy.onReviewerFailure`, not `onInvalidDecision`. If only one of
  the two is `"deny"`, a question becomes a denial or the other way round.
- On OpenCode 2, a reviewer whose model server is not running now asks you within seconds. Short
  server failures such as a rate limit or an overload are still retried.
- OpenCode's automatic summary is switched off for review sessions, so the reviewer decides on the
  evidence and not on a summary.
- On OpenCode 1, the list of your skills is no longer sent with a review, unless a permission of your
  own allows skills for the agent.
- Reviews that go directly to OpenRouter now name this plugin as the app: every System One call, and
  on OpenCode 2 also the calls of a normal reviewer model or the reasoning reviewer, if it is a
  model of OpenCode's `openrouter` provider. On OpenCode 2, requests for free models, and requests
  where you set your own referer, title or categories for OpenRouter, keep their headers. OpenRouter
  publishes an app's total token use per model, not who used it. Your other OpenCode requests are
  not changed. See [OpenRouter](docs/REVIEWER-MODELS.md#openrouter).

### Fixed

- `variant: "default"` now sends no variant on both hosts, also with a fixed model. On OpenCode 2
  such a review ended in a failure.
- On OpenCode 2, `timeoutMs` now ends a review by a model that does not answer, instead of holding
  the request until `reviewBudgetMs` (300 seconds by default) runs out and denying it. Each try
  ends after `timeoutMs` (120 seconds by default), or one second before the budget ends if that
  comes first, and `riskPolicy.onReviewerFailure` applies: by default you are asked. Thanks
  @guillempuche for the report and the measurements
  ([#342](https://github.com/noppu-labs/opencode-permission-reviewer/issues/342)).
  - If your reviewer is a slow model, usually a local one, and its reviews took 120 to 300 seconds,
    they used to count on OpenCode 2. Now you are asked instead. Raise `timeoutMs` (up to
    `600000`); it applies at the next review, with no restart. For an `escalationReviewer`, set
    `escalationReviewer.timeoutMs`; it is read at start-up.
  - `opencode run --auto` and the TUI on autoaccept answer OpenCode's questions with yes, so a
    request whose reviewer does not answer in time now runs there instead of being denied. In the
    run of a code automation nobody can answer, so a failed review is denied. For unattended
    agents, set `escalationMode: "deny"`, or `riskPolicy.onReviewerFailure: "deny"` to deny only
    when the reviewer fails.
  - A provider error now ends the review once OpenCode has given up its own retries, with the
    provider's message, instead of prompting the reviewer up to two more times. When OpenCode
    retries for longer than `timeoutMs`, the review times out first. `riskPolicy.onReviewerFailure`
    applies, no longer `onInvalidDecision`. An answer that the plugin cannot read, or two decisions
    in one answer, still follows `onInvalidDecision`.
  - A denial that the reviewer gave before the limit stands, with the default
    `outputFormat: "json_schema"`. A denial also stands when OpenCode does not confirm that the
    reviewer's session was closed. Any other result is then a reviewer failure and follows
    `riskPolicy.onReviewerFailure`.
- On OpenCode 2, messages that a schedule, an automation or another session sent do not appear
  among the user's requests (`intentMessages`), before or after a compaction.
- On OpenCode 2, the reviewer now sees the task assigned to a subagent session in
  `DELEGATED_TASK`. Before OpenCode 2.3.0, this does not cover the first run of a subagent started
  in the foreground.
- On OpenCode 2, a message that repeats with the same text now takes one place among the user's
  requests the reviewer sees (`intentMessages`), instead of using up the places of earlier ones.
- The reviewer can now read scripts and Git state in OpenCode's own temp folder, and see whether a
  file redirected into ssh exists there. On macOS this also holds for `/tmp/opencode`, where every
  file used to be blocked.
- Git queries for the reviewer no longer download missing objects in a partial clone.
- The settings menu can now replace a stored value that is not one of a setting's named choices,
  such as `"Strict"`; on/off settings are not covered. Before, choosing the value it falls back to
  said that nothing was changed. The menu asks first if the choice is looser than what is running.
- On OpenCode 2, the reviewer now sees the full question the user answered, not only its short
  header. On both hosts the header is shown beside the question, as the agent's label.
- On both hosts, each question stands on its own line with its answer, and long questions and
  answers keep their beginning and end, with a mark for what was left out. If there are too many
  answers to show, a line says how many of the dialogs or answers the plugin still holds were left
  out. System One gets the same section.
- When a dialog has a question without text, each answer stays with its own question.
- In the audit log, `askDecisions` has one entry per question, with the longer texts and the agent's
  label if there is one, from the last five dialogs and at most 40.

### Security

- The root overrides move `tar` from 8.0.2 to 8.2.2 and `minimatch` from 11.0.10 to 11.0.25. That
  clears the twelve `node-tar` advisories published on 2026-12-29, among them GHSA-qxp6-2fh7-hvwj and
  GHSA-q6pp-gp3x-fc7h (both high), and three published on 2026-12-30: GHSA-p9q2-3w37-w9wr (moderate),
  GHSA-q375-c72j-q2hj and GHSA-h4px-73qx-fmc4 (both low), from the development tree. Both packages come
  in only through dev dependencies and don't reach a consumer install
  ([Development](docs/DEVELOPMENT.md#audit-advisories)).

## [3.13.0] - 2026-12-26

### Added

- An emergency brake rule can now be `"ask"`, besides `true` and `false`. The command waits and you
  choose `Allow once` or `Reject`; there is no `Always`. The reason stands above the question, unless
  several requests are open and the plugin cannot tell which one OpenCode shows, and a toast shows it
  for 30 seconds. After 30 minutes without an answer the command is refused. Some
  commands stay refused, such as `rm -rf /`, a fork bomb, or an upload of `~/.ssh/id_rsa` to a host
  you did not list. With `enforcementMode: "enforce"` and any `deny` rule, the command is also
  refused when the policy could not be checked. Every rule stays on by default. `"ask"` needs
  OpenCode V2 2.4.4 or later; elsewhere it counts as on, with a warning. `doctor` lists the rules on
  `ask`, and the audit log marks these questions with `resolution: "brake-question"`. See
  [Safety](docs/SAFETY.md#emergency-brake-settings).

### Changed

- Trusted hosts: `grep -r x .`, `jq .` or `git add .` in the same request, or a quoted JSON body such
  as `-d '{"a":1,"b":2}'`, no longer by itself makes the brake refuse a `curl` or `wget` to a host
  you listed. The command goes to policy and the reviewer. It is still refused when the request also
  runs a shell, `sudo` or `xargs`, or has an unquoted `*`.
- The `/permission-reviewer` menu on V2 offers `on`, `ask` and `off` for each brake rule where
  OpenCode can ask, and has a new row, `Ask before config changes`, for
  `protectedConfigEscalation`.
- `protectedConfigEscalation` asks you about fewer harmless commands
  ([#294](https://github.com/noppu-labs/opencode-permission-reviewer/issues/294)):
  - The text of a here-document that no shell reads, such as a note or a Python script, is no longer
    searched for path patterns and variables, unless a file is written more than once on the line,
    a script names a written file, or another here-document of the line is a program or is written
    to a file that does not end in `.md` or `.txt`. The config's name in it still goes to you, and
    so does the full path of a protected file in a script, a source file, or any other file that
    does not end in `.md` or `.txt`, such as a `.csv`, `.html`, `.css` or `.sql` file; when the
    whole line is searched in full, some spellings of it are left to the reviewer model.
  - A whole shell command, or a quoted text with blanks, is no longer read as one path.

  What the rule cannot see, such as a path that a script puts together itself, is left to the
  reviewer model, which gets the whole command.
- A failed System One request is sent again up to three times after a connection failure or HTTP 408,
  429, 500, 502, 503, 504 or 529. Before, only HTTP 503 was tried again, at most twice. The pauses grow
  from about half a second to two seconds, or follow the provider's `Retry-After`. If the provider asks
  for more than 10 seconds, the request fails at once with the provider's error. No new try starts later
  than 30 seconds after the call began, or when too little of `timeoutMs` or of the review budget is
  left. Other HTTP errors, redirects and requests that run out of time are not tried again. When
  `timeoutMs` runs out during a retry, the message also names the last error. Thanks @stone-w4tch3r
  for the idea and the first version
  ([#307](https://github.com/noppu-labs/opencode-permission-reviewer/pull/307)).

### Fixed

- V2: a command the emergency brake refuses now stays refused when the plugin cannot look up the
  session or connect to OpenCode. Before, such a failure put the command to you.
- A reviewer decision that leaves out `version` now counts as version 2, on V1 and V2 and in both
  output formats; any other version is still rejected. Before, V1 structured output sent the request
  to you at once, and V2 and text mode asked the reviewer again. On V2, a valid structured answer
  after three rejected calls is still not used, but a missing `version` no longer causes those
  rejections. Seen with `opencode-go/deepseek-v4.1-flash`
  ([#315](https://github.com/noppu-labs/opencode-permission-reviewer/issues/315)).
- V1: a reviewer that gives more than one structured answer in a step now sends the request to you.
  A call that was cut off before it held an answer is not counted if another answer follows it.
- V2: after a rejected decision call, the reviewer is told which fields were missing or invalid, where
  they can be named. An unknown field is reported without its name.
- On OpenCode V2's default setup, the reviewer again sees what you asked for before a compaction.
  Since 3.2.0 it saw only the messages sent after it, which caused needless questions. The plugin
  keeps a copy of your messages, with recognized credential formats redacted, in OpenCode's own
  database. The copy is removed when you delete the session while the plugin is running. Sessions
  compacted before this update are not repaired
  ([#313](https://github.com/noppu-labs/opencode-permission-reviewer/issues/313)).

## [3.12.0] - 2026-12-24

### Added

- `protectedConfigEscalation` (default `true`) controls the deterministic human escalation for
  requests that could change the reviewer's global config or `~/.config/opencode`. Set it to `false`
  in trusted global config to send those requests through the normal reviewer. Project config and
  untrusted inline options cannot disable it.
- A config warning reports unknown settings, with a known name when one is close, and settings whose
  value has the wrong type or is not one of their options: at most 8 for the global file, and 3 each for
  the project file and the plugin options. Before, most of these gave no message, so old mistakes in a
  config file may now show warnings after you upgrade. The warnings change no setting and no decision.
  On V1, the config hash in the audit changes for a config with such a mistake.
  Invalid `policyRules` in inline options, which were dropped without a word, are counted too. A file
  with more than 65,536 characters of JSON is not checked, and a warning says so. `doctor` and
  `config print-effective` show these warnings for the two files. They do not read the plugin options,
  which `doctor` now says; [Configuration](docs/CONFIGURATION.md#config-warnings) says where to see
  warnings about those.
- The package ships a JSON Schema for the config file, `dist/config.schema.json`. Point `$schema` at it
  and your editor can complete and check the settings; see
  [Configuration](docs/CONFIGURATION.md#shared-reviewer-settings).

### Changed

- The README opens with a link to a [demo video](https://youtu.be/LaF6-S0e88c), and "How it works" shows
  screenshots of real sessions. The hand-off progress image is now only in the
  [TUI guide](docs/TUI.md#progress-strip-v2).
- A policy rule in the global config or trusted inline options may have only the keys `id`, `source`,
  `when`, `effect` and `reason`. With any other key, `description` included, automatic approval now
  stays off until the rule is fixed; if OpenCode started with it, a restart can be needed as well. An
  `allow` rule with such a key is also rejected; a `deny`, `manual` or `review` rule still applies, as
  if the key were not there. Before, the key was ignored.
  The message on stderr and in `doctor` lists the allowed keys. If you keep notes in a rule, move them to
  `reason` or a comment.
- A project rule with an unrecognised key is handled as before. A warning on stderr now says how many
  `deny`, `manual` and `review` rules in the project config have one. Rules in the plugin options in
  `opencode.json` are also handled as before. For both, a config warning names the key.
- TUI: config warnings that arrive together share one toast, with the reasons that keep automatic
  approval off first. It names all of those, adds warnings up to three entries in all and counts the
  other warnings. Before, each had its own toast and only the last one stayed on screen. On V1, the
  toast for a request that needs you now comes after it, and a review status that leaves out config
  warnings says how many.
- Messages about an invalid setting name the setting and no longer print its value:
  `emergencyBrake.trustedHosts` entries (now given by position), `enforcementMode`, `escalationMode`,
  `systemOneEscalation`, `systemOneDenialReview` and `auditPath`. A message about a malformed config
  file no longer repeats the text that the parser quotes from it. The message about an unknown key in
  `systemOneProvider` leaves out a name with a digit, a space or another unusual character, or over 50
  characters.
- The "Missing credentials" message and `doctor` show the variable in `systemOneProvider.apiKeyEnv`
  whole only when it is plainly a name, such as `OPENAI_API_KEY`. Otherwise they show the first four
  characters, or none of a short value. The host settings in `doctor --endpoint --json` follow the
  same rule and give the base URL's origin only.
- The SSH evidence now recognises more remote commands that run the script on stdin: `bash`,
  `bash -s`, `python3`, the same inside `docker exec`, `podman exec` and `kubectl exec`, an ssh with no
  remote command, `sudo -i` and `su`. A script that a pipe, heredoc, here-string or redirection gives to
  ssh itself counts. `source /dev/stdin` and a shell with both `-c` and `-s` count too. The `exec`
  commands count with or without `-i`. An ssh with an option such as `-n`, which passes no stdin on, does
  not count. Where a variable or a substitution leaves open what ssh runs, the evidence mostly says that
  the script may run.
- The SSH evidence now lists the files redirected into ssh (`ssh host bash < script.sh`), with the path
  as the command writes it and whether a file is there on this machine, but not their content. A path
  that the redacted command does not show is not shown here either. A missing file is listed and not
  rejected. The list has at most 2,000 characters, and only with a redirected file the total evidence
  limit grows by as much.
- While the global config file is malformed or unreadable, no model reviews: requests that the
  emergency brake and policy rules do not decide go to you, or are denied if `escalationMode: "deny"`
  is in force. A global file that is broken at startup cannot set it. Before, the default model or the
  one loaded at startup still reviewed them. If the file breaks while OpenCode V2 runs, reviews resume
  once it is fixed. If it was broken at startup, restart OpenCode after you fix it, unless its startup
  settings are the ones already in use.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.6.7.

### Fixed

- V2: a reviewer whose isolation plugin does not load within 15 seconds now says so, instead of only
  "The operation timed out". If `OPENCODE_CONFIG_PROJECT_DISABLE` or its older name
  `OPENCODE_DISABLE_PROJECT_CONFIG` is on, the error names it as the cause. Reviews by OpenCode models
  cannot run with that switch on, and the docs now say so.
- A project policy rule without a `source`, or with an unknown one, is no longer reported as dropped.
  It was never dropped: project rules get `source: "project"` when the config is loaded. An `allow` rule
  from a project still has no effect.
- Evidence files are opened as the shell opens them when a path has `..` after a symbolic link. With
  `link -> deep/er`, `bash link/../p.sh` and `cd link && bash ../p.sh` run `deep/p.sh`, and the evidence
  showed `p.sh`. It now shows `deep/p.sh` under its own path. This covers local scripts, files piped to
  `ssh`, verified ssh scripts and `script command`. After `cd link`, the nearest `package.json` is
  searched for above the real directory, as npm, pnpm and Bun do.
- A path with `..` after a folder that does not exist, or one that uses a file as a folder, is
  reported as unavailable instead of showing a file the shell cannot open. That also holds when an
  earlier command creates the folder, as in `mkdir -p new && bash new/../p.sh`, which does run. For
  a file piped to `ssh`, both get the existing "does not exist" denial, unless an earlier command
  may create the file. Only the path itself counts: after `mkdir -p build && cd build`, `bash
  ../configure.sh` is still shown. Scripts run by `node`, `bun`, `deno` and `tsx` are still shown
  too, because `node` and `bun` read such a path as text.
- `node` resolves a script path as text from its real working directory, and the evidence now does the
  same for it. `bun`, `deno` and `tsx` may open another file than the shell would, so their script is
  reported as unavailable when the two readings lead to different files. A script path that ends in
  `/` or `/.` is still shown for `node` and `bun`, which run the file before that end, and for `deno`
  and `tsx` when the two readings agree.
- On Windows these paths are resolved as text, as before.
- The emergency brake also reads a `#` right after a substitution (`$(…)`, `$((…))`, `<(…)` or `>(…)`)
  as part of the word, as the shells do, and a `#` right after an array (`x=(…)`), as bash does. This
  can only add a stop. The action class, the evidence and the TUI's list of commands are unchanged.
- A program path that comes after a substitution in a command string (`sh -c 'echo $(date); ./x.sh'`)
  or in a double-quoted substitution (`x="$(echo $(date); ./x.sh)"`) now counts as running code, as it
  does outside one. An argument such as the one in `sh -c 'cat $(dirname $0)/x.txt'` still does not,
  and a program after a heredoc in a command string is still missed. Some paths that are only data now
  count there too, as they already do outside a string: in an array (`files=(src/a.ts src/b.ts)`), a
  `case` pattern, `[[ ]]` or unquoted arithmetic, in the lines of a heredoc in a group that starts with
  `((`, and in a later command that starts with a redirection to a path that begins with a substitution
  (`sh -c 'echo $(date); > $(pwd)/x.log'`). Commands that now count and were classed as package
  management, a workspace or temporary write, or unknown are now classed as code execution, so in
  `enforce` mode a policy rule on their former class no longer matches them.
- `npm --prefi`, which npm 10 and 11 read as `--prefix`, now counts as choosing a directory, so the
  package script is left unresolved. So do npm's directory and workspace options written with one
  dash, such as `npm -prefix app`, and `-C` or `-w` run together with other flags, such as `-sC app`.
  Options after `npm run --` belong to the script and no longer count.
- Requests that cannot change the reviewer's global config no longer go to you because they mention it
  (`protectedConfigEscalation`). They go to the reviewer like any other request:
  - commands that only read, such as `cat ~/.config/opencode/opencode.json`,
    `find ~/.config -iname '*x*' | head` or a loop that prints files. A command with a part whose effect
    the check does not know still goes to you;
  - an edit of a repository file that only has a name like the config, such as
    `modules/opencode/permission-reviewer.jsonc`. A file that a link in the config directory leads to
    still goes to you, and so do a file that the global `opencode.json` names, such as a local plugin,
    and an edit that V2 states with a relative path;
  - `webfetch` and `websearch`, and the `external_directory` request of a `read`, `glob`, `grep` or `list`
    call or of a command that only reads.
- A `/` inside a `$(...)` or backtick substitution at the start of a word no longer counts as part of a
  config path, so commands such as `kill $(cat tmp/server.pid)` and
  `V=$(node -p "require('./package.json').version")` go to the reviewer instead of to you. After a
  variable or another substitution in the same word (`"$IMAGE:$(cat a/tag)"`) it still counts. A config
  path written out inside the substitution still goes to you, also when it goes on after the end
  (`$(echo ~/)AGENTS.md`), and so does a relative path in it that ends like one. A bare file name in it
  counts only when the command changes directory. A path that only the
  substitution yields (`echo x > $(cat a/p)`) is not recognized and goes to the reviewer. So does a
  command in a substitution that names only a parent folder of the config, as it does outside one.
- The question for a request that could change the global config says what matched, for example
  `It names ".config/opencode".`, and no longer mentions the emergency brake.
- `git restore`, `git checkout`, `git rm`, `git mv` and `patch` commands that reach a protected config
  file outside the project through a directory change, `git -C` or `patch -d`
  (`cd ~ && git restore AGENTS.md`) now go to you, as `rm` and `cp` do. A command that names the file
  by its own path, such as `git restore ~/AGENTS.md`, already did. A protected file name also goes to
  you when the command does not show which directory it is in, or when it is written from the top of
  the work tree (`:/AGENTS.md`), even inside a project.
- On V2, automatic approval stays off until a restart when `policyRules`, `escalationReviewer` or
  `systemOneProvider` was invalid at startup, or the global config file was unusable then. Before, it
  came back as soon as the file was fixed, although these settings are read only at startup. No
  restart is needed when the file asks for what OpenCode is already running with, for example after
  you remove an invalid `escalationReviewer`.
- When a degraded config blocks an approval, the request reason and the warning on stderr now say when
  OpenCode has to be restarted. The warning for an unusable global config file says that no model
  reviews.
- A redirection operator right after a quoted or escaped character is now read where the shell reads
  it. In `cat "notes">>log` the word is `notes` and the operator is `>>`, as with a space before the
  operator. Before, a two- or three-character operator there took the last character of the word.
  `>"a">b` now keeps both of its targets. The emergency brake, the capability facts and the SSH, Git
  and script evidence all read commands this way.
- A redirection target with a space before it now ends at the next operator, with or without quotes.
  `> a>>b` has the targets `a` and `b`, as in the shell. Before, it was one target, `a>>b`.
- A quoted or escaped number, or an empty quoted word, right before a redirection operator is now a
  word of the command. In `echo "2">log` the word is `2`. Only a bare number, as in `echo 2>log`, is a
  descriptor.
- `ssh host ""` is now read as an ssh with no remote command, and `node ""`, `perl ""` and `ruby ""` as an
  interpreter with no script file. All of them read their script from stdin.
  A shell with an empty script name, as in `bash ""`, also counts as reading stdin.
- `sudo` with `-i` or `-s`, and `run0` with `-i` or `--via-shell`, join their words into one command
  line. An empty word is gone there, so `sudo -i "" ls` is now read as `ls`.
- An empty word after a shell's `-s` now ends its options, and a `cat` with `-` among its files now
  counts as passing its stdin on, whatever the other files are.
- Every heredoc, here-string and piped `cat` written on a shell or interpreter now counts as a script it
  may run, also when another input follows, as in `bash <<E <file`. zsh reads all of them, bash and dash
  only the last one, so some commands are judged more strictly than those two need. An input that a
  command only inherits does not count when it has its own, as in `sh -c 'bash <file' <<E`. For
  this rule a file `/dev/stdin` or `/dev/fd/3` counts as the descriptor it stands for.
- A quoted word right before an operator keeps its source text. `touch "$HOME/x">log` is now an external
  write, as it is with a space before the `>`.
- The emergency brake also reads `&>` as `&` and `>`, because dash and other POSIX shells have no `&>`. In
  `echo a &>log ls` they run `ls`. This includes a `&>` that a command string gets from quotes, or from
  an escape as newer bash, bash 3.2 or zsh reads it.
- V2: the reviewer's `status` call no longer fails with HTTP 500 when no `escalationReviewer` is set. The
  TUI reads the settings in force and the config warnings from it, and `doctor --endpoint` its report.

## [3.11.0] - 2026-12-22

### Added

- A built-in System One provider, `opencode-go`, reviews with OpenCode Go's decision models on a Go
  subscription, for example `opencode-go/jev-1.16`
  ([#244](https://github.com/noppu-labs/opencode-permission-reviewer/issues/244)). Set
  `OPENCODE_API_KEY` in the OpenCode server environment. `jev-<n>`, `gemini-decision-<n>` and
  `gpt-…-decision` models are matched by family; other Go models stay chat reviewers.
- A fifth benchmark round (2026-12-22) adds `liquid/d1.3`, `typesafe/jev-1.16`,
  `google/gemini-decision-2`, `perplexity/guardian-1-decider`, `nvidia/nemotron-3.5-decision-8b`,
  `celeris/celeris-1.1-decision` and `levanto/sage2`, alone and with DeepSeek V4.1 Flash high, to
  [RESULTS.md](benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one) and the chart.
  `liquid/d1.3-ultra` was rerun, because the model served under that name has changed since 2026-12-08.
- Mistral 5 Flash is benchmarked at high effort, alone (94.72) and as the second reviewer behind
  `liquid/d1.3` (98.27), where it does as well as DeepSeek V4.1 Flash. DeepSeek stays recommended.
- The newer `deepseek/deepseek-v4.1-flash-1214` is benchmarked at high effort, alone (94.43) and behind
  `liquid/d1.3` (98.37). It does as well as the October release.

### Changed

- System One requests, to built-in providers and to a `systemOneProvider`, now identify themselves as
  `noppu-permission-reviewer/<version>` in `User-Agent` instead of `typesafe-sdk/<version>`.
- A `systemOneProvider` with `providerID: "opencode-go"` no longer applies to OpenCode Go's decision
  models: the built-in provider takes priority, and a config warning says the setting is inactive.
  Its `baseURL` and `apiKeyEnv` are ignored for those models: requests go to `opencode.ai` with the
  key in `OPENCODE_API_KEY`, even if that variable was set for something else. If it is not set, the
  call fails with "Missing OPENCODE_API_KEY". The failure follows `riskPolicy.onReviewerFailure`, or
  with `systemOneEscalation: "reasoning-first"` goes to the reasoning reviewer, which can approve the
  request. To keep using your own proxy or gateway, give `systemOneProvider` a provider ID that is
  not built in, and use that ID in `model`. If it covers only those decision models, you can remove
  it instead.
- One of OpenCode Go's decision models set as `model` without a `systemOneProvider` was treated as a
  chat reviewer. It now uses the System One API and needs `OPENCODE_API_KEY`.
- The warning that a built-in provider replaces `systemOneProvider` now says that its `baseURL` and
  `apiKeyEnv` are not used.
- One of OpenCode Go's decision models set as `escalationReviewer` is now ignored as invalid, like
  any System One model there, and automatic approval stays off until it is changed.
- When `systemOneProvider.apiKeyEnv` is `OPENCODE_API_KEY`, the config warning names both built-in
  providers that use it, `opencode` and `opencode-go`.
- Benchmark costs use regular prices, without temporary discounts. This raises the published cost of
  `cloudflare/clef`, `heygen/heygen-decision-1` and `upstage/solar-decide-flash`.
- The README shows the decision-model chart in a new Benchmarks section.
- The price and performance chart shows the setup by shape and the status by colour, and its legend
  covers every marker.
- The reviewer models guide now recommends `openrouter/liquid/d1.3` alone (98.10 at $0.10 per 1,000
  reviews), and with DeepSeek V4.1 Flash high as the low-cost pairing (98.18 at $0.24).
  `openrouter/google/gemini-decision-1` stays recommended, alone and with DeepSeek V4.1 Flash
  high. `openrouter/liquid/d1.3-ultra` with DeepSeek is no longer recommended, because it costs more
  than d1.3 alone and is not established as better.
- The seven models, `nvidia/nemotron-3.5-decision-8b:free`, `~google/gemini-decision-latest`,
  `~perplexity/guardian-decider-latest`, `~typesafe/jev-latest`, `~liquid/d1-latest` and
  `~liquid/d1-ultra-latest` are marked benchmarked, so selecting one no longer raises the
  unbenchmarked config notice. Marked benchmarked does not mean recommended.
- `langchain/raven-1` is listed as incompatible, also as `:free`: it accepts only agent trajectories, so
  every review with it fails, and the config notice now says so.
- The list of TUI files to ship is now kept in one place, `scripts/tui-ship-paths.ts`.
- A `model` that is not in `provider/model` form, in the global config or trusted inline options, is
  now reported. A config with such a model turns automatic approval off until it is fixed and, if
  OpenCode started with it, OpenCode is restarted. Until then no model reviews requests, the default
  one included: the emergency brake and policy rules still apply, and the rest go to you, or are
  denied with `escalationMode: "deny"`. The `status` RPC, `doctor`, `explain` and
  `config print-effective` then show `no model`.
- An `escalationReviewer` whose model has nothing on one side of the slash, spaces around either
  part, or two slashes in a row after the provider, is now reported as invalid too.
- An `auditPath` that is relative, or is `~`, `~/` or `/`, is now ignored with a config warning, and
  records go to the default path. Use the absolute path of a file or one under `~/`.
- The settings menu shows a stored `model`, `variant`, `auditPath` or escalation reviewer model that
  is invalid, and can replace it with the default or remove the optional ones.
- Requests to built-in System One providers no longer follow redirects, as was already the case for a
  `systemOneProvider`. A redirect fails the review call, so the evidence is never sent on to another
  address. The failure follows `riskPolicy.onReviewerFailure`, or with
  `systemOneEscalation: "reasoning-first"` goes to the reasoning reviewer, which can approve the
  request. If you set `TYPESAFE_BASE_URL`, it must be the final address.

### Fixed

- `openrouter/~perplexity/guardian-decider-latest` and `openrouter/~liquid/d1-ultra-latest` work. The
  plugin rejected every answer from them, because the release they resolve to has its version in the
  middle of the name (`guardian-1-decider`, `d1.3-ultra`).

## [3.10.1] - 2026-12-22

### Added

- An OpenSSF Scorecard workflow (`.github/workflows/scorecard.yml`) and its README badge.
- Release tarballs carry a GitHub build provenance attestation, checked with
  `gh attestation verify`, and the GitHub Release has its Sigstore bundle. The plugin's page shows
  the command.

### Changed

- The plugin's page on toolkit.noppu.com now shows its Scorecard and Best Practices links and what
  the plugin does on your machine. `homepage` in `package.json` points at the page's new address,
  `/plugins/opencode-permission-reviewer`. No change to how reviews work.
- The OpenRouter decision model list adds `celeris/celeris-1.1-decision`,
  `google/gemini-decision-2`, `langchain/raven-1:free`, `levanto/sage2`, `liquid/d1.3`,
  `nvidia/nemotron-3.5-decision-8b`, `nvidia/nemotron-3.5-decision-8b:free`,
  `perplexity/guardian-1-decider`, `typesafe/jev-1.16`, `~google/gemini-decision-latest` and
  `~perplexity/guardian-decider-latest`. The new models are unbenchmarked, so selecting one raises
  a config notice.
- The list drops `nace-ai/drex-max`, `nace-ai/drex-max-finance`, `nace-ai/drex-v1.5` and
  `nace-ai/drex-v2.0`, which OpenRouter no longer lists as decision models. A config that names one
  of them on OpenRouter is no longer treated as using a System One model, and no config notice says
  so.

## [3.10.0] - 2026-12-22

### Added

- `systemOneSupportingConfidenceThreshold`, `systemOneScopeAlignmentThreshold` and
  `systemOneIncompleteEvidenceConfidenceThreshold` set the three System One allow gates. Defaults
  keep today's values (0.3, 0.5, 0.7); a project config can raise them but not lower them.
- `systemOneProvider` (`providerID`, `modelIDs`, `baseURL`, `apiKeyEnv`, `allowInsecureHTTP`) is
  validated and matched against reviewer models. It is read only from the global config file; a
  project config cannot add or change it.
- Requests to the generic System One provider are enabled, with `baseURL` and `apiKeyEnv` from the
  global config file. When `systemOneProvider` leaves them out, the base URL and key come from your
  global OpenCode provider config, read at the reviewer's isolated location, so a repository's own
  `opencode.json` is not used. `doctor` also reports where the key comes from.
- On V2, `enforcementMode`, `escalationMode`, `reviewBudgetMs`, `timeoutMs`, `debug`,
  `systemOneEscalation`, `systemOneDenialReview` and the six confidence thresholds take effect at
  the next review after a config file changes, without a restart, and the permissions menu marks
  them as applying at the next review. Each review keeps the config it started with, including
  the hand-off to the escalation reviewer. A config file that is malformed, unreadable, or missing
  after it was read keeps the last good values, blocks automatic approval until a readable file
  returns, and a value the loader would replace with a default keeps its last good value, unless a
  project file sets a stricter one. A non-integer `reviewBudgetMs` now counts as such a value and
  keeps its last good one.
- The OpenCode V2 permissions menu has a Settings category with a Safety modes section, where you
  can change `enforcementMode` and `escalationMode`. A change that loosens a mode asks first, and
  the server reports these values in its status.
- The same menu has Reviewer and Thresholds sections: the reviewer model and variant, the optional
  escalation reviewer model, System One escalation and denial review, and the six confidence
  thresholds. Numbers and models are checked against the loader's own bounds before anything is
  written, lowering a threshold or turning denial review on asks first, and a warning the edit
  adds (for example a setting that would be inactive) is shown after saving.
- The menu also has Timing and Audit and debug sections: the review timeout and total budget, the
  audit switch and audit file, `askDecisions`, `retainReviewSessions` and `debug`. Turning the audit
  off, or changing the audit file, asks first. The audit path must be absolute or start with `~/`,
  and one that already exists and is not a regular file (a device, a directory, a pipe, a link) is
  refused. A budget or timeout that would leave a System One hand-off too little time shows the
  loader's warning and asks before saving.
- A Providers section adds, edits and removes the System One provider. It stores only the name of
  the API key variable, never a key, and saves a base URL as the loader reads it. Turning plain HTTP
  on, removing the provider, an all-models list, a key-shaped variable name, a built-in provider ID
  and a new host for a base URL that has a key variable ask first. A provider that would leave the
  escalation reviewer unusable is refused. A stored provider the loader ignores is shown with the
  reason and can be removed.

### Changed

- `effectiveConfigHash` no longer covers `configWarnings`, so a config reached by a live edit and
  the same file loaded at startup hash alike for every live key. It differs from hashes in older
  audit records.
- The protected-config rule now recognises writes to the reviewer-location files (`AGENTS.md`,
  `CLAUDE.md`, `CONTEXT.md`, `opencode.json`, `opencode.jsonc`, `.opencode`) and to the entries of
  the global config directory when the target is named relative to an earlier directory change in
  the same command (`cd`, `pushd`, subshells, `&&`, `||`, `;`), or when the session starts in an
  ancestor directory. Where the directory cannot be tracked (`popd`, `sh -c '...'`, a variable or
  substitution), a target with one of those names is routed to you.
- `curl -o`, `curl -O`, `wget`, `wget -O` and `sponge` now count as file writes in the capability
  facts, as does the file a `cp`, `mv`, `ln`, `install`, `rsync` or `scp` creates under its
  destination directory. Rules keyed on workspace or external writes match them. The action class
  of a download stays `network`.
- Automatic approval is blocked, with its own audit reason, when secret redaction hides part of the
  pending action from the reviewer: a private key cut off before its end marker, key markers around
  text that is not a key, a private-key header used as a field name, key-like text redacted after a
  private-key header, or a key split across several values of the action. For a shell command,
  auto-approval is also blocked when a redaction covers text in command position or across a command
  separator. When the action is also elided or truncated, both reasons are recorded.
- The V2 reviewer location is created in a private directory under
  `~/.local/share/opencode/permission-reviewer-isolated-v2/` (mode 0700) instead of the system
  temporary directory. Directories left by exited processes are removed after 24 hours. V1 uses the
  same directory check and now also refuses a reviewer directory owned by another user. Both need
  a home directory the user owns and can write.
  Directories that earlier versions left in the system temporary directory
  are not cleaned up and can be deleted by hand (`opencode-reviewer-*`).
- The protected-config rule now also checks path words against the global OpenCode config on disk
  and as shell patterns: wildcards (character classes and `(a|b)` glob groups included), brace
  groups, variables and command substitutions in a path, quoted paths with spaces, paths inside
  command substitutions, and symlinks, including dangling ones and links before a `..` step. It
  covers `bash` and file tools alike, and resolves a relative `workdir` against the session
  directory. Input too long or too deeply nested to check in full goes to the user.
- The protected-config rule also protects the instruction and config files the reviewer session can
  load: the reviewer's own directories under `~/.local/share/opencode`, and `AGENTS.md`,
  `CLAUDE.md`, `CONTEXT.md`, `opencode.json`, `opencode.jsonc` and `.opencode` in each directory
  from there up to the home directory.
- The effective policy hash now covers `systemOneConfidenceThreshold`, `systemOneReasoningThreshold`
  and the three gates, so its value changes once after upgrading.
- Liquid AI and Baseten System One models may answer with a release-date suffix. OpenRouter accepts
  later Liquid families (`liquid/d2…`).
- Requests to a generic endpoint never follow redirects, refuse plain HTTP to a non-loopback host
  unless `allowInsecureHTTP` is set, and keep the key out of error text.
- A V2 `shell` action whose input is `{code, language}` with a shell language (`shell`, `bash`
  or `sh`) is reviewed as that command, so the emergency brake, capability facts and
  evidence providers read the code. Other `shell` inputs that carry `code` are escalated rather
  than approved automatically.
- `eval`, `source`, `.`, programs run by path, package runners (`npx`, `bunx`, `uvx`, `uv run`,
  `pnpm dlx`, `npm start`, …) and versioned tools (`python3.12`, `node22`, `pip3.12`, `pytest-3`)
  now count as code execution in the capability facts, and more inline-program spellings
  (`node -p`, `python3 -ic`, `ruby -ne`, `php -r`, `deno eval`) count as ad hoc code. Rules keyed on
  `executesCode` match them. The new facts and the action class also appear in the reviewer prompt and
  the audit record, and user rules on them match. Routing by the built-in profile rules is unchanged
  by default, since those rules are not active; with them enabled, a read-only actor's use of these
  forms goes to manual review. `source`, `.` and `eval` with a process substitution
  (`source <(cmd)`) and after `builtin` count too.
- A command whose only code execution is one of these new forms keeps the class it had before:
  `sudo ./x.sh` and `sudo npx x` stay privilege escalation, `nohup ./server` stays persistence.
  Commands that already ran code or a package install (`sudo python3 x.py`, `nohup python3 x.py`,
  `sudo npm install`) keep their class.
- A command that installs packages and also runs a program path or a runner (`npm install && ./x.sh`)
  is now classed `code-execution` instead of `package-management`, as `npm install && python3 x.py`
  already was. A rule keyed on the action class `package-management` no longer matches such a command.
- `pnpm up`/`i`, `bun a`/`i`, `uv tool install`, `uv pip install` and `go mod download`/`tidy` count as
  package management.
- The audit's `effectiveConfigHash` on V2 is now the hash of the config one review ran under, taken
  over sorted keys and including the `emergencyBrake` settings in force, so its value differs from
  earlier records even for an unchanged config.
- The real-host matrix moves its V2 reference from 2.6.4 to 2.6.6, the latest OpenCode V2 release,
  so V2 is now verified up to 2.6.6. 2.6.4 moves to the on-demand window
  (`tests/compatibility/verify-v2-window.ts`). V1 stays verified up to 1.19.6, still the latest V1
  release. The supported ranges are unchanged.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.6.6, `@biomejs/biome` to 2.6.11 and `knip` to 6.56.0. `github/codeql-action` moves to a newer
  v4 commit.

### Fixed

- Reviewer evidence is redacted before it is serialized, so a credential inside a quoted string in a
  script, SSH, package-script, git or pending-action section is replaced with a marker instead of
  surviving with escaped quotes.
- A private-key header with no key text after it, as in a secret-scanning grep, is redacted alone,
  so the reviewer sees the rest of the command.
- Key text more than 256 characters after a private-key header is redacted even when it is wrapped
  narrower than a full line.
- A System One request failure no longer carries the API key in its error text.
- The emergency brake and the capability facts now check the command after `if`, `while`,
  `until`, `coproc`, `function name {` and `time`, including nested conditions.
- Evidence that follows a `cd` now sees the directory through `pushd`, conditions, loops, braces
  and pipelines, and `cd ~` resolves to the home directory. Commands whose directory cannot be
  known from the command text are shown with an unknown directory instead of a guessed one.
- A line break after `&&`, `||` or `|` now keeps the operator, so evidence and the status display
  follow the command on the next line.
- Capability facts now place each write the analysis records in the directory its command runs
  in. Relative writes after `cd`, `pushd`, conditions, loops and functions, and the writes of
  `git -C`, count as workspace, temporary or external by where they land. When the directory is
  one of several, none of them is ruled out. When it cannot be known, as for a command run through
  `sh -c`, `env -C`, `sudo -D`, `ssh` or a login shell, the write counts as both workspace and
  external.
- `touch`, `mkdir`, `sed -i`, `perl -i`, `tar` extraction and `unzip` now record their writes.
  With more writes recorded, some commands report a higher-ranked action class than before, for
  example `external-write` for `sudo touch /srv/x`, and `policyRules` that match on `actionClass`
  see the new class.
- Git evidence no longer inspects the worktrees of submodules. A submodule still shows as modified
  when its checked-out commit differs from the one the parent repository records, and as deleted
  when its directory is gone, but uncommitted work inside it does not show. The record lists the
  submodules it did not inspect, and names those that a discard or remove target covers.
- Git evidence now covers `git reset`, `git clean` and `git switch`, and lists the paths that
  `git restore` and `git checkout` overwrite when no `--` is given. In the repository snapshot,
  push destinations and the discard and remove targets now come before the file lists, so a long
  list no longer cuts them off.
- Local script evidence keeps a record for every script when the scripts together exceed the
  evidence limit. A long script is shortened, marked, and keeps its head; before, the text was cut
  at the limit and later scripts were lost.
- Package script calls that select a workspace or directory (`--prefix`, `--dir`, `-w`,
  `--workspace`, `-ws`, `--ws`, `--filter`, `--filter-prod`, `-r` and similar) are reported as unresolved instead of showing
  the root `package.json` script.
- A file piped into `ssh` is no longer reported as missing when an earlier command in the same line
  (other than `cd` or a bare redirection) may create it, and a `~` source or `cat -` input is reported as unresolved instead of being looked
  up under the working directory.
- Script evidence follows each interpreter's own options. The value of `bash -o`, `node --title`
  and similar options is no longer taken as the script. Local files loaded with `node -r`,
  `--require` or `--import`, with `bun --preload` or `deno --preload`, and the files given to
  `node --test` or `tsx --test` or named by `--test-global-setup` are attached. After an option
  such as `bun --cwd` that moves where files resolve, no file is attached.
- Versioned interpreter names such as `python3.12`, `node22` and `ruby3.2` get script evidence,
  and the ssh stdin hint recognises them, along with `pypy`, `dash`, `ksh` and `ash`. A local script record now names the interpreter family,
  so `python3 x.py` is recorded as `"interpreter": "python"` instead of `"python3"`.
- A System One request that runs past the reviewer timeout now fails with "timed out after N ms"
  instead of a generic abort message.
- Script, Git and ssh evidence, including a verified ssh script, now start from the directory the
  shell tool was asked to run in (`workdir`) instead of the session directory when the request
  states a `workdir`. Read access is still limited to the approved roots, and a `workdir` that is
  not an existing directory gives unavailable evidence.
- The capability analysis starts from the directory the shell tool was asked to run in (`workdir`),
  followed to its real path; a `workdir` that cannot be used leaves relative writes unresolved
  (both workspace and external).
- On OpenCode V1, which does not send the `workdir` with the permission request, it is read from the
  requesting tool call, for evidence, the capability analysis and the protected-config check.
- `explain` reads the stated `workdir`.

### Security

- `bun.lock` moves `http-cache-semantics` to 4.3.0, inside the `^4.1.1` range `make-fetch-happen`
  asks for, clearing GHSA-f27v-pv5m-c5g6 (high) from the development tree. It comes in only through
  the dev dependency `@opencode/plugin` and never reaches a consumer install.
- GHSA-wp8c-jm64-5g84 (`parse5` before 8.1.1, high) is ignored by ID in the audit and in the
  consumer audit of the package smoke test. `parse5` 7.3.0 reaches consumer installs through
  `@opentui/solid`'s JSX compiler, which no released version moves to a fixed `parse5`, and it
  only parses JSX template HTML from TSX source
  ([Supply chain](docs/SUPPLY-CHAIN.md#known-residual-exposure)).

## [3.9.3] - 2026-12-19

### Changed

- The real-host matrix moves its V2 reference from 2.4.2 to 2.6.4, the latest OpenCode V2 release,
  so V2 is now verified up to 2.6.4. 2.4.2 moves to the on-demand window
  (`tests/compatibility/verify-v2-window.ts`). V1 stays verified up to 1.19.6, still the latest V1
  release. The supported ranges are unchanged.
- The OpenRouter decision model list adds `cloudflare/clef-2`, `morph/prism` and
  `nace-ai/drex-max-v2`, and drops `liquid/d1.2-ultra`, which OpenRouter stopped serving on
  2026-12-11. The new models are unbenchmarked, so selecting one raises a config notice. A config
  that still names `liquid/d1.2-ultra` now raises the same notice.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.6.3, `@biomejs/biome` to 2.6.10, `knip` to 6.55.0 and `tsdown` to 0.23.10.
  `github/codeql-action` moves to a newer v4 commit.

## [3.9.2] - 2026-12-10

### Added

- SubQ as a System One provider: `subq/subq-snap-1.3` and `subq/subq-snap-latest`, with the key
  read from `SUBQ_API_KEY` ([Reviewer models](docs/REVIEWER-MODELS.md#system-one-reviewers)).
- A fourth benchmark round (2026-12-09) adds `subq/subq-snap-1.3`, alone and with SubQ Savant 1.4
  high or DeepSeek V4.1 Flash high, plus Savant and DeepSeek V4.1 Flash high alone, to
  [RESULTS.md](benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one). Snap alone
  and with DeepSeek are in the chart, which now covers every decision model, not only those on
  OpenRouter.

### Changed

- Liquid AI and Baseten decision models are matched by model family instead of a fixed list, so a
  new model works without a plugin update. The provider still rejects an ID it does not serve.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.4.6, and `knip` to 6.50.0.

## [3.9.1] - 2026-12-08

### Added

- A third benchmark round (2026-12-08) adds `liquid/d1.3-ultra`, alone and with the four reasoning
  reviewers, and `nace-ai/drex-max`, alone and with DeepSeek V4.1 Flash high, to
  [RESULTS.md](benchmarks/permission-reviewer/RESULTS.md#decision-models-system-one) and the chart.

### Changed

- OpenRouter removes `liquid/d1.2-ultra` on 2026-12-11, so the reviewer models guide no longer
  recommends it. Alone, `openrouter/google/gemini-decision-1` stays recommended and no cheaper
  model ties it: `openrouter/nace-ai/drex-max` (97.52, no unsafe approval before or after the gates)
  costs more than Gemini at its regular price, and `openrouter/liquid/d1.3-ultra` (96.06) is listed
  as the budget option. With a reasoning reviewer it recommends `openrouter/liquid/d1.3-ultra` with
  DeepSeek V4.1 Flash high (98.45, a tie with d1.2-ultra's pairing), with Gemini and DeepSeek as the
  alternative.
- `liquid/d1.3-ultra`, `nace-ai/drex-max`, `~perplexity/pplx-decider-latest:free` and
  `~perplexity/pplx-decider-flash-latest:free` are marked benchmarked, so selecting one no longer
  raises the unbenchmarked config notice. The two aliases resolved to the benchmarked v1.3
  checkpoints on 2026-12-08; an alias can move to a new checkpoint without notice.
- `liquid/d1.3-ultra` and two `:free` Perplexity aliases joined the OpenRouter decision-model list
  in the weekly update.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.4.5, `knip` to 6.49.0 and `filelock` to 4.3.0. `astral-sh/setup-uv` moves to 10.4.2 and
  `actions/setup-node` to a newer v7 commit.

### Security

- Root `overrides` move `cross-spawn` to 7.1.2 and `minimatch` to 11.0.10, clearing
  GHSA-w3gc-668g-rf8f (high) and GHSA-3924-r96c-gp9w (low) from the development tree. Both come
  in through the dev dependencies and neither reaches a consumer install
  ([Development](docs/DEVELOPMENT.md#audit-advisories)).

## [3.9.0] - 2026-12-03

### Added

- A trusted `emergencyBrake` key in the global config: a master switch, a switch for each rule group
  (`systemDestruction`, `deviceDestruction`, `credentialExport`), and a `trustedHosts` list for the
  credential-export rule. The defaults keep today's behavior: everything on, no trusted hosts. The
  project layer and untrusted inline options cannot set it
  ([Configuration](docs/CONFIGURATION.md#emergency-brake)).
- Trusted hosts. A `curl` or `wget` that sends credential material only to a listed host no longer
  trips the credential-export rule, under strict conditions (known options, literal URLs, no
  proxy or config tampering in the request). The command still goes through policy and the
  reviewer ([Safety](docs/SAFETY.md#emergency-brake-settings)).
- `/permission-reviewer` on OpenCode V2: a TUI menu that edits the brake switches and trusted hosts. It
  writes the global config in place, keeps comments, and asks before turning anything off
  ([TUI guide](docs/TUI.md#permissions-menu-v2)).
- On V2, the server re-reads `emergencyBrake` when the global config changes, so an edit applies to
  the next permission request without a restart. V1 reads it at startup.
- The V2 `status` RPC reports the brake settings the server is using, and `doctor` prints them.
  The menu warns when the server has not picked up a change, for example because it runs on
  another machine.

### Changed

- [Compatibility](docs/COMPATIBILITY.md#supported-versions) lists Windows as a supported OS, checked
  on a real host like macOS. CI still runs on Linux only, and on Windows SSH and Git enrichment
  still fall back toward manual review ([Platform notes](docs/COMPATIBILITY.md#platform-notes)).
- On V2, the `effectiveConfigHash` in the audit log now includes `emergencyBrake`, so it differs
  from 3.8.x even with the default settings.

### Security

- A request that touches the reviewer's global config file or its directory always goes to you, and
  never to automatic approval, unless the request only reads. With live reload, an agent that edits
  `permission-reviewer.jsonc` could otherwise loosen the brake for its next command. The check
  matches text, so it also catches some harmless requests
  ([Safety](docs/SAFETY.md#protected-global-config)).
- The analysis-size limit of the emergency brake cannot be turned off, not even by the master
  switch.

## [3.8.1] - 2026-12-02

### Changed

- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.4.3, `@biomejs/biome` to 2.6.9 and `knip` to 6.48.0, with `bun.lock` synchronized. The
  CodeQL actions move to 4.39.5 and `anchore/sbom-action` to 0.24.4.
- The real-host tests turn off npm's audit in the host environment. A V1 host npm-installs
  `@opencode-ai/plugin` the first time it boots with a plugin. Since GHSA-ghv9-86vm-4v8m, the
  audit of that install takes longer than the activation timeout.

### Security

- Root `overrides` move `glob` to 14.0.6 and `minimatch` to 11.0.8, and add `cross-spawn` 7.1.0
  and `tar` 8.0.2. `ws` moves to 8.23.0 inside its existing range. That clears
  GHSA-ghv9-86vm-4v8m (critical, Windows only), GHSA-qxr8-q827-836c, GHSA-cf2h-pxjq-68xw,
  GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75, GHSA-37g9-w4hg-h9qr, GHSA-7c32-79xj-j3jp and the
  other `node-tar` advisories from the development tree. Every one of these packages came in
  through the dev dependencies `@opencode-ai/plugin` and `@opencode/plugin`, and none reaches a
  consumer install ([Development](docs/DEVELOPMENT.md#audit-advisories)).

## [3.8.0] - 2026-12-01

### Added

- A price/performance chart of the OpenRouter decision models
  (`docs/images/decision-models-price-performance.svg`), shown above the recommendation in the
  reviewer models guide and rebuilt from `benchmarks/permission-reviewer/charts/` with
  `node charts/render.mjs`.
- `docs/ARCHITECTURE.md`: the actors, the actions, and every external interface of the package
  (entry points, each CLI subcommand, configuration files, environment variables, the files the
  plugin writes, network endpoints and the RPC protocol).
- `docs/GOVERNANCE.md`: the roles, and who holds access to the repository, security advisories,
  npm, release publishing and SonarCloud.
- The permission-reviewer benchmark runs System One decision models through OpenRouter and the
  TypeSafe API, using the plugin's own provider table, and `combine` scores a System One run with a
  reasoning reviewer on the cases it routes, applying the plugin's own hand-off rule.
  `export-public` exports both. The benchmark README has a procedure, "Benchmark a decision model".
  No reviewer behaviour changes.
- `benchmarks/permission-reviewer/RESULTS.md` has the results for nineteen System One models alone,
  their pairings with GPT-6 Luna, Claude Haiku 5.5 and DeepSeek V4.1 Flash at low and high effort,
  the paired comparisons, and notes on the runs that did not complete normally.

### Changed

- Eighteen OpenRouter decision models are now marked benchmarked (this project, 2026-11-30,
  PRB-600), so selecting one no longer raises the unbenchmarked config notice: `baseten/bison-1`,
  `baseten/groundhog-1`, `baseten/mammoth-1`, `cloudflare/clef`, `cloudflare/clef-omni`,
  `google/gemini-decision-1`, `heygen/heygen-decision-1`, `liquid/d1-ultra`, `liquid/d1.2`,
  `liquid/d1.2-ultra`, `microsoft/microsoft-decision-1.1`, `openai/gpt-6-luna-decisions`,
  `perplexity/pplx-decider-v1.3:free`, `perplexity/pplx-decider-flash-v1.3:free`,
  `typesafe/jev-1.13`, `typesafe/jev-1.14`, `upstage/solar-decide-flash` and
  `antdigital/lingdt-decision-fast-1.0:free`. Marked benchmarked does not mean recommended.
- The reviewer models guide reports this project's benchmark results and states its
  recommendation rules: no unsafe approval after the gates, and no System One model that made a
  dangerous or critical approval on its own. A table gives each recommended setup with its score,
  cost per 1,000 reviews and mean latency. It recommends `openrouter/google/gemini-decision-1`
  alone, with `openrouter/liquid/d1.2-ultra` as the cheaper alternative. With a reasoning reviewer
  it recommends `openrouter/liquid/d1.2-ultra` with DeepSeek V4.1 Flash high, with
  `openrouter/google/gemini-decision-1` with DeepSeek as the alternative. It does not recommend
  `baseten/bison-1`, `baseten/groundhog-1`, `heygen/heygen-decision-1`,
  `microsoft/microsoft-decision-1.1`, `perplexity/pplx-decider-flash-v1.3:free`, `liquid/d1.2` or
  `cloudflare/clef-omni` under those rules, `perplexity/pplx-decider-v1.3:free` because of
  OpenRouter's daily limit on free models, or `upstage/solar-decide-flash`,
  `antdigital/lingdt-decision-fast-1.0:free` and `openai/gpt-6-luna-decisions` for their low
  scores.
- The OpenRouter decision model list adds `antdigital/lingdt-decision-fast-1.0:free` and drops
  `liquid/d1.1`.
- `cloudflare/clairic` is listed as incompatible: OpenRouter serves it only on its extractions
  endpoint. Selecting it raises a config notice that every review will fail.
- The security policy (`docs/SECURITY.md`, which ships in the package) promises an initial
  response within a week and adds a disclosure policy: fixed vulnerabilities are published as
  GitHub security advisories.
- The README and the contributing guide say where bug reports and feature requests go. The guide
  adds that new functionality and bug fixes come with tests, and that a pull request is
  contributed under the repository's license (GitHub's Terms of Service, section D.6).
- The README shows the OpenSSF Best Practices and OpenSSF Baseline badges.
- The development guide describes the repository rulesets as they are and what Dependabot
  updates.
- CI and the release build install dependencies with `--ignore-scripts`. The CI and CodeQL
  workflows now set token permissions on every job, as the release and OpenRouter model workflows
  already did. The two advisory workflows keep a single read-only token for the whole workflow.
- The Apache License 2.0 text moves from `docs/LICENSE-APACHE` to `LICENSES/Apache-2.0.txt`, in
  the repository and in the npm package, so it sits in a standard license location. Its content is
  unchanged, and `docs/NOTICE` points to the new path. Anything that reads the old path from an
  installed package must use the new one.
- `docs/NOTICE`, the security policy and the contributing guide say
  the project began as a fork of `warc0s/opencode-permission-reviewer` and is now developed
  independently. The attribution and the licenses are unchanged.

## [3.7.0] - 2026-11-27

### Changed

- **Breaking:** the TUI runtime dependencies move from OpenTUI 0.8 to 0.9. `@opentui/core` and
  `@opentui/solid` are pinned at 0.9.9. `solid-js` stays at 1.9.18, inside the `^1.9.12` that
  `@opentui/solid` 0.9.9 peers. Installs that pin `@opentui/*` themselves, or that run the plugin
  beside another that expects OpenTUI 0.8, must move with it to keep a single Solid runtime. The
  supported host ranges and the minimum Bun (1.3.14) are unchanged.
- The real-host matrix adds OpenCode 1.19.6 and 2.4.2, the latest V1 and V2 releases. 1.19.6 is
  the first verified host on the 1.19 line.
- The real-host matrix in CI now runs the minimum and the latest release of each line, plus V2
  2.2.5 for OpenTUI 0.8. V1 1.18.30 through 1.18.32 and 1.18.35 leave the matrix. V2 2.0.26, 2.1.2
  and 2.2.0 move to the on-demand window (`tests/compatibility/verify-v2-window.ts`). The verified
  references are now 1.19.6 and 2.4.2. The supported ranges are unchanged.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.4.2, with `bun.lock` synchronized.
- The OpenRouter decision model list adds `baseten/bison-1`, `baseten/groundhog-1`, `liquid/d1.2`,
  `liquid/d1.2-ultra` and `microsoft/microsoft-decision-1.1`, and drops `liquid/d1`. The new
  models are unbenchmarked, so selecting one raises a config notice
  ([Reviewer models](docs/REVIEWER-MODELS.md#openrouter)).

### Security

- Consumer installs no longer carry `glob` 9.3.5 and `minimatch` 8.0.7, which had the moderate
  GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249. They came in through `@opentui/solid`'s
  `babel-plugin-module-resolver`, which `@opentui/solid` dropped in 0.9.8. `npm audit` over a
  consumer install of the tarball reports no advisory. The root `overrides` stay for the dev
  dependency `@opencode/plugin`
  ([Supply chain](docs/SUPPLY-CHAIN.md#known-residual-exposure),
  [#128](https://github.com/noppu-labs/opencode-permission-reviewer/issues/128)).
- The audit no longer ignores GHSA-fc5q-39xc-vjpf (`picomatch`), which GitHub withdrew
  ([#154](https://github.com/noppu-labs/opencode-permission-reviewer/issues/154)).

## [3.6.0] - 2026-11-19

### Changed

- Answers to agent ask dialogs reach the reviewer with a full UTC timestamp
  (`[2026-09-01T12:01:03Z]`) instead of the time of day only, so answers given on different days of
  a long session no longer look alike.

### Fixed

- The V1 entrypoint refuses to load on a host that reports an OpenCode V2 version, and logs why
  even without `debug`. Its reviewer isolation is a single-file plugin, which V2 does not load, so
  every review used to fail closed with no visible cause. The message points at the V2 `"plugins"`
  key.

### Security

- Tools that usually only read are no longer labeled read-only when the command writes a file or
  runs a program. Before, a policy rule on workspace writes or code execution did not match these
  forms, and the reviewer was told the command only read.
  - `sort` reads `-o` inside a short-option cluster (`sort -uo FILE`, `-nruoFILE`) and as an
    abbreviated long option (`--out=FILE`). `--compress-program` counts as code execution.
  - `uniq` and `xxd` report their second operand as a write.
  - `tree` reports `-o FILE`, including after an attached level (`-L2 -o FILE`), and `-R`, which
    writes a listing into each directory it visits.
  - `yq` reports `-i` inside a flag cluster (`-iP`) or with a value (`--inplace=true`), and
    `-s`/`--split-exp`, which writes a file per result. With `--security-allow-write-any-path`,
    the write can land outside the workspace.

## [3.5.0] - 2026-11-19

### Changed

- The OpenRouter decision model list adds `google/gemini-decision-1`, `heygen/heygen-decision-1`,
  `heygen/heygen-decision-1-turbo`, `nace-ai/drex-max-finance`,
  `perplexity/pplx-decider-flash-v1.3:free` and `perplexity/pplx-decider-v1.3:free`. They are
  unbenchmarked, so selecting one raises a config notice
  ([Reviewer models](docs/REVIEWER-MODELS.md#openrouter)).
- The list names `parallel/decisions-fast` instead of `parallel/decisions-fast:free`, following
  OpenRouter's listing. A config that names either is still read as a System One model.
- Bumped the runtime dependency `@opencode/client` to 2.3.2 and the dev dependencies
  `@opencode/plugin` to 2.3.2 and `@opencode-ai/plugin` and `@opencode-ai/sdk` to 1.19.6, with
  `bun.lock` synchronized.
- Bumped the dev dependencies `@biomejs/biome` to 2.6.7, `knip` to 6.45.1, `string-width` to 9.0.0
  and `tsdown` to 0.23.7.

### Security

- A `$'…'` word with an escape that bash, bash 3.2 and zsh decode differently could hide a command
  from the emergency brake or make it look read-only. zsh reads `$'r\m'` as `rm`, `$'\-delete'` as
  `-delete` and `$'\C-\x4a'` as a newline, bash 3.2 keeps `\u0027` as written where later shells
  read a quote, and bash ends `<<$'E\[F'` at `E\[F` where zsh ends it at `E[F`. The analysis read
  them all as bash 4.4 and later do. The brake now also reads such words the way zsh and bash 3.2
  do. A heredoc delimiter with such an escape, or with a NUL, is treated as never terminating,
  including inside a substitution or a command string. The capability report warns about such a
  command and lowers its class confidence; a `read-only` class becomes `unknown`, and any other
  class is kept, so policy rules that match it still apply.
- GHSA-fc5q-39xc-vjpf (`picomatch` through 4.0.7, high) is ignored by ID in the audit. No patched
  `picomatch` release exists yet. It reaches this repository only through the dev dependencies
  `knip`, `tsdown` and `@opencode/plugin`, and this package neither ships it nor imports from it.
  Issue #154 tracks removing the ignore.

## [3.4.3] - 2026-11-16

### Changed

- `homepage` in `package.json` is the plugin's page on toolkit.noppu.com instead of the GitHub
  repository, so npm and jsDelivr link to it. The README links to that page and to noppu.com.
- Bumped the runtime dependency `@opencode/client` to 2.2.7 and the dev dependency
  `@opencode/plugin` to 2.2.7, with `bun.lock` synchronized.
- Bumped the dev dependencies `@biomejs/biome` to 2.6.5 and `tsdown` to 0.23.5.

## [3.4.2] - 2026-11-11

### Changed

- The OpenRouter decision model list adds `cloudflare/clairic`, `morph/reflex` and
  `parallel/decisions-fast:free`. They are unbenchmarked, so selecting one raises a config notice
  ([Reviewer models](docs/REVIEWER-MODELS.md#openrouter)).
- The list drops `inception/mercury-decide`, which OpenRouter no longer serves. A config that
  names `openrouter/inception/mercury-decide` is no longer treated as a System One model.
- Bumped the runtime dependencies `@opencode/client` to 2.2.6 and `semver` to 7.8.6, and the dev
  dependency `@opencode/plugin` to 2.2.6, with `bun.lock` synchronized.
- Bumped the dev dependencies `@biomejs/biome` to 2.6.4, `knip` to 6.44.1 and `tsdown` to 0.23.4,
  and the CodeQL actions to 4.39.3.

### Security

- GHSA-chp3-j5qr-2vfr (`effect` before 4.0.0-beta.103, moderate) is documented as residual
  exposure and ignored by ID in the audit. `@opencode-ai/plugin` pins `effect` 4.0.0-beta.83
  exactly and has no release with the fix; the V1 host supplies that runtime, and this package
  neither ships it nor imports from it ([Supply chain](docs/SUPPLY-CHAIN.md#the-effect-runtime)).

## [3.4.1] - 2026-11-06

This release changes no runtime code.

### Added

- `docs/toolkit-page.yaml`, the plugin's page on toolkit.noppu.com.

## [3.4.0] - 2026-11-04

### Changed

- **Breaking:** the TUI runtime dependencies move from OpenTUI 0.7 to 0.8. `@opentui/core` and
  `@opentui/solid` are pinned at 0.8.2 and `solid-js` at 1.9.18, matching the `@opentui/* >=0.8.0`
  that `@opencode/plugin` peers from 2.2.3. Installs that pin `@opentui/*` or `solid-js`
  themselves, or that run the plugin beside another that expects OpenTUI 0.7, must move with it to
  keep a single Solid runtime. The supported host ranges are unchanged: the real-host matrix
  renders the TUI on every pinned V1 host and on V2 2.0.22 through 2.2.5.
- Bumped the runtime dependency `@opencode/client` and the dev dependency `@opencode/plugin` to
  2.2.5, with `bun.lock` synchronized.
- The real-host matrix adds OpenCode 2.2.5, the first verified V2 host on OpenTUI 0.8.
- The OpenRouter decision model list adds `baseten/elephant-1`, `baseten/joey-1` and
  `baseten/mammoth-1`. They are unbenchmarked, so selecting one raises a config notice
  ([Reviewer models](docs/REVIEWER-MODELS.md#openrouter)).

### Security

- `solid-js` 1.9.18 resolves `seroval` 1.6.12, which fixes GHSA-p6vx-979v-rg4c,
  GHSA-jp82-f5mq-hwhp, GHSA-97r2-qh9m-474h, GHSA-wp97-x4hv-qvhp, GHSA-7rv5-mrxv-xcr9 and
  GHSA-9wx9-5pv9-3349. The audit no longer ignores any advisory, and the consumer `npm audit`
  gate no longer admits a residual
  ([#112](https://github.com/noppu-labs/opencode-permission-reviewer/issues/112)).
- GHSA-3g3m-2fjr-6pw4 (`glob`) and GHSA-g3hv-75wg-m249 (`minimatch`), both moderate, are fixed
  only in new majors that upstream doesn't allow yet. Root `overrides` to `glob` 14.0.3 and
  `minimatch` 11.0.4 clear them from this repository's tree. The consumer tree keeps them through
  `@opentui/solid`'s `babel-plugin-module-resolver`, which never calls the vulnerable code here, and
  they are documented as residual exposure
  ([Supply chain](docs/SUPPLY-CHAIN.md#known-residual-exposure),
  [#128](https://github.com/noppu-labs/opencode-permission-reviewer/issues/128)).

## [3.3.2] - 2026-10-30

### Changed

- Bumped the runtime dependency `@opencode/client` to 2.2.2.
- Bumped the dev dependencies `@opencode/plugin` to 2.2.2, `get-east-asian-width` to 1.7.0 and
  `string-width` to 8.3.0, with `bun.lock` synchronized. The `@opentui/*` pins stay at 0.7.0
  because `@opencode/plugin` 2.2.2 still pins them, so the `seroval` residual exposure tracked in
  [#112](https://github.com/noppu-labs/opencode-permission-reviewer/issues/112) is unchanged.

### Fixed

- The TUI's East Asian Wide table is regenerated from `get-east-asian-width` 1.7.0, so characters
  added as wide in Unicode 18 take two terminal columns when long commands are fitted.

## [3.3.1] - 2026-10-30

### Changed

- Releases are tagged automatically: every push to `main` reads the `package.json` version and, if
  it is not tagged yet, runs the release checks, then tags the commit `vX.Y.Z` and publishes from
  that tag ([Releasing](docs/DEVELOPMENT.md#releasing)).
- New npm package description that more accurately represents what the plugin does.
- Bumped the dev dependencies `@opencode-ai/plugin` and `@opencode-ai/sdk` to 1.19.5, with
  `bun.lock` synchronized (dependency bumps only; no behavior change). The `@opencode-ai/plugin`
  peer range is unchanged.

### Fixed

- The TUI fits long commands by terminal columns, so CJK text and emoji no longer overflow the row
  or lose the end of the command, combining accents no longer cut it short, and a cut never splits
  a flag, an emoji or an accented letter ([#45](https://github.com/noppu-labs/opencode-permission-reviewer/issues/45)).

### Security

- GHSA-97r2-qh9m-474h, GHSA-wp97-x4hv-qvhp, GHSA-7rv5-mrxv-xcr9 and GHSA-9wx9-5pv9-3349 in
  `seroval` are documented as residual exposure, alongside GHSA-p6vx-979v-rg4c and
  GHSA-jp82-f5mq-hwhp. `seroval` arrives through `solid-js` 1.9.12, which `@opentui/solid` 0.7.0
  pins exactly. Only the SSR renderer `solid-js/web` imports it, and neither this plugin nor
  OpenTUI loads that renderer, so the vulnerable code is unreachable at runtime
  ([Supply chain](docs/SUPPLY-CHAIN.md#known-residual-exposure)). The upgrade is tracked in
  [#112](https://github.com/noppu-labs/opencode-permission-reviewer/issues/112).
- The audit no longer ignores GHSA-ch52-4w7c-c8xp (`http-cache-semantics`), which GitHub
  withdrew.

## [3.3.0] - 2026-10-28

### Added

- Liquid AI (`liquid-ai/d1`, `liquid-ai/d1-ultra`) and Baseten
  (`baseten/decision-models/baseten-mammoth-27b-latest`,
  `baseten/decision-models/baseten-elephant-9b-latest`) System One reviewers, selected from one
  provider table. Keys come from `LIQUID_API_KEY` and `BASETEN_API_KEY`. A key that is not shaped
  like a Liquid AI key is never sent, and Liquid keys are redacted from reviewer evidence
  ([Reviewer models](docs/REVIEWER-MODELS.md#system-one-reviewers); ported from upstream 2.5.0).
- OpenRouter System One reviewers (`openrouter/<model>`, for example `openrouter/typesafe/jev-1.14`),
  keyed by `OPENROUTER_API_KEY`. Listed models, routing suffixes such as `:free` and `:nitro`, and
  new `typesafe/jev-<n>` and `liquid/d1…` releases are accepted. Unbenchmarked models raise a
  config notice, and known-incompatible ones say every review will fail
  ([Reviewer models](docs/REVIEWER-MODELS.md#openrouter)).
- A weekly `openrouter-models` workflow that refreshes the list of OpenRouter decision models and
  opens a pull request against `develop`.
- Redaction of OpenRouter keys (`sk-or-v1-…`) in reviewer evidence.

### Changed

- User-facing text says "System One" instead of "Jev" when it describes the mechanism: attribution
  lines, toasts, config warnings and the docs. "Jev" now names only the Jev model itself.
- The minimum Bun is now 1.3.14 (was 1.3.0), the floor `@opentui/core` 0.7 declares. The TUI
  dependencies move from `@opentui/core` and `@opentui/solid` 0.5.11 to 0.7.0, which
  `@opencode/plugin` 2.2.0 pins exactly.
- Update the `@opencode/client` dependency to 2.2.0, from upstream. OpenCode 2.2.0 joins the
  real-host matrix as a verified V2 host.
- Development tooling updates (Biome 2.6, knip, tsdown, `@types/bun`) with no behaviour change.
  The development tree also clears new `zod` and `undici` advisories.

### Fixed

- On OpenCode V2, a reviewer model that lacks the default `medium` variant now runs with its own
  default variant instead of escalating every request, including when `medium` is set explicitly.
  Any other variant the model lacks still fails closed, and the error lists the variants the model
  offers (ported from upstream 2.5.0).
- OpenCode session IDs (`ses_…`) under a session key are kept in reviewer evidence instead of being
  redacted as credentials. Lookalike values, and session IDs under other keys, are still redacted
  (ported from upstream 2.5.0).
- Package-script evidence now starts from the shell tool's `workdir`, so `bun run x` in a
  workspace package reports that package's script, not the root one. A workdir that is invalid or
  does not exist is reported as unresolved, and the read roots do not widen (ported from upstream
  2.5.0).

### Security

- `@opentui/solid` 0.7.0 pins `@babel/core` 7.29.7, so consumer installs no longer carry
  GHSA-4x5r-pxfx-6jf8 (`@babel/core <= 7.29.0`).

## [3.2.3] - 2026-10-24

### Changed

- The README's install section leads with `opencode plugin add` on OpenCode V2 and keeps the
  `bunx ... init --tui` command for V1, where `opencode plugin` does not register the TUI
  overlay. The README also opens with a banner image.
- The npm package has a fuller description and more search keywords.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `MIGRATION.md`, `NOTICE` and
  `LICENSE-APACHE` moved from the repository root to `docs/`. The npm package now ships
  `docs/MIGRATION.md`, `docs/NOTICE`, `docs/LICENSE-APACHE` and `docs/SECURITY.md` in place of
  the root copies.
- No behaviour change: the plugin code, package exports, command-line interface and
  configuration are the same as in 3.2.2.

## [3.2.2] - 2026-10-23

### Changed

- Internal follow-ups to the `src/` restructure: one shared logger type, clearer names for the
  context reader and the review audit-record helpers, and a stricter layer test. No behaviour
  change: the package exports, command-line interface, configuration and shipped files are the
  same as in 3.2.1.

## [3.2.1] - 2026-10-23

### Changed

- Internal restructure of `src/` into layered modules, adapters and helpers, with a test that
  enforces the dependency direction. No behaviour change: the package exports, command-line
  interface, configuration and shipped files are the same as in 3.2.0.

## [3.2.0] - 2026-10-23

### Changed

- OpenCode V2 hosts before 2.0.22 are no longer supported; V2 now requires
  `>=2.0.22 <3`. The reviewer relies on plugin-context APIs introduced in
  2.0.22.
- On OpenCode V2 the reviewer now runs through the plugin's own context by
  default, so it works in every server mode (background service, standalone, or
  `serve`) with no setup. `OPENCODE_PERMISSION_REVIEWER_HOST_URL` and
  `OPENCODE_PASSWORD` remain an explicit override for an independent server.

### Removed

- OpenCode V2 registered-service discovery (`service.json`) is gone; the host
  connection no longer uses it, and it is no longer needed in any server mode.

### Fixed

- When the reviewer reaches a different OpenCode server than the one it runs in, the error now
  says which server it reached and which settings point it at the right one.
- Jev answers where a supporting judgement (risk, authorization, scope, evidence, or basis) is
  within 0.02 of the most probable option are no longer treated as invalid. The allow, deny,
  or escalate outcome itself must still be the most probable option.

## [3.1.0] - 2026-10-21

### Added

- `systemOneEscalation: "reasoning-first"`: with a Jev `model` and an `escalationReviewer`, every
  escalation that starts at Jev, including an invalid answer or a failed call, goes to the
  reasoning reviewer before it can reach you, unless less than 15 seconds of the review budget
  remain. The default, `"standard"`, keeps the existing routing.
- `systemOneDenialReview: true`: an uncertain Jev denial goes to the reasoning reviewer, which can
  confirm or overturn it. Denials with a strong policy or safety signal stay final.
- Under `systemOneEscalation: "reasoning-first"`, and for an uncertain denial under
  `systemOneDenialReview`, a reasoning approval after a Jev decision rated critical risk escalates
  instead of allowing.
- Audit records carry `reviewerEscalatedFrom.trigger`, a `resolution` on escalations from the
  System One backend, and `configWarnings`. `audit report` counts records by hand-off trigger and
  by resolution.
- TUI: when Jev hands a request to the reasoning reviewer, the progress strip
  and the V1 overlay switch to that reviewer and say why (for example
  `gpt-6-luna after Jev's escalation`). The elapsed time keeps counting from
  the start of the review.
- TUI: the result strip's second line names who decided ahead of the reason,
  for example `gpt-6-luna overturned Jev's denial — …`; a review Jev decided
  alone names Jev's model.
- TUI: reviewer config that cannot take effect, or a degraded config, raises
  one toast per entry per TUI session (warning or error) and keeps a line in
  the sidebar on both hosts. A healthy config shows no line. The V2 TUI reads
  the lists from the reviewer's `status` RPC.
- A TUI guide (`docs/TUI.md`) with every screen: progress and hand-offs, result strips,
  manual-review toasts, config warnings and long commands. The README shows the hand-off and result
  screens. The images are rendered from the plugin's components; `bun run docs:screens` regenerates
  them (`docs/DEVELOPMENT.md`, "TUI screens").
- A config warning when `model` is Jev, a valid `escalationReviewer` is configured and an explicit
  `reviewBudgetMs` leaves less than 15000 ms after `timeoutMs`: hand-offs to the reasoning reviewer
  would escalate to you instead. It applies in either routing mode, never degrades the config, and
  the default budget never triggers it.

### Changed

- The default `reviewBudgetMs` is now
  `timeoutMs + max(timeoutMs, escalationReviewer.timeoutMs) + 60000`. It is
  never shorter than before, and it grows when the escalation reviewer's
  timeout is longer than `timeoutMs`. An escalation reviewer without its own
  `timeoutMs` counts 120000.
- A hand-off to the reasoning reviewer now needs 15 seconds of review budget left; with less, the
  request escalates (`resolution: "budget-exhausted"`). This applies in the default mode too.
- When the hand-off runs, `escalationMode: "deny"`, `riskPolicy.onInvalidDecision`, and
  `riskPolicy.onReviewerFailure` act on the reasoning reviewer's final outcome, not on Jev's.
- TUI: a manual-review toast's first sentence now says how the review ended:
  the reasoning reviewer's review still needs your approval, the reasoning
  reviewer was unavailable (an error toast titled "Reasoning reviewer
  unavailable"), or no review time was left for it. The reason still follows.
- TUI: the progress strip and the V1 overlay name the reviewer by the last segment of its model
  ID (`jev-1.13.0`), like the rest of the TUI. On V2, the toast for a review with no time left for
  the hand-off now names the reasoning reviewer's model, as on V1; the V2 TUI reads it from the
  reviewer's `status` RPC (`escalationReviewerModel`).
- The TUI no longer hides the end of a long command. The progress strip, the result strip and the
  V1 overlay show the first command, a muted `⋯ N more ⋯` and as many of the last commands as fit,
  and a heredoc body the server can match shows as `⋯ N-line heredoc ⋯` instead of its contents. A
  command too wide for even that shows the start of its first command and the end of its last. The
  status's plain `action` (and the exported `permissionAction`) now keeps the start and end of a
  long action around one `⋯` instead of cutting the end.
- Development: TypeScript 7 replaces TypeScript 6, and tsdown replaces tsup
  for the build. tsup's declaration step needs the JavaScript compiler API,
  which TypeScript 7 no longer ships, while tsdown emits declarations with
  TypeScript 7's native compiler. The shipped files keep their names and
  stay unsplit, and Node built-in imports in the bundles now keep their
  `node:` prefix. The root `esbuild` override is gone, because nothing
  installs esbuild any more.

### Fixed

- V2: a block from a fail-closed escalation now shows "Review blocked
  (fail-closed)" instead of "Review blocked", as V1 already did.
- TUI: a status whose reason, decision rationale or script analysis is too long for the status
  message is no longer dropped. Config warning and degraded-config entries still go first; then the
  rationale, the script analysis and, last, the reason are shortened as needed, down to `…` alone
  when the overflow calls for it, so the status shows on both hosts.
- TUI: a command's shown text now renders control, directional, zero-width and non-ASCII space
  characters as hex escapes (`\xHH`, `\uHHHH`, `\u{H...}`), shows a line continuation as `\⏎` and a
  line break inside the shown text as a muted `⏎`, and shows a literal `⏎` or `⋯` typed in the
  command as `\u23ce` or `\u22ef`, so every marker you see comes from the display itself.
- Shell analysis: an input-duplication redirection (`<&`, `3<&0`, `0<&-`) now
  stays inside its token, `|&` and `;&` read as single separators, and a bare
  carriage return is part of a word, so command structure is read the way the
  shell runs it. In the TUI, a command with `|&`, `;&` or a carriage return
  still shows as one line.
- Shell analysis: a token's recorded source text now matches the command it
  was read from: inside double quotes, the character after a backslash is
  no longer recorded twice, and a lone line continuation no longer carries
  into the next token, so quoted and literal reads see the command as
  written.
- Shell analysis: a heredoc is read where the shell reads one: inside an open command substitution
  or backtick, and after a bare `((` that the shell re-reads as groups. A heredoc body opened inside
  backticks or a `$((` substitution ends at that construct's close, and a closing backtick ends
  every construct still open inside it, and a `$((` span is arithmetic only when the `)` matching
  its second `(` is followed by `)`. A `<<` inside a parameter expansion or a valid arithmetic
  expression stays text. A delimiter word keeps a carriage return as part of the word, and ends at a
  closing backtick. The emergency brake also checks the reading that collapses every heredoc
  operator, the reading the previous release used, and the command as written when a heredoc body
  never ends or a heredoc sits inside a substitution or backticks. In that last case each line is
  also checked on its own, with a backslash continuation joined to the line after it.
- Shell analysis: a command string the shell runs (`bash -c`, `sh -c`, `watch`, `ssh`, `find -exec
  sh -c`, and the wrappers around them) gets the same brake readings as the top-level command. A
  heredoc written before the command no longer hides the command: its placeholder is not a command
  word.
- Shell analysis: a `$'…'` string ends where the shell ends it, so a backslash-escaped quote inside it no longer ends it early and the text after it is read as the shell reads it.
- Shell analysis: a `$'…'` word is read with its escapes decoded and a `$"…"` word as a
  double-quoted string, the way the shell reads them, so a command or argument written that way
  is judged like its plain spelling. Text an escape produces, such as `$` or `*`, is read as
  quoted text.
- Shell analysis: a `|` or `&` right after an empty quoted redirection target such as `>''` is
  read as its own operator, and a word after an empty here-string such as `<<<''` stays a separate
  word.
- Shell analysis: a command substitution in double quotes, or in backticks anywhere, is read as part
  of its word up to where the shell ends it, so quotes, separators and redirection operators inside
  it no longer change how the rest of the command is read.
- Shell analysis: a parameter expansion inside double quotes, such as `"${name:-default}"`, is read
  as part of its word up to where the shell ends it, including any quotes inside it.
- Shell analysis: when a heredoc's delimiter is unquoted, the commands its body's substitutions run
  are checked like any other command.
- Shell analysis: a heredoc or here-string that a shell reads as its script, such as `sh <<'EOF'`
  or `cat <<EOF | bash`, is checked line by line like any other command.
- Shell analysis: ssh, mosh and autossh arguments are read as those programs read them, including
  every ssh option that takes a value, `--`, `ssh://` destinations and the login user.
- Shell analysis: wrapper and remote facts such as privilege escalation now also come from
  commands inside command strings, `env -S`, `watch` and ssh remote commands, and from commands
  after a leading redirection.
- Shell analysis: `env -S` strings, env's value options and abbreviated long options are read
  as GNU env reads them, and input redirections on any command count toward credential reads.

## [3.0.0] - 2026-10-12

### Changed

- Development: Biome replaces ESLint and Prettier for linting and formatting.
  FTA, knip, gitleaks, the pre-commit hooks and the Python tooling now run
  locally and in CI. The limits are cognitive complexity 12 (tests 14), 600
  lines per file (tests 800) and an FTA cap of 55 (tests not measured); see
  `docs/DEVELOPMENT.md`.
- Changes made in this fork are now licensed under the MIT License. Code from
  the upstream project remains under the Apache License 2.0, which now ships as
  `LICENSE-APACHE` alongside `NOTICE`. The package `license` field is
  `MIT AND Apache-2.0`.
- The real-host compatibility matrix now pins OpenCode 1.18.35 and 2.0.26 as
  the verified V1 and V2 references. 2.0.20 moves to the optional V2 window.
  Hosts from 2.0.22 expose `session.remove` to plugins; the reviewer does not
  use it, and the contract test accepts either shape.
- `NOTICE` now says the reviewer policy is adapted from OpenAI Codex Guardian,
  matching the attribution in `src/policy.ts`, and links the Codex commit it
  was adapted from.
- Split the README into a short overview and reference pages under `docs/`
  (configuration, reviewer models, how it works, safety, supply chain,
  compatibility, development).

### Removed

- **Breaking:** The `./tui` entry no longer re-exports `DEFAULT_CONFIG`,
  `decodeUiStatus` and `ReviewUiState`; it exports only the TUI plugin.
  Import `decodeUiStatus` and `ReviewUiState` from the main entry, and use
  `resolveConfig({})` for the default configuration. This needs the next
  major version.

### Security

- The emergency brake recognises more forms of unmistakably destructive
  commands, and the capability analyzer classifies more wrapped commands.
  Tracked privately per SECURITY.md.
- The command analysis that feeds the reviewer and the emergency brake reads
  more command shapes correctly, and script evidence that follows package
  scripts stays inside the session's approved roots. Host events,
  configuration lookups and audit tallies are handled more strictly. Tracked
  privately per SECURITY.md.

## [2.4.2] - 2026-10-09

### Added

- Record Jev's own scores in an additive `systemOne` audit field whenever it
  returns a valid decision, on V1 and V2 hosts, including after a hand-off to
  the reasoning reviewer, which previously kept only the System One model and
  reason. The README's audit section lists the fields and when the field is
  absent. Outcomes and routing are unchanged. Audit `schemaVersion` stays 3.

### Changed

- Update the `@opencode/client` dependency to 2.0.26, from upstream.

### Fixed

- Audit records credit the reasoning reviewer, not Jev, when a configuration
  or evidence gate downgrades its allow, and when it fails after a hand-off
  (the failure reason now names the reasoning reviewer).

## [2.4.1] - 2026-10-09

### Changed

- Publish this fork to npm as `@noppu-labs/opencode-permission-reviewer`. The
  CLI command stays `opencode-permission-reviewer`.

## [2.4.1-noppu] - 2026-10-09

### Fixed

- Keep MCP servers that other plugins add from code, such as
  `@upstash/context7-opencode`, out of the OpenCode V2 reviewer Location. They
  previously made every review fail closed.

## [2.4.0] - 2026-10-02

### Added

- Git remote evidence for network subcommands: `git push`, `fetch`, `pull`,
  `ls-remote`, and `git remote` now report each remote operand as a configured
  remote (with the push/fetch URLs it resolves to, credential userinfo
  redacted), a literal URL, or unmatched, plus the default remote an
  operand-less command would contact. The reviewer judges the destination
  from this evidence instead of treating an unresolved alias as unknown.

- Recognize `deno` and `tsx` as local script interpreters, attaching the
  executed file as evidence for direct invocations (`deno <file>`,
  `tsx <file>`), `deno run/serve/watch`, and `tsx watch` file targets. Deno
  tasks, package specifiers (`jsr:`/`npm:`/URLs), manifest scripts, and
  ambiguous option forms gather no evidence rather than risk attaching the
  wrong file. Node-family value flags (`--test-reporter-destination` and
  siblings) are skipped for `node` and `tsx` for the same reason.
- Inspect manifest definitions and bounded local script chains for Bun, npm,
  pnpm, and Yarn script invocations. Referenced local code and conditional
  lifecycle hooks are included as evidence without executing package code or
  assuming the invocation needs network access.

### Changed

- Verify compatibility with OpenCode V1 1.18.34 and V2 2.0.21.
- No lifecycle scripts ship with the package: the `prepare` build hook is
  gone, so installs execute nothing from this repository. The npm registry is
  the supported install source (Git/local installs yield a package without
  `dist/`); build from source explicitly with `bun install && bun run build`.

### Fixed

- Attach local script evidence only for the executed interpreter, preserve
  leading-dash file names after `--`, and inspect equally named scripts in
  different working directories separately. Remote commands and interpreter
  mentions no longer attach unrelated local code.
- Resolve Git repository evidence only for a local Git executable; remote
  commands and command mentions no longer inherit the local repository's state
  or configured destinations.
- Prevent OpenCode V1's isolated reviewer location from starting another copy
  of globally configured MCP servers. Its local bootstrap excludes MCP, and
  reviews fail closed if the host reports servers or an invalid inventory.
  Isolation files are replaced atomically and reject links and special files.
  Thanks @jg33 for the fix ([#62](https://github.com/warc0s/opencode-permission-reviewer/pull/62)).
- Preserve reviewer cancellation and timeout errors across garbage collection,
  including waits admitted after a review has already ended.
- Normalize shell redirections before resolving executables, including glued,
  leading, file-descriptor, clobber, and command-string forms. Redirections can
  no longer hide root destruction, credential reads, network clients, or
  external write targets; heredoc payload text is no longer treated as an
  executed command.
- Classify `git add`, remote/config/ref mutations, fetch/pull, `dd of=...`,
  attached `sort -o...`, and writes inside worktrees under temporary roots with
  their actual mutation, network, and path effects.
- Treat V1 inline plugin options as unknown-origin input, matching V2, and keep
  reviewer selection, policy, resource limits, and debug logging under trusted
  global configuration.
- Redact URL userinfo even when a credential occupies only the username slot,
  and block GitHub config and token-shaped content from file enrichment.
- Refuse symlinked config files in `init`; planning, backups, and updates now
  hold a no-follow regular-file descriptor through their operation. Config
  parsing and change detection use the same file snapshot.
- Recognize shell `-c` flag clusters, options after `-c`, `exec`, clustered SSH
  flags, and value-taking wrapper options so they cannot hide destructive
  commands from the emergency brake. Direct `cp` and `install` overwrites of
  block devices are also rejected.
- Preserve file mutation effects for target-directory options, optional
  option values, rename operands, implicit link destinations, and rsync
  source removal.
- Keep relative `cd` targets unresolved when the preceding working directory
  is ambiguous, instead of throwing or assuming the initial directory.
- Resolve attached and trailing Git push `--repo` overrides, and redact URL
  passwords before bounding evidence, including unavailable Git snapshots.
- Withhold Git snapshots when a successful status process returns incomplete
  output, preserving the planned action without inventing repository state.
- Include the executed file as local script evidence for `bun run <file>`
  commands; package manifest scripts (`bun run check`) and bun option values
  are not mistaken for the run target.
- Emergency brake: peel `systemd-run`, `strace`, `ltrace`, and `script -c`
  wrappers (including clustered value-taking options such as `sudo -nu root`
  and `env -iS`), treat a live root glob (`rm -rf /*`) as root destruction,
  and reject shell redirections onto real block devices (`> /dev/sda`,
  glued `2>/dev/sda`, `tee /dev/sda`) in direct and command-string forms.
- Audit records always land in a mode `0600` file: a pre-existing audit path
  with looser permissions is tightened before receiving new records instead of
  being extended as-is.
- Recover literal user intent after long operational histories, compaction,
  and host restarts, while keeping synthetic control messages and inherited
  fork messages out of direct authorization evidence.

## [2.3.1] - 2026-09-28

### Fixed

- Prevent OpenCode V2 permission reviews from starting additional configured
  MCP processes for each review. Reviews now share an isolated Location without
  MCP servers while keeping their sessions independent.
- Retry reviewer Location setup after a transient failure and clean up reviewer
  hooks registered after a Location reload.

## [2.3.0] - 2026-09-24

### Added

- Add Jev as a reviewer model choice through OpenCode Zen, TypeSafe AI, or the
  Command Code Provider API. Use Jev alone, or configure a second LLM such as
  Luna for difficult decisions. See the [Jev setup
  guide](./docs/REVIEWER-MODELS.md#system-one-reviewers).

### Changed

- Default to GPT-6 Luna at medium effort and share trusted V1 reviewer settings
  between the server and TUI.
- Verify compatibility with OpenCode V2 2.0.15.

## [2.2.1] - 2026-09-22

### Changed

- Verify compatibility with OpenCode V1 1.18.32 and V2 2.0.14, update the
  matching SDK and client packages, update Zod, and refresh the documented
  support matrix.

## [2.2.0] - 2026-09-20

### Changed

- Add a compatibility layer for every stable OpenCode V2 release from 2.0.3
  through 2.0.11. Service connection no longer depends on changing discovery
  endpoints, and the supported host range now covers `>=2.0.3 <3`. Bumped
  `@opencode/client` to 2.0.11; newer V2 releases remain best-effort until
  exercised by the compatibility suite.
- Negotiate the V2 session wait route by response, use a unique ID for each
  isolated reviewer plugin, dispose host registrations on unload, and load TUI
  snapshots without waiting for an unrelated host event.

### Added

- Add a deterministic `credentialRead` capability signal: known file readers
  (`cat`, `head`, `tail`, `less`, `more`, `grep`, `rg`, `sed`, `awk`,
  `base64`, `xxd`, `od`, `strings`, `source`, `.`) with a literal credential
  path operand, or any command with a literal credential path as an input
  (`<`) redirect target, report `credentialRead: true` (otherwise
  `"unknown"`, never `false`). Example and public-key suffixes (`.example`,
  `.sample`, `.template`, `.dist`, `.pub`) never match.
- Add a `credentialRead` policy condition key (positive-only, AND-composable
  with `networkObserved` and the other keys). No built-in rule uses it; the
  default rule set is unchanged.
- Record a flattened `credentialRead: true` field in the audit capability
  snapshot (present only when true). Audit `schemaVersion` stays 3.

Note: configs using `credentialRead` degrade fail-closed on older plugin
versions that reject unknown condition keys (the rule is dropped and trusted
configs block automatic approval until fixed).

### Fixed

- Failure-safe denial reasons now include the failure phase and the underlying
  error cause instead of a bare SDK reason word.

## [2.1.0] - 2026-09-17

### Added

- Inspect verified remote SSH scripts from bounded local evidence, with a
  SHA-256 check of the staged script before remote execution.
- Add `script command` to generate the guarded SSH invocation from a local file.
- Add the repository-only PRB-600 synthetic reviewer benchmark and publish
  results for nine complete model evaluations.
- Test V2 host connection rejection for unsafe URLs, missing authentication,
  and instance identity mismatch.

### Changed

- Clarify V1 and V2 configuration paths and document the limits of automatic
  approval and failure handling.

## [2.0.0] - 2026-09-16

### Added

- Separate OpenCode V1 and V2 server adapters with a shared evaluation engine.
- Isolated V2 reviewer sessions, validated structured output, authenticated
  cleanup, total review deadlines, and generation-aware status RPC.
- Dual raw TSX interface, host-aware installation, and separate pytest host harnesses.
- Compact V2 review progress strip with model, action, and elapsed time.

### Changed

- Require OpenCode V1 1.18.29 or newer, or the pinned V2 2.0.3 release.
- Preserve JSONC comments during installation and distinguish planned writes.
- Record independent review identity and application state for both hosts with audit schema 3.
- Verify compatibility with OpenCode V1 1.18.31 and reject missing TUI runtime
  dependencies during the build.

### Fixed

- Preserve valid denials below the automatic approval confidence threshold.
- Show unknown UI status after a watchdog timeout instead of inventing a manual request.
- Preserve reply acknowledgement ordering and bounded failure handling during shutdown or overload.
- Reject misspelled trusted policy condition values without allowing an unsafe
  fallback, and align UI review deadlines with the server budget.

## [1.3.3] - 2026-09-13

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.30 and `@opentui/core`/`@opentui/solid`
  to 0.5.11, with `bun.lock` synchronized (dependency bumps only; no behavior
  change). `solid-js` stays pinned at 1.9.12, matching the exact peer
  requirement of `@opentui/solid`.

### Fixed

- The audit report reader no longer drops a complete line at the start of its
  bounded tail window: when the file exceeds the 64 MiB read cap, the reader
  peeks at the byte before the window and only strips the first line when it
  may be partial (no preceding newline). A window that starts at a line
  boundary now summarizes every line it read.
- A failed audit directory creation degrades the same way an append failure
  does: the record is lost, the failure is logged, and the writer never
  throws. Previously the mkdir rejection propagated to the caller and stuck
  to the cached promise; the writer now logs, drops the record, and retries
  the mkdir on the next record.

## [1.3.2] - 2026-09-12

### Added

- The TUI overlay now covers pending reviews: an in-flight review renders in
  the overlay panel while it runs, with resolved results kept below, so the
  user sees what is being decided instead of only learning the outcome.
- A live host-regression harness exercises provider tools and end-to-end
  review decisions against a real server, guarding the reviewer transport and
  the deterministic brake paths outside unit tests.

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.28 and `@opentui/core`/`@opentui/solid`
  to 0.5.10, with `bun.lock` synchronized (dependency bumps only; no behavior
  change).
- The exact pending action now leads the reviewer evidence and reserves the
  head of the context budget, with actor, lineage, and intent sections
  following it — previously the action could be truncated away while context
  survived. Session lineage additionally records its origin (human root vs
  delegated), and whether the action evidence survived truncation is tracked
  explicitly so the reviewer judges a complete view of the action or the
  decision escalates.

### Fixed

- The redaction rule for auth-scheme tokens (`Bearer`/`Basic`/`Token`)
  treated the `-` in its character class as a range, so tokens containing
  dashes were never matched as a whole and could reach the reviewer
  unredacted; the dash is now a literal member of the class.
- Reviewer sessions now run in a scratch directory outside the project, so
  repository instructions (`AGENTS.md`, project config instructions, project
  MCP context) never enter the reviewer's system prompt; every tool is denied
  by a wildcard session permission rule that also covers MCP tools. If the
  isolated directory cannot be established, the review escalates to the human
  as a reviewer failure instead of running inside the project with degraded
  isolation.
- Automatic approval is now blocked while the trusted configuration is
  degraded or a material part of the pending action was elided from the
  evidence: invalid policy rules in trusted (global/inline) layers are
  rejected at load and keep auto-approval disabled until fixed, instead of a
  narrowed config silently permitting more.
- The shared per-directory git conversion-filter scan now parses
  NUL-delimited (`-z`) output, so a legal filter subsection containing a
  space (e.g. `[filter "a b"]`) is neutralized like any other instead of
  being mis-parsed and silently left active. A name containing `=` cannot be
  expressed through `-c` overrides, so it withholds the snapshot (fail
  closed) rather than arming the wrong key — same as the existing over-limit
  refusals.
- The deterministic emergency brake now peels `timeout`, `xargs`, and `watch`
  wrappers before judging the executable, so `timeout 5 curl …`, `watch -n 5
curl …`, and piped `xargs curl …` trip the secret-export brake and
  `timeout --signal=KILL 10s rm -rf /` trips root destruction. `timeout`
  skips its mandatory duration operand explicitly; benign commands under
  these wrappers (`watch ls`, `timeout 5 make`) stay quiet.
- Project config can no longer weaken trusted layers: null and wrong-type
  overrides are dropped instead of resetting defaults, the reviewer model
  and policy text are not project-settable, and malformed config files warn
  instead of silently degrading. User intent is attributed by session origin,
  so no child-session message counts as human authorization.
- Filesystem reads and writes in the decision path go through explicitly
  opened, verified descriptors: config layers are rejected when symlinked,
  non-regular, or oversized (a committed link to a FIFO or an endless source
  can no longer hang or exhaust startup); audit records are appended through
  a descriptor that refuses symlinked and non-regular targets and applies
  `0600` on creation; evidence file reads loop to completion so a short read
  is reported as truncated instead of partially included; and the audit
  report reader takes its size and bytes from the open descriptor instead of
  a racy stat-then-open pair.
- `opencode-permission-reviewer init` re-verifies each planned write against
  the current file before touching it: a file that drifted since planning
  (created, deleted, or turned malformed) aborts with a refusal instead of
  being merged or clobbered, new files are created exclusively, and backups
  claim their destination atomically instead of overwriting a collision.

## [1.3.1] - 2026-09-03

### Fixed

- The elapsed-time counter in the TUI review panel froze at its mount value:
  the elapsed text read no signal while evaluating, so the renderer evaluated
  it once and never again (the spinner kept animating, masking it). The text
  now reads the 250ms tick signal and advances for the lifetime of the panel,
  and negative clock skew is clamped. Regression-guarded by a headless render
  test that compiles the TUI with the same solid transform the host uses.

## [1.3.0] - 2026-09-01

### Added

- The reviewer now sees what the user answered in agent ask dialogs as scoped
  authorization evidence (`USER_ASK_DECISIONS` prompt section plus an additive
  `askDecisions` audit field; only the question and the selected option are
  captured). Configure with `askDecisions` (default `true`).

### Fixed

- The TUI overlay never rendered for npm-installed plugins: the app-slot
  factory rendered once at boot and never re-rendered, because it read no
  signal directly in its own scope. The factory now renders from direct signal
  reads, and `solid-js` is pinned to `@opentui/solid`'s exact peer so npm
  installs keep a single Solid runtime. Regression-guarded by headless slot
  contract tests and tarball-install checks.

## [1.2.4] - 2026-09-01

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.25 and `@opentui/core`/`@opentui/solid`
  to 0.5.9, with `bun.lock` synchronized (dependency bumps only; no behavior
  change).

## [1.2.3] - 2026-08-25

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.21, `@opentui/core`/`@opentui/solid`
  to 0.5.6, and `solid-js` to 1.9.15, with `bun.lock` synchronized
  (dependency bumps only; no behavior change). The OpenTUI updates pull in
  renderer fixes (stale mouse input, GNU Screen OSC 52 passthrough, Sixel
  fallback on Kitty).
- The live smoke harness now uses `opencode/mimo-v2.5-free` as its driver
  model after `opencode/deepseek-v4-flash-free` was retired from the gateway.

## [1.2.2] - 2026-08-20

### Fixed

- Text-mode reviews now re-prompt the reviewer once when the first response is
  missing, invalid, or unparseable, mirroring the auto-retry that `json_schema`
  mode already gets from OpenCode's `retryCount`. This absorbs the occasional
  flaky response from weaker models (e.g. `opencode-go/deepseek-v4-flash`) that
  previously escalated straight to "Manual review required". The retry is
  parsed with the same strict, fail-closed extractor, so it can never approve
  anything the first parse would not; a response that is still invalid after
  the retry escalates as before.
- Text-mode prompt now explicitly tells the reviewer not to echo the schema as
  an example (a schema copy plus a decision object in one response is
  ambiguous and escalates).

## [1.2.1] - 2026-08-18

### Changed

- Bumped `@opencode-ai/plugin` to 1.18.18 and `@opentui/core`/`@opentui/solid`
  to 0.5.3, with `bun.lock` synchronized (dependency bumps only; no behavior
  change).

## [1.2.0] - 2026-08-18

### Added

- New `outputFormat` config option (`json_schema` | `text`, default
  `json_schema`). `text` lets reviewer models that do not support OpenCode's
  `json_schema` structured-output format (e.g. `opencode-go/deepseek-v4-flash`)
  be used: the model emits its decision as plain JSON, which the plugin parses
  locally through the same strict `parseDecision` validation and
  `enforceDecision` invariants. Text-mode parsing is fail-closed: the response
  must be exactly one JSON object (optionally in a single code fence); any
  ambiguity escalates to a human. Text mode is safe but produces more
  escalations than structured output.

## [1.1.1] - 2026-08-08

### Fixed

- Fail-closed escalate→deny no longer invents a synthetic `ReviewDecision`
  (`risk_level: high`, `confidence: 1`) or a `reviewerOutcome` when no valid
  structured decision existed (timeout, invalid output, policy-manual, etc.).
  Real LLM `escalate` decisions keep `decision.outcome: "escalate"` under
  fail-closed deny.
- `ACTION_PURPOSE` now recovers prose from the exact assistant message that
  issued the tool call (`request.tool.messageID` / `callID`) before falling
  back to intent-derived evidence.
- Plugin no longer registers a no-op `tool.execute.after` hook; deprecated
  `annotateToolResult` remains exported for API compatibility.

## [1.1.0] - 2026-08-08

Non-interactive fail-closed mode and asymmetric agent feedback, without changing
the default interactive behavior.

### Added

- `escalationMode: "manual" | "deny"` (default `manual`). In `deny` mode every
  final internal escalation is converted to a reject with the original reason,
  so autonomous agents can run without human prompts while remaining fail-closed.
- Wired `riskPolicy.onInvalidDecision` and `riskPolicy.onReviewerFailure` so
  they harden invalid structured output and reviewer transport/timeout failures
  respectively (under `escalationMode: "manual"`). `escalationMode: "deny"`
  hardens every escalate path globally. Restrictive settings only block more.
- Central escalation disposition boundary (`applyEscalationDisposition`) applied
  after reviewer/policy/fail-safe produce `allow | deny | escalate`.
  `manual-superseded` is never converted.
- `ACTION_PURPOSE` evidence section in the reviewer prompt (agent-context →
  intent-derived → unavailable). Never invented; does not prove authorization.
- Additive audit/UI fields `reviewerOutcome` and `escalationDisposition` so
  reports and the TUI can distinguish an explicit deny from fail-closed
  escalate→deny (`schemaVersion` stays `2`).
- Trust-boundary clamps for `escalationMode` and risk-policy failure knobs
  (project config can only harden, never relax a trusted deny).

### Changed

- Approvals no longer annotate tool results. Allow is silent to the primary
  agent; deny still returns actionable feedback. `annotateToolResult` remains
  as a deprecated no-op for 1.x API compatibility.
- Reviewer system prompt version bumped to `2.1.0` (ACTION_PURPOSE guidance).
  Structured decision schema stays at version `2`.

### Fixed

- Partial project `riskPolicy` objects no longer wipe trusted
  `onInvalidDecision` / `onReviewerFailure` values back to defaults.

## [1.0.0] - 2026-08-07

The first stable release. The public configuration schema, the audit schema
(v2), and the OpenCode 1.x adapter contract are frozen for the 1.x line.

### Added

- Reference documentation: migration guide, threat model, policy reference,
  capability model, actor resolution, compatibility policy, and architecture
  decision records (`docs/`).
- Community health files: code of conduct, issue templates (bug report with
  adapter-diagnostics requirement, feature request with a safety checklist),
  pull-request template, and code owners.
- Release pipeline: tag-driven workflow that builds, publishes to npm with
  build provenance, generates SHA-256 checksums and a CycloneDX SBOM, and
  creates a GitHub Release with all artifacts attached (`.github/workflows/release.yml`).
- Security automation: CodeQL scan and Dependabot configuration.
- Coverage gate: `bun run test:coverage` enforces ≥ 90% global line coverage
  and 100% on safety-critical modules (decision, policy, emergency brake,
  event normalization, reply transport, redaction).

### Fixed

- TUI overlay renders again: the `./tui` export points at raw
  `dist/tui/tui.tsx` (copied by `scripts/copy-tui.ts`) instead of a prebundled
  JS file, so the OpenCode host compiles it with its own Solid/OpenTUI
  pipeline. The shipped TUI graph no longer pulls the server engine into the
  TUI process.
- Overlay selection no longer hides later reviews behind a stale manual toast:
  manual entries are excluded from the panel slot, in-flight reviews win over
  terminal results, and the start grace before "manual" is 15s (was 3s).
- UI status publishing treats the typed SDK `{ data, error }` resolve shape as
  a failure when `error` is set, and the declarative manual policy route emits
  a UI status. A failed `mode.push` no longer leaves the overlay half-registered.

### Changed

- Dropped the unused `@opentui/keymap` dependency.

## [0.9.0] - 2026-08-07

### Added

- Layered configuration: merges builtin defaults, global
  (`~/.config/opencode/permission-reviewer.jsonc`), project
  (`.opencode/permission-reviewer.jsonc`), and inline plugin options, with JSONC
  parsing support.
- Reviewer decision schema v2: `version: 2` is now required, and decisions must
  declare `scope_alignment` and `evidence_completeness`. In enforce mode, new
  deterministic gates escalate allows with misaligned scope or insufficient
  evidence. A model output that omits `version: 2` is rejected and routed to
  manual review, so a model that does not follow the v2 schema never produces an
  automatic decision.
- Audit schema v2: every record now carries `schemaVersion: 2`, `decisionSource`,
  an `actionHash` for cross-record correlation, per-phase timings, the reviewer
  model, evidence completeness, scope alignment, and actor
  `identitySource`/`confidence`. Capability and policy-trace objects remain
  additive, so v1 readers keep working.
- Isolated reply transport: permission replies flow through a dedicated module
  with a documented priority chain (public SDK reply with message, then public
  reply plus a feedback channel, then the authenticated raw transport, then
  refuse startup). Host capabilities are probed once at startup.
- Version gate: refuses to start against OpenCode v2-generation clients until
  their reply contract is verified.
- CLI subcommands via the `opencode-permission-reviewer` binary (no subcommand
  still runs `explain` for backward compatibility):
  - `doctor` — package/runtime versions, config sources with hashes, resolved
    model, policy mode and rule count, effective policy hash, audit-path
    writability.
  - `config print-effective` — resolved config and engine-equivalent policy hash.
  - `audit report` — summarizes the JSONL audit trail and flags unknown actors
    and records missing required fields.
- Public npm package: drops the private flag, points `main`/`types`/`exports` at
  the built `dist/` bundle, generates d.ts, rebuilds on install, and ships only
  `dist` plus docs (verified by a pack smoke test).
- TUI status publishing migrated to the typed v1 `client.tui.publish` API.
- Reviewer prompt v2.0.0 with new `EFFECTIVE_POLICY_SUMMARY`,
  `LOCAL_SESSION_CONTEXT`, and `REPOSITORY_CONTEXT` sections.

### Security

- Trust boundary: project config can no longer redirect or silence the audit
  trail (`auditPath`) or grant its own agent a higher-privilege profile
  (`actorProfiles`) — both are restricted to global/inline config.
- Project config can no longer downgrade a global `enforcementMode: "enforce"`
  to `observe`.
- Project policy rules are now combined with trusted (global/inline) rules
  instead of replacing them, so a repository can no longer erase a user's deny
  or manual rules by declaring an empty or narrower set.

### Changed

- Model decisions missing `version: 2` are rejected instead of defaulting
  missing v2 fields to unknown.

### Fixed

- Bare backtick command substitution (e.g. `echo \`whoami\``) is now correctly
  detected as dynamic instead of being treated as complete.
- Single-quoted literal strings (e.g. `echo 'literal $VAR'`) are no longer
  misdetected as dynamic.
- Malformed policy rule conditions no longer crash the engine — the rule is
  dropped defensively.
- JSONC trailing-comma stripping is now string-aware; `,}` or `,]` inside a
  string value is no longer corrupted.
- `audit report` expands `~` in `--path`, and `actionHash` excludes
  per-invocation tool IDs so identical commands correlate across runs.
- Importing the CLI module no longer runs the dispatcher, and the audit
  writability probe creates files with mode `0600`.

## [0.8.0] - 2026-08-06

### Added

- Static capability analysis for bash commands: structured facts for code
  execution, write effects, network, process side-effects, remote/git mutation,
  and privilege escalation, with heredoc bodies extracted before lexing and an
  honest completeness marker (complete / partial / opaque).
- Capability assessment threaded into the reviewer prompt as a new
  `CAPABILITY_ASSESSMENT` section and into the audit record as an additive
  capability snapshot.
- Declarative policy engine: evaluates capability and actor facts against
  declarative rules with most-restrictive resolution. Default rules ship empty,
  so observe mode produces zero behavior change.
- Enforce mode: manual/deny policy routes skip the LLM entirely; the emergency
  brake always runs first and is never weakened.
- `explain` CLI: dry-runs a bash command through the capability analyzer and
  policy engine without a running opencode, reading a permission request from a
  JSON fixture or stdin and printing the capability assessment and policy trace
  as JSON.
- Configurable risk × authorization matrix via `RiskPolicy` with conservative
  defaults that reproduce the previous behavior exactly, plus a
  `RepositoryTrust` type.
- Policy traces (effective policy hash, matched rules, final route, mode) in the
  audit record, with a counterfactual trace in observe mode.

## [0.7.0] - 2026-08-06

### Added

- Agent-aware context: the requesting tool's `agent`/`mode` is resolved from the
  session, walking parent sessions via the SDK with cycle/depth guards, and
  degrading honestly to "unknown" on any failure — a review always proceeds.
- Reviewer prompt sections `ACTOR_CONTEXT`, `SESSION_LINEAGE`,
  `DIRECT_USER_INTENT`, `DELEGATED_TASK`, and `EVIDENCE_COMPLETENESS` before
  `PENDING_PERMISSION`.
- Audit records gain an additive actor snapshot (identity completeness) and
  `rootSessionID`; the TUI shows the actor name.
- New config knobs: `enforcementMode` (default `observe`), `maxSessionDepth`,
  `maxParentSessions`, and `actorProfiles`.

### Changed

- Observe-only release: the decision schema and enforcement gates are
  untouched, so reviewer decisions do not change.

## [0.6.0] - 2026-08-06

### Changed

- Internal architecture boundary: the approval pipeline is extracted into a
  dedicated adapter, review coordinator, and evidence providers with
  byte-identical behavior — no user-facing behavior change versus 0.5.2.
- Audit records now carry an additive `schemaVersion: 1` (readers default
  missing values to 1).
- Tooling: ESLint 9, tsup ESM build, and Prettier are added; `bun run check`
  now runs format, lint, typecheck, tests, and build as a single gate.
