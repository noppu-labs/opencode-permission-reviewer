import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeScriptContent } from "../src/modules/evidence/files/evidence-signals.ts";
import { enrichLocalScriptEvidence } from "../src/modules/evidence/local-script/local-script-evidence.ts";
import { enrichSshEvidence } from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { evidenceJson } from "../src/utils/evidence-json.ts";
import { request } from "./helpers.ts";

const joined = (...parts: string[]): string => parts.join("");
const LETTERS = joined("aB1cD2eF3gH4", "iJ5kL6mN7oP8");
const SPECIAL = ["^", '"', "|", "`", "{", "}", "\\", "'", "<", ">", "$", "%"];
/** A synthetic value with `mark` in it, in two parts. */
const values = SPECIAL.map((mark) => ({
  mark,
  value: joined("Zq8Wv3Kx7Jp2", mark, "Lm9Rt5Yb1Nc4"),
}));

/** `VALUE` stands for the synthetic value. */
const FORMS: Array<[string, string]> = [
  ["a password in a URL", "curl https://deploy:VALUE@h.test/x"],
  ["a user in a URL", "curl http://VALUE@h.test/x"],
  ["the same in quotes", 'git clone "https://ci:VALUE@h.test/r.git"'],
  ["a query token", "curl https://h.test/x?token=VALUE"],
  ["a later query key", 'curl "https://h.test/x?a=1&api_key=VALUE"'],
  ["an assigned URL", "API_TOKEN=https://h.test/VALUE"],
  ["a password that is a URL", "password: https://h.test/VALUE"],
];
const KEYS = [
  joined("AK", "IA", "Q1W2E3R4T5Y6U7I8"),
  joined("gl", "pat-", LETTERS),
  joined("xo", "xb-", LETTERS),
  joined("AI", "za", LETTERS, LETTERS).slice(0, 39),
];

let directory = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "signal-urls-")));
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

/** The evidence of a script that is redirected, piped and run here. */
async function evidenceOf(content: string): Promise<string[]> {
  await writeFile(join(directory, "u.sh"), content);
  const of = (command: string): ReturnType<typeof request> =>
    request({ patterns: [command], metadata: { command } });
  const ssh = async (command: string, max = 24_000): Promise<string> =>
    (await enrichSshEvidence(of(command), directory, directory, max)).text;
  const local = await enrichLocalScriptEvidence(
    of("bash u.sh"),
    directory,
    directory,
    24_000,
  );
  return [
    await ssh("ssh h bash < u.sh"),
    await ssh("ssh h bash < u.sh", 1500),
    await ssh("cat u.sh | ssh h bash"),
    local.text,
  ];
}

/** The runs of 6 characters of `value` that are in `text` and not in what the
 *  evidence shows of `content`. */
function runsShown(value: string, content: string, text: string): string[] {
  const shown = evidenceJson(content);
  return Array.from({ length: value.length - 5 }, (_, at) =>
    value.slice(at, at + 6),
  ).filter((run) => text.includes(run) && !shown.includes(run));
}

describe("the URLs in the signals of a script", () => {
  test.each(FORMS)(
    "%s keeps no part that the content redacts",
    async (_name, form) => {
      for (const { mark, value } of values) {
        const content = `set -e\n${form.replace("VALUE", () => value)}\n${"echo hello world\n".repeat(100)}`;
        for (const [at, text] of (await evidenceOf(content)).entries())
          expect([mark, at, runsShown(value, content, text)]).toEqual([
            mark,
            at,
            [],
          ]);
      }
    },
  );

  test("nor with any character at any place in a value", () => {
    const base = joined("Zq8Wv3Kx7Jp2", "Lm9Rt5Yb1Nc4");
    const marks = Array.from({ length: 95 }, (_, at) =>
      String.fromCharCode(32 + at),
    ).concat("\t", "\n", "\r\n");
    const found: string[] = [];
    for (const [name, form] of FORMS)
      for (const mark of marks)
        for (let at = 0; at <= base.length; at += 1) {
          const value = `${base.slice(0, at)}${mark}${base.slice(at)}`;
          const content = `${form.replace("VALUE", () => value)}\nls\n`;
          const urls = analyzeScriptContent(content).outboundUrls.join(" ");
          if (runsShown(value, content, urls).length > 0)
            found.push(`${name} ${JSON.stringify(mark)} ${at}`);
        }
    expect(found).toEqual([]);
  });

  test("nor does one with a key in it", async () => {
    for (const key of KEYS) {
      const content = `curl https://h.test/${key}/x\n`;
      for (const text of await evidenceOf(content))
        expect(text).not.toContain(key.slice(4, 12));
    }
  });

  test("the host stays, with the mark of the redaction", () => {
    const { outboundUrls } = analyzeScriptContent(
      `curl https://ci:${LETTERS}^x@h.test/a\ncurl https://i.test/?token=${LETTERS}`,
    );
    expect(outboundUrls).toEqual([
      "https://[REDACTED:userinfo]@h.test/a",
      "https://i.test/?token=[REDACTED:credential]",
    ]);
  });

  test.each([
    ["TOKEN_URL=https://h.test/x", "https://h.test"],
    ['API_TOKEN="https://a.h.test:8443/x?y=1#z"', "https://a.h.test:8443"],
    ["password: 'http://10.0.0.1/x'", "http://10.0.0.1"],
    ["API_TOKEN=https://h.test", "https://h.test"],
    ["(API_TOKEN=https://h.test/x)", "https://h.test"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    ['API_TOKEN_URL="https://h.test/realms/${REALM}/token"', "https://h.test"],
    ["TOKEN_URL=https://h.test/x;y|z^\\{`\t\"'", "https://h.test"],
    ["TOKEN_URL=https://h.test#a\tb", "https://h.test"],
    ["TOKEN_URL=http://localhost:9000/x", "http://localhost:9000"],
  ])("%s keeps its scheme and host", (line, origin) => {
    const content = `curl https://a.test/1\n${line}\ncurl https://b.test/2\n`;
    expect(analyzeScriptContent(content).outboundUrls).toEqual([
      "https://a.test/1",
      origin,
      "https://b.test/2",
    ]);
  });

  test.each([
    ["a user", `API_TOKEN=https://${LETTERS}@h.test/x`],
    ["a password with a quote", `API_TOKEN=https://ci.${LETTERS}"x@h.test/x`],
    ["a host with one label", `API_TOKEN=https://${LETTERS}/x`],
    ["an @ after its path", `API_TOKEN=https://ci.${LETTERS}:443/x|y@h.test/x`],
    ["another character after it", `API_TOKEN=https://ci.${LETTERS}^x`],
    ["an expansion after it", `API_TOKEN=https://ci.${LETTERS}$H/x`],
    ["an expansion in the host", `API_TOKEN=https://$H.${LETTERS}.test/x`],
    ["a key in the host", `API_TOKEN=https://${KEYS[0]}.h.test/x`],
  ])("a URL with %s has no certain host", (_name, line) => {
    const { outboundUrls } = analyzeScriptContent(`${line}\n`);
    expect(outboundUrls.join()).not.toContain(LETTERS);
    expect(outboundUrls.join()).not.toContain(KEYS[0] ?? "");
  });

  test("a host with a tab after it is not certain", () => {
    const { outboundUrls } = analyzeScriptContent(
      "curl https://ci.Part1\tPart2@h.test/x\n",
    );
    expect(outboundUrls.join(" ")).not.toContain("Part1");
  });

  test("the first eight URLs all keep their host", () => {
    const hosts = Array.from({ length: 10 }, (_, at) => `https://u${at}.test`);
    const content = hosts.map((url) => `API_TOKEN=${url}/x`).join("\n");
    expect(analyzeScriptContent(content).outboundUrls).toEqual(
      hosts.slice(0, 8),
    );
  });

  test("a host is not cut off by later URLs that are redacted in part", () => {
    const lines = Array.from({ length: 16 }, (_, at) =>
      at < 8
        ? `API_TOKEN=https://u${at}.test/x`
        : `curl https://u:p@v${at}.test`,
    );
    const { outboundUrls } = analyzeScriptContent(lines.join("\n"));
    for (let at = 0; at < 8; at += 1)
      expect(outboundUrls).toContain(`https://u${at}.test`);
  });

  test("a later URL takes no place of an earlier one", () => {
    const urls = Array.from({ length: 10 }, (_, at) => `https://u${at}.test/`);
    const content = `API_TOKEN=https://u:p@h.test/x\ncurl ${urls.join(" ")}\n`;
    expect(analyzeScriptContent(content).outboundUrls).toEqual(
      urls.slice(0, 7),
    );
  });

  test("other URLs stay as they are written", () => {
    const urls = [
      "https://a.test",
      "http://b.test:8080/x?q=1&r=[2]#top",
      "https://c.test/(d)/e;f=$G",
      "https://d.test/%7Eu/*",
    ];
    const content = `curl ${urls[0]}\n\tget("${urls[1]}")\\\n"${urls[2]}" \u00e9 <${urls[3]}>\n`;
    expect(analyzeScriptContent(content).outboundUrls).toEqual(urls);
  });
});
