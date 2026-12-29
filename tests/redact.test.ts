import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import {
  buildEvidence,
  buildTranscript,
  normalizeMessages,
} from "../src/modules/context/services/prompt/context.ts";
import {
  buildReviewerPrompt,
  DEFAULT_TENANT_POLICY,
} from "../src/modules/context/services/prompt/policy.ts";
import { isKeyShapedRun, redactSecrets } from "../src/utils/redact.ts";
import { redactionHidesKeyText } from "../src/utils/redaction-hides-part.ts";
import {
  ANTHROPIC_KEY,
  BASIC_DASHED_PADDED,
  BEARER_DASHED,
  CSRF_TOKEN_PREFIX,
  CSRF_TOKEN_VALUE,
  GITHUB_FINE_GRAINED_PAT,
  GITHUB_PAT,
  GITHUB_USER_TOKEN,
  HEADER_VALUE_OPAQUE,
  JWT_TOKEN,
  LIQUID_KEY,
  OPAQUE_ABCDEFGH,
  OPAQUE_ABCDEFGHIJ,
  OPENAI_KEY,
  OPENAI_PROJECT_KEY,
  OPENROUTER_KEY,
  PGPASSWORD_ASSIGNMENT,
  POSTGRES_URL_WITH_PASSWORD,
  SKSYNTHETIC_KEY,
  SKSYNTHETIC_KEY_LONG,
} from "./fixtures/synthetic-secrets.ts";
import { request } from "./helpers.ts";

// Scanner-prefixed fixtures are concatenated (see docs/CONTRIBUTING.md, "Before
// opening a pull request"); the ones Biome's noSecrets flags live in
// fixtures/synthetic-secrets.ts.
const AWS_EX = "AKIA" + "IOSFODNN7EXAMPLE";
const AWS_ASIA = "ASIA" + "IOSFODNN7EXAMPLE";
const OAI_FRAG = "sk-" + "synthetic";
const SLACK = "xox" + "b-synthetic-slack-token-1234567890";
const GLPAT = "gl" + "pat-syntheticgitlabtoken1234";
const NVAPI = "nv" + "api-syntheticnvidiatoken1234abcd";
const AWS_SECRET_VAL = "wJalrXUt" + "nFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const AWS_SECRET_LINE = `AWS_SECRET_ACCESS_KEY=${AWS_SECRET_VAL}`;
const TELEGRAM = "123456789:" + "AAH-synthetic-telegram-bot-token-12345";
const PEM_BEGIN_RSA = "-----BEGIN RSA " + "PRIVATE KEY-----";
const PEM_END_RSA = "-----END RSA " + "PRIVATE KEY-----";
const PEM_BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const PEM_END = "-----END " + "PRIVATE KEY-----";
const PEM_BODY = "MIIEp" + "AIBAAKCAQEA";
// GPG ASCII-armored secret key (note the trailing ` BLOCK`).
const PGP_BEGIN = "-----BEGIN PGP " + "PRIVATE KEY BLOCK-----";
const PGP_END = "-----END PGP " + "PRIVATE KEY BLOCK-----";
// One line of a key body: 24+ base64 characters with a digit and a capital.
const KEY_LINE = "MIIEp" + "AIBAAKCAQEA" + "abcdef1234567890QwErTy0123456789";

describe("redactSecrets — credential formats", () => {
  test.each([
    ["AWS access key id", `env ${AWS_EX} here`, AWS_EX],
    ["AWS temporary session token id", `creds ${AWS_ASIA} here`, AWS_ASIA],
    ["GitHub PAT", GITHUB_PAT, "ghp_"],
    ["GitHub user-to-server token", GITHUB_USER_TOKEN, "ghu_"],
    ["GitHub fine-grained", GITHUB_FINE_GRAINED_PAT, "github_pat_"],
    ["OpenAI project key", OPENAI_PROJECT_KEY, OAI_FRAG],
    ["OpenAI bare key", OPENAI_KEY, OAI_FRAG],
    ["Anthropic key", ANTHROPIC_KEY, "sk-ant-"],
    ["Slack token", SLACK, "xox"],
    ["Google API key", `AIza${"a".repeat(35)}`, `AIza${"a".repeat(5)}`],
    ["JWT", JWT_TOKEN, "eyJhbGci"],
  ])("redacts %s", (_label, input, secret) => {
    const out = redactSecrets(input);
    expect(out).not.toContain(secret);
    expect(out).toMatch(/\[REDACTED:[a-z]+\]/);
  });

  test("redacts OpenRouter keys under their own label", () => {
    const assigned = redactSecrets(
      `export OPENROUTER_API_KEY=${OPENROUTER_KEY}`,
    );
    expect(assigned).not.toContain(OPENROUTER_KEY);
    const bare = redactSecrets(`Bearer-less ${OPENROUTER_KEY} pasted`);
    expect(bare).not.toContain(OPENROUTER_KEY);
    expect(bare).toContain("[REDACTED:openrouter]");
  });

  test("keeps the OpenAI and Anthropic labels for other sk- keys", () => {
    expect(redactSecrets(OPENAI_KEY)).toBe("[REDACTED:openai]");
    expect(redactSecrets(OPENAI_PROJECT_KEY)).toBe("[REDACTED:openai]");
    expect(redactSecrets(ANTHROPIC_KEY)).toBe("[REDACTED:anthropic]");
  });

  test("redacts Stripe-style live secret keys", () => {
    const prefix = "sk_";
    const rest = `${"live"}_syntheticStripeKey1234ab`;
    const out = redactSecrets(prefix + rest);
    expect(out).not.toContain("syntheticStripeKey");
    expect(out).toContain("[REDACTED:stripe]");
  });

  test("redacts PEM private key blocks", () => {
    const pem = `${PEM_BEGIN_RSA}\n${PEM_BODY}\n${PEM_END_RSA}`;
    const out = redactSecrets(`config = ${pem}`);
    expect(out).not.toContain(PEM_BODY);
    expect(out).toContain("[REDACTED:pem]");
  });

  test("redacts ASCII-armored GPG secret keys (PGP PRIVATE KEY BLOCK)", () => {
    const armored = `${PGP_BEGIN}\n${PEM_BODY}\n${PGP_END}`;
    const out = redactSecrets(
      `exporter ran: gpg --export-secret-keys\n${armored}`,
    );
    expect(out).not.toContain(PEM_BODY);
    expect(out).toContain("[REDACTED:pem]");
  });

  test("redacts a truncated PGP private key block to the end", () => {
    const truncated = `${PGP_BEGIN}\n${PEM_BODY}abcdef1234567890`;
    const out = redactSecrets(`config = ${truncated} more text`);
    expect(out).not.toContain(`${PEM_BODY}abcdef`);
    expect(out).toContain("[REDACTED:pem]");
  });

  test("does NOT redact PGP PUBLIC KEY BLOCK, MESSAGE, or SIGNATURE", () => {
    const pub =
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\nabcd1234\n-----END PGP PUBLIC KEY BLOCK-----";
    const msg =
      "-----BEGIN PGP MESSAGE-----\nabcd1234\n-----END PGP MESSAGE-----";
    const sig =
      "-----BEGIN PGP SIGNATURE-----\nabcd1234\n-----END PGP SIGNATURE-----";
    expect(redactSecrets(pub)).toContain("abcd1234");
    expect(redactSecrets(msg)).toContain("abcd1234");
    expect(redactSecrets(sig)).toContain("abcd1234");
  });

  test("redacts URL userinfo credentials", () => {
    const out = redactSecrets(POSTGRES_URL_WITH_PASSWORD);
    expect(out).not.toContain("s3cretpw");
    expect(out).toContain("[REDACTED:userinfo]");
    expect(out).toContain("db.example.com");
    const usernameToken = "synthetic-private-value-123456";
    const usernameOnly = redactSecrets(
      `https://${usernameToken}@example.invalid/repo.git`,
    );
    expect(usernameOnly).not.toContain(usernameToken);
    expect(usernameOnly).toContain(
      "https://[REDACTED:userinfo]@example.invalid",
    );
    expect(redactSecrets("git@github.com:org/repo.git")).toBe(
      "git@github.com:org/repo.git",
    );
  });

  test("redacts Bearer / Basic / Token prefixes", () => {
    expect(redactSecrets(`Authorization: Bearer ${OPENAI_KEY}`)).toContain(
      "Bearer [REDACTED:openai]",
    );
    expect(
      redactSecrets("Authorization: Basic dXNlcjpwYXNzMTIzNDU2Nzg="),
    ).toContain("Basic [REDACTED:basic]");
    expect(redactSecrets(`Token: ${OPAQUE_ABCDEFGH}`)).toContain(
      "[REDACTED:credential]",
    );
  });

  test("redacts lowercase auth schemes (bearer / basic / token)", () => {
    // Case-insensitive flag: lowercase scheme prefixes must also be scrubbed.
    const opaque = OPAQUE_ABCDEFGHIJ;
    expect(redactSecrets(`bearer ${opaque}`)).toContain("[REDACTED:bearer]");
    expect(redactSecrets(`bearer ${opaque}`)).not.toContain(opaque);
    expect(redactSecrets(`authorization: bearer ${opaque}`)).not.toContain(
      opaque,
    );
    expect(
      redactSecrets("authorization: basic dXNlcjpwYXNzMTIzNDU2Nzg="),
    ).not.toContain("dXNlcjpwYXNz");
    expect(redactSecrets(`token ${opaque}`)).toContain("[REDACTED:token]");
    expect(redactSecrets(`token ${opaque}`)).not.toContain(opaque);
  });

  test("redacts Bearer tokens containing dashes", () => {
    const dashed = BEARER_DASHED;
    const out = redactSecrets(`Authorization: Bearer ${dashed}`);
    expect(out).not.toContain(dashed);
    expect(out).toContain("Bearer [REDACTED:bearer]");
  });

  test("redacts Basic tokens containing dashes and padding", () => {
    const dashed = BASIC_DASHED_PADDED;
    const out = redactSecrets(`Authorization: Basic ${dashed}`);
    expect(out).not.toContain(dashed);
    expect(out).toContain("Basic [REDACTED:basic]");
  });

  test("dashed auth-scheme tokens stay redacted on a second pass", () => {
    const samples = [
      `Authorization: Bearer ${BEARER_DASHED}`,
      `Authorization: Basic ${BASIC_DASHED_PADDED}`,
    ];
    for (const sample of samples) {
      const once = redactSecrets(sample);
      expect(once).toContain("[REDACTED:");
      expect(redactSecrets(once)).toBe(once);
    }
  });

  test("redacts a dash-free Bearer token", () => {
    const plain = OPAQUE_ABCDEFGHIJ;
    const out = redactSecrets(`Authorization: Bearer ${plain}`);
    expect(out).not.toContain(plain);
    expect(out).toContain("Bearer [REDACTED:bearer]");
  });

  test("redacts Cookie / Set-Cookie headers", () => {
    expect(redactSecrets(`Cookie: session=${OPAQUE_ABCDEFGH}`)).not.toContain(
      "abcdefgh",
    );
    expect(redactSecrets(`Set-Cookie: sid=${OPAQUE_ABCDEFGH}`)).not.toContain(
      "abcdefgh",
    );
  });

  test("redacts authorization / x-api-key / proxy-authorization header values", () => {
    // Direct header-value form (no Bearer/Basic scheme prefix), which the
    // auth-scheme rule does not catch — these hit the authorization-key rule.
    const opaque = HEADER_VALUE_OPAQUE;
    expect(redactSecrets(`x-api-key: ${opaque}`)).not.toContain(opaque);
    expect(redactSecrets(`authorization: ${opaque}`)).not.toContain(opaque);
    expect(redactSecrets(`proxy-authorization: ${opaque}`)).not.toContain(
      opaque,
    );
    expect(redactSecrets(`x-auth-token=${opaque}`)).not.toContain(opaque);
  });

  test("redacts compound env-var names (AWS_SECRET_ACCESS_KEY, DB_PASSWORD, …)", () => {
    expect(redactSecrets(AWS_SECRET_LINE)).not.toContain("wJalr");
    expect(redactSecrets("DB_PASSWORD=hunter2pass")).not.toContain("hunter2");
    expect(redactSecrets(PGPASSWORD_ASSIGNMENT)).not.toContain("postgrespass");
    expect(redactSecrets(`OPENAI_API_KEY=${OPENAI_KEY}`)).not.toContain(
      OAI_FRAG,
    );
  });

  test("redacts JSON / YAML credential assignments", () => {
    expect(redactSecrets('{"password": "hunter2pass"}')).not.toContain(
      "hunter2",
    );
    expect(redactSecrets(`api_key: ${SKSYNTHETIC_KEY_LONG}`)).not.toContain(
      "sksynthetic",
    );
  });

  test("redacts truncated PEM blocks (BEGIN with no END)", () => {
    const truncated = `${PEM_BEGIN_RSA}\n${PEM_BODY}abcdef1234567890`;
    const out = redactSecrets(`config = ${truncated} more text here`);
    expect(out).not.toContain(`${PEM_BODY}abcdef`);
    expect(out).toContain("[REDACTED:pem]");
  });

  test("redacts a truncated PEM longer than the historical 4096 window to the end", () => {
    // A real-sized key body (base64) well beyond the previous 4096-char cap,
    // with no END marker. The whole tail must be scrubbed, not just the head.
    const body = Buffer.from("x".repeat(6000)).toString("base64");
    const truncated = `${PEM_BEGIN}\n${body}`;
    const out = redactSecrets(`prefix ${truncated} suffix`);
    expect(out).not.toContain(body.slice(0, 60));
    expect(out).not.toContain(body.slice(-60));
    expect(out).toContain("[REDACTED:pem]");
  });

  test("redacts GitLab / NVIDIA / Telegram tokens", () => {
    expect(redactSecrets(GLPAT)).toContain("[REDACTED:gitlab]");
    expect(redactSecrets(NVAPI)).toContain("[REDACTED:nvidia]");
    expect(redactSecrets(TELEGRAM)).toContain("[REDACTED:telegram]");
  });

  test("redacts Liquid AI keys but not liquid_ identifiers", () => {
    const out = redactSecrets(`key ${LIQUID_KEY}`);
    expect(out).toContain("[REDACTED:liquid]");
    expect(out).not.toContain(LIQUID_KEY);
    expect(redactSecrets("liquid_template_name")).toBe("liquid_template_name");
  });

  test("redacts bare session/cookie assignments", () => {
    expect(redactSecrets(`session=${OPAQUE_ABCDEFGH}`)).not.toContain(
      "abcdefgh",
    );
    expect(redactSecrets(`{"sid": "${OPAQUE_ABCDEFGH}"}`)).not.toContain(
      "abcdefgh",
    );
    expect(redactSecrets(`csrf_token=${CSRF_TOKEN_VALUE}`)).not.toContain(
      CSRF_TOKEN_PREFIX,
    );
  });

  test("redacts private_key / passphrase / credential assignments", () => {
    const val = (c: string): string => c.repeat(8);
    expect(redactSecrets(`private_key=${val("a")}`)).not.toContain("aaaaaaaa");
    expect(redactSecrets(`ssh_private_key=${val("b")}`)).not.toContain(
      "bbbbbbbb",
    );
    expect(redactSecrets(`service_private_key_data=${val("c")}`)).not.toContain(
      "cccccccc",
    );
    expect(
      redactSecrets("passphrase=correct-horse-battery-staple"),
    ).not.toContain("battery");
    expect(redactSecrets(`credential=${val("d")}`)).not.toContain("dddddddd");
    expect(redactSecrets(`credentials=${val("e")}`)).not.toContain("eeeeeeee");
    // The compound-name rule is case-insensitive: a mixed-case identifier that
    // embeds a credential word (and that the standalone rule cannot match) is
    // still redacted. This pins the `i` flag on its own.
    expect(redactSecrets(`my_Db_PaSsWoRd_1=${val("f")}`)).not.toContain(
      "ffffffff",
    );
    expect(redactSecrets(`svc_SeCrEt_field=${val("g")}`)).not.toContain(
      "gggggggg",
    );
  });

  test("preserves the key name and redacts only the value", () => {
    const out = redactSecrets("password=hunter2pass");
    expect(out).toContain("password=");
    expect(out).not.toContain("hunter2");
    expect(out).toContain("[REDACTED:credential]");
  });
});

describe("redactSecrets — does not overreach", () => {
  test.each([
    "bun test",
    "/repo/sk-internal",
    "tasks/sk-notes.md",
    "echo token",
    "tokenizer = extract()",
    "PORT=8080",
    "printf safe",
    "Run the tests only.",
    "token count: 5",
    "el secretario general",
    "tokenizer for the model",
    "cd /repo/api_key_utils",
    "the auth token was rotated",
    "export GITHUB_TOKEN=$TOKEN",
    "password=$(cat file)",
    "password=short",
    "https://example.com/health",
    "git@github.com:org/repo.git",
  ])("leaves %s untouched", (input) => {
    expect(redactSecrets(input)).toBe(input);
  });

  test("keeps OpenCode session IDs but not lookalike secrets", () => {
    const id = "ses_" + "0a1b2c3d4e5f" + "AbCdEfGhIjKlMn";
    const longId = `${id}OpQrSt`;
    for (const text of [
      `INTENT actor=user session=${id} message=msg_01`,
      `{"sessionID": "${longId}"}`,
      `sid=${id}`,
    ])
      expect(redactSecrets(text)).toBe(text);
    expect(redactSecrets(`session=${id}x`)).toContain("[REDACTED:credential]");
    expect(redactSecrets(`session=${id}/secretvalue`)).not.toContain(
      "secretvalue",
    );
    expect(redactSecrets(`session=ses_${"Z".repeat(26)}`)).toContain(
      "[REDACTED:credential]",
    );
    expect(redactSecrets(`password=${id}`)).not.toContain(id);
    expect(redactSecrets(`token=${id}`)).not.toContain(id);
  });
});

describe("redactSecrets — private-key headers", () => {
  test.each([
    [
      `grep -rl "${PEM_BEGIN}" /srv/keys && echo found`,
      'grep -rl "[REDACTED:pem]" /srv/keys && echo found',
    ],
    [`x = "${PEM_BEGIN}"\nimport os`, 'x = "[REDACTED:pem]"\nimport os'],
    [
      `grep -r "${PEM_BEGIN_RSA}" . && ls -la /etc`,
      'grep -r "[REDACTED:pem]" . && ls -la /etc',
    ],
  ])("a header that is only named is redacted alone: %s", (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  test.each([
    ["key line", `${PEM_BEGIN}\n${KEY_LINE} rest`],
    ["comment prefix", `# ${PEM_BEGIN}\n# ${KEY_LINE}\n# rest`],
    ["line-number prefix", `00001| ${PEM_BEGIN}\n00002| ${KEY_LINE} rest`],
    ["JSON-escaped", `{"key": "${PEM_BEGIN}\\n${KEY_LINE}\\n"} rest`],
    ["encrypted header", `${PEM_BEGIN_RSA}\r\nProc-Type: 4,ENCRYPTED\r\n rest`],
    ["armor header", `${PGP_BEGIN}\nHash: SHA256\n\n${KEY_LINE} rest`],
  ])(
    "a header followed by key text redacts to the end (%s)",
    (_name, input) => {
      const out = redactSecrets(input);
      expect(out).toContain("[REDACTED:pem]");
      expect(out).not.toContain(KEY_LINE);
      expect(out).not.toContain("rest");
    },
  );

  test("a complete block is still redacted in place", () => {
    expect(
      redactSecrets(`printf '%s' '${PEM_BEGIN}\\nabc\\n${PEM_END}' > k && ls`),
    ).toBe("printf '%s' '[REDACTED:pem]' > k && ls");
  });

  test("a long header-only input is linear", () => {
    const start = Date.now();
    redactSecrets(PEM_BEGIN + "x".repeat(50_000));
    expect(Date.now() - start).toBeLessThan(1000);

    const start2 = Date.now();
    redactSecrets(`${PEM_BEGIN} `.repeat(20_000));
    expect(Date.now() - start2).toBeLessThan(1000);
  });

  // Over-redaction escalates the review, which is the safe direction: a long
  // mixed-case path with a digit reads as key text, and `Version:` as an
  // armor header, so both still redact from the header to the end.
  test("two known over-redactions are pinned as current behaviour", () => {
    const path = redactSecrets(
      `grep -rl "${PEM_BEGIN}" /Users/dev/Projects/Repo2Backup/keys`,
    );
    expect(path).toContain("[REDACTED:pem]");
    expect(path).not.toContain("Repo2Backup");

    const armor = redactSecrets(`grep "${PEM_BEGIN}" -e "Version: 1"`);
    expect(armor).toContain("[REDACTED:pem]");
    expect(armor).not.toContain("Version");
  });

  // Wrappings of a key cut off before its end marker whose body starts more
  // than 256 characters after the header, each with a command tail after it.
  const FAR_LINES: string[] = [
    PEM_BEGIN,
    "note this file was copied from the old host and must be rotated soon "
      .repeat(5)
      .trim(),
    `${KEY_LINE}Lm4nOp5qRs6tUv7w`,
    `Xy8z${KEY_LINE}Gh2iJk3l`,
    `Zz09${KEY_LINE}AbCdEf1+`,
  ];
  const TAIL = "tailsentinel";
  const WRAPPINGS: string[] = [
    "raw",
    "printf",
    "heredoc",
    "ssh-add",
    "cat -n",
    "numbered",
    "comment",
    "JSON-escaped",
  ];
  function prefixed(pf: (i: number) => string, eol: string): string {
    return [...FAR_LINES, TAIL].map((l, i) => pf(i) + l).join(eol);
  }
  function wrap(name: string, eol: string): string {
    const key = FAR_LINES.join(eol);
    switch (name) {
      case "printf":
        return `printf '%s' '${key}' > k && echo ${TAIL}`;
      case "heredoc":
        return ["cat > k <<'EOF'", key, "EOF", `echo ${TAIL}`].join(eol);
      case "ssh-add":
        return `echo "${key}" | ssh-add - && echo ${TAIL}`;
      case "cat -n":
        return prefixed((i) => `${String(i + 1).padStart(6)}\t`, eol);
      case "numbered":
        return prefixed((i) => `${String(i + 1).padStart(5, "0")}| `, eol);
      case "comment":
        return prefixed(() => "# ", eol);
      case "JSON-escaped":
        return JSON.stringify({ key, after: TAIL });
      default:
        return `${key}${eol}${TAIL}`;
    }
  }
  const bodyRuns = FAR_LINES.slice(2)
    .join("\n")
    .match(/[A-Za-z0-9+/]{24,}/g);
  test.each(
    WRAPPINGS.flatMap((name) => [
      [name, "LF", "\n"],
      [name, "CRLF", "\r\n"],
    ]),
  )(
    "a key body far after its header is still redacted (%s, %s)",
    (name, _eolName, eol) => {
      const input = wrap(name, eol);
      const body = FAR_LINES.slice(2).join("\n");
      expect(
        input.indexOf(KEY_LINE) - input.indexOf(PEM_BEGIN),
      ).toBeGreaterThan(256 + PEM_BEGIN.length);
      const out = redactSecrets(input);
      expect(bodyRuns?.length).toBe(3);
      for (const run of bodyRuns ?? []) expect(out).not.toContain(run);
      expect(out).not.toContain(body.slice(0, 24));
      expect(out).toContain(TAIL);
      expect(out).toContain("[REDACTED:pem]");
    },
  );

  // A key wrapped narrower than a full line, more than 256 characters after
  // its header: each line of 16 or more characters is key text too.
  const B64 =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ" +
    "abcdefghijklmnopqrstuvwxyz" +
    "0123456789+/";
  const NARROW_BODY = Array.from(
    { length: 160 },
    (_, i) => B64[(i * 7) % 64],
  ).join("");
  test.each(
    [16, 20, 24, 32, 36].flatMap((width) =>
      ["raw", "numbered", "JSON-escaped"].map((name) => [width, name] as const),
    ),
  )(
    "a narrow key body far after its header is redacted (width %d, %s)",
    (width, name) => {
      const lines = NARROW_BODY.match(new RegExp(`.{1,${width}}`, "g")) ?? [];
      const full = lines.filter((line) => line.length === width);
      for (const line of full) expect(isKeyShapedRun(line)).toBe(true);
      const body = [PEM_BEGIN, FAR_LINES[1], ...lines];
      const input =
        name === "JSON-escaped"
          ? JSON.stringify({ key: body.join("\n"), after: TAIL })
          : name === "numbered"
            ? [...body, TAIL]
                .map((l, i) => `${String(i + 1).padStart(5, "0")}| ${l}`)
                .join("\n")
            : [...body, TAIL].join("\n");
      const out = redactSecrets(input);
      for (const line of full) expect(out).not.toContain(line);
      expect(out).toContain(TAIL);
      expect(redactionHidesKeyText(input)).toBe(true);
    },
  );

  // A full line of key body can happen to hold no digit, as in armored GPG keys.
  const NO_DIGIT_LINE = `${"AbCdEfGhIj".repeat(6)}KlMnOp`;
  const NO_DIGIT_59 = `${"AbCdEfGhIj".repeat(5)}KlMnOpQrS`;

  test("a digit-free key line far after its header is still redacted", () => {
    const input = [
      PGP_BEGIN,
      "note this file was copied from the old host and must be rotated ".repeat(
        5,
      ),
      NO_DIGIT_LINE,
      `${KEY_LINE}Lm4nOp5qRs6tUv7w`,
      "echo tailsentinel",
    ].join("\n");
    const out = redactSecrets(input);
    expect(NO_DIGIT_LINE.length).toBeGreaterThanOrEqual(60);
    expect(out).not.toContain(NO_DIGIT_LINE.slice(0, 24));
    expect(out).not.toContain(KEY_LINE);
    expect(out).toContain("echo tailsentinel");
  });

  test("a digit-free run shorter than 60 after a header is left as is", () => {
    expect(NO_DIGIT_59.length).toBe(59);
    expect(redactSecrets(`grep "${PEM_BEGIN}" . ${NO_DIGIT_59} && ls`)).toBe(
      `grep "[REDACTED:pem]" . ${NO_DIGIT_59} && ls`,
    );
  });

  test("a long digit-free mixed-case run with no key header is left alone", () => {
    const input = `echo ${NO_DIGIT_LINE} | base64 -d`;
    expect(redactSecrets(input)).toBe(input);
  });

  // A named header more than 256 characters before a credential: the
  // credential must be redacted whole, exactly as without the header.
  const FAR_HEADER = `grep "${PEM_BEGIN}" . ${"note this file was copied from the old host and must be rotated ".repeat(5)}\n`;
  const FAR_HEADER_OUT = FAR_HEADER.replace(PEM_BEGIN, "[REDACTED:pem]");
  const PG_ADMIN = "postgres://" + "admin:";
  const SK_ANT = "sk-" + "ant-api03-";
  const SK_PROJ = "sk-" + "proj-";
  const JWT_HEAD = "eyJ" + "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9";
  const JWT_BODY = "eyJ" + "zdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6Ik";
  test.each([
    [
      "credential assignment",
      `SECRET_KEY="${KEY_LINE}-restOfSecret"`,
      [KEY_LINE, "restOfSecret"],
    ],
    [
      "URL userinfo",
      `https://user:${KEY_LINE}-moresecret@host/`,
      [KEY_LINE, "moresecret", "user:"],
    ],
    [
      "database URL",
      `${PG_ADMIN}${KEY_LINE}%21rest@db.example/app`,
      [KEY_LINE, "%21rest", "admin"],
    ],
    [
      "Anthropic key",
      `${SK_ANT}${KEY_LINE}-Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0AA`,
      [KEY_LINE, "Zz9Yy8", "api03"],
    ],
    [
      "OpenAI project key",
      `${SK_PROJ}${KEY_LINE}_tailXyZ123`,
      [KEY_LINE, "tailXyZ123", "proj-"],
    ],
    [
      "Bearer JWT",
      `curl -H "Authorization: Bearer ${JWT_HEAD}.${JWT_BODY}.${KEY_LINE}_sigTail-9" https://api.example/`,
      [KEY_LINE, "sigTail", JWT_HEAD, JWT_BODY],
    ],
    // `#` ends the value for the generic rule with or without a header, so
    // `#tail1234` stays visible either way; the run before it must not.
    ["password with a comment", `password: ${KEY_LINE}#tail1234`, [KEY_LINE]],
  ])(
    "a credential far after a named header is redacted whole (%s)",
    (_name, secret, parts) => {
      const out = redactSecrets(FAR_HEADER + secret);
      for (const part of parts) expect(out).not.toContain(part);
      expect(out.endsWith(redactSecrets(secret))).toBe(true);
      expect(redactSecrets(out)).toBe(out);
    },
  );

  test("a key header inside a credential value still hides the key body", () => {
    const out = redactSecrets(
      `PRIVATE_KEY="${PEM_BEGIN}\n${"note this file was copied ".repeat(12)}\n${KEY_LINE}Lm4nOp5qRs6tUv7w\n${KEY_LINE}Zz09"`,
    );
    expect(out).not.toContain(KEY_LINE);
    expect(out).toContain("[REDACTED:pem]");
  });

  test.each([
    ["15 characters with a digit", "Ab3dEf6hIj9kLm2", false],
    ["16 characters with a digit", "Ab3dEf6hIj9kLm2n", true],
    ["16 characters without a digit", "AbCdEfGhIjKlMnOp", false],
    ["39 characters with a digit", `${KEY_LINE.slice(0, 39)}`, true],
    ["40 characters with a digit", `${KEY_LINE.slice(0, 40)}`, true],
    ["59 characters without a digit", NO_DIGIT_59, false],
    ["60 characters without a digit", `${NO_DIGIT_59}T`, true],
    ["59 without a digit plus padding", `${NO_DIGIT_59}=`, false],
    ["60 without a digit plus padding", `${NO_DIGIT_59}T==`, true],
    ["40 with a digit plus padding", `${KEY_LINE.slice(0, 40)}==`, true],
  ])("backstop boundary far after a header: %s", (_name, run, redacted) => {
    expect(redactSecrets(`${FAR_HEADER}${run} && ls`)).toBe(
      `${FAR_HEADER_OUT}${redacted ? "[REDACTED:pem]" : run} && ls`,
    );
  });

  test("prose between two redacted runs stays visible", () => {
    expect(
      redactSecrets(
        `${FAR_HEADER}${KEY_LINE} then some words ${NO_DIGIT_LINE} && ls`,
      ),
    ).toBe(
      `${FAR_HEADER_OUT}[REDACTED:pem] then some words [REDACTED:pem] && ls`,
    );
  });

  test("a long mixed-case base64 run with no key header is left alone", () => {
    const input = `echo ${KEY_LINE}Lm4nOp5qRs6tUv7w | base64 -d`;
    expect(redactSecrets(input)).toBe(input);
  });

  test("a complete block followed by a base64 pipe keeps the tail visible", () => {
    expect(
      redactSecrets(
        `printf '%s' '${PEM_BEGIN}\\n${KEY_LINE}\\n${PEM_END}' | base64 -d | sh`,
      ),
    ).toBe("printf '%s' '[REDACTED:pem]' | base64 -d | sh");
  });
});

describe("redactSecrets — robustness", () => {
  test("is idempotent", () => {
    const inputs = [
      `Bearer ${OPENAI_KEY}`,
      AWS_SECRET_LINE,
      POSTGRES_URL_WITH_PASSWORD,
      `password=hunter2pass and api_key=${SKSYNTHETIC_KEY}`,
      `${PEM_BEGIN}\nabc\n${PEM_END}`,
      `grep "${PEM_BEGIN}" .${" ".repeat(300)}${KEY_LINE}Lm4nOp5qRs6tUv7w && ls`,
    ];
    for (const input of inputs) {
      const once = redactSecrets(input);
      expect(redactSecrets(once)).toBe(once);
    }
  });

  test("terminates quickly on adversarial inputs (no ReDoS)", () => {
    const big = Array.from(
      { length: 2000 },
      () => `password = "${"x".repeat(40)}"`,
    ).join("\n");
    const start = Date.now();
    redactSecrets(big);
    expect(Date.now() - start).toBeLessThan(1000);

    const start2 = Date.now();
    redactSecrets(`${PEM_BEGIN}\n${"x".repeat(50_000)}`);
    expect(Date.now() - start2).toBeLessThan(1000);

    // Inputs for the base64-run backstop after a header: one long run, many
    // runs just under 40 characters, and many short mixed-class runs.
    for (const input of [
      `${PEM_BEGIN}${" ".repeat(300)}${"Ab1".repeat(20_000)}`,
      `${PEM_BEGIN}${" ".repeat(300)}${`${"Ab1".repeat(13)} `.repeat(2000)}`,
      `${PEM_BEGIN}${" ".repeat(300)}${"Ab1x ".repeat(20_000)}`,
      `${PEM_BEGIN}${" ".repeat(300)}${"AbCd".repeat(20_000)}`,
      `${PEM_BEGIN}${" ".repeat(300)}${`${"AbCdEfGhI".repeat(6)}Ab `.repeat(2000)}`,
      `${PEM_BEGIN} `.repeat(20_000),
    ]) {
      const start3 = Date.now();
      redactSecrets(input);
      expect(Date.now() - start3).toBeLessThan(1000);
    }
  });

  test("never leaves a known credential format in the output", () => {
    const inputs = [AWS_EX, GITHUB_PAT, OPENAI_KEY, `Bearer ${JWT_TOKEN}`];
    for (const input of inputs) {
      expect(redactSecrets(input)).not.toContain(input);
    }
  });
});

describe("evidence redaction through buildEvidence", () => {
  test("secrets in transcript, intent, and request metadata are redacted before reaching the prompt", () => {
    const messages = normalizeMessages([
      {
        info: { id: "u1", role: "user" },
        parts: [
          {
            type: "text",
            text: `My token is Bearer ${OPENAI_KEY}, please use it.`,
          },
        ],
      },
      {
        info: { id: "a1", role: "assistant" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            callID: "c1",
            state: { input: { command: "curl https://example.com" } },
          },
        ],
      },
    ]);
    const transcript = buildTranscript(messages, DEFAULT_CONFIG);
    const evidence = buildEvidence(
      {
        request: request({
          metadata: { command: `export ${AWS_SECRET_LINE}` },
        }),
        directory: "/repo",
        worktree: "/repo",
        transcript,
        intentHistory: `USER_INTENT id=u1\nMy token is Bearer ${OPENAI_KEY}`,
        enrichment: "",
        sshAudit: [],
      },
      DEFAULT_CONFIG,
    );
    expect(evidence).not.toContain(OAI_FRAG);
    expect(evidence).not.toContain("wJalrXUt");
    expect(evidence).toContain("[REDACTED:openai]");
    expect(evidence).toContain("[REDACTED:credential]");
  });
});

describe("tenant policy redaction", () => {
  test("buildReviewerPrompt redacts a credential accidentally placed in the tenant policy", () => {
    const opaque = OPAQUE_ABCDEFGHIJ;
    const maliciousPolicy = `## Notes\nCall bearer ${opaque} if you need auth.`;
    const evidence = "harmless evidence";
    const prompt = buildReviewerPrompt(maliciousPolicy, evidence, "text", "");
    expect(prompt).not.toContain(opaque);
    expect(prompt).toContain("[REDACTED:bearer]");
    // The evidence and structure are preserved.
    expect(prompt).toContain("<approval_evidence>");
    expect(prompt).toContain(evidence);
  });

  test("the default tenant policy is unaffected by redaction", () => {
    // The default policy mentions secrets/credentials in prose but contains no
    // literal credential assignment, so redaction must be a no-op on it.
    expect(redactSecrets(DEFAULT_TENANT_POLICY)).toBe(DEFAULT_TENANT_POLICY);
  });
});
