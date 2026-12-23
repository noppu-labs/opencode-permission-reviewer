// biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell text
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  enrichSshEvidence,
  type SshEnrichmentResult,
} from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { request } from "./helpers.ts";

let directory = "";

beforeAll(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "ssh-lines-")));
  await writeFile(join(directory, "p.sh"), "echo from-p\n");
  await writeFile(join(directory, "p2.sh"), "echo from-second\n");
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

/** `FILE` in a command stands for the absolute path of the script. */
function enrich(text: string): Promise<SshEnrichmentResult> {
  const command = text.replaceAll("FILE", join(directory, "p.sh"));
  return enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    24_000,
  );
}

const LINE = "ssh h2 bash < FILE";

/** Both kinds of path are listed by name, with the reason. */
async function expectNoContent(command: string): Promise<void> {
  const { text, audit } = await enrich(command);
  expect(text).not.toContain("from-p");
  expect(JSON.stringify(audit)).toContain("p.sh");
  expect(text).toContain("may run elsewhere");
}

describe("no file is shown in a command with a heredoc", () => {
  test.each([
    `bash <<E\n${LINE}\nE`,
    `bash <<'E'\nssh h1 bash\n${LINE}\nE`,
    `bash <<'E'\ndocker exec -i app bash\n${LINE}\nE`,
    `cat > f <<E\nls\nE\n${LINE}`,
    `${LINE}\nssh far bash <<-E\nls\nE`,
    `ssh h1 bash <<E\ncurl a \\\nE\n${LINE}\nE`,
    `ssh far bash <<$"E"\nfoo\nE\n${LINE}\n$E`,
    `ssh h1 bash <<'E'\nssh "$(cat h2)" bash < FILE\nE\nssh "$(cat h3)" bash < FILE`,
    `ssh far bash <\\\n<E\n${LINE}\nE`,
    `ssh far bash <<<x <<E\n${LINE}\nE`,
    // Also where the operator is only text.
    `echo "a << b"; ${LINE}`,
    `echo $((1 << 2)); ${LINE}`,
    `echo "<HEREDOC:x>"; ${LINE}`,
    `echo "<HERE\\\nDOC:x>"; ${LINE}`,
  ])("%s", expectNoContent);
});

describe("no file is shown in a command that may define a command", () => {
  test.each([
    'deploy() { LINE; }; ssh bastion "$(declare -f deploy); deploy"',
    'f() { LINE; }; ssh far "$(typeset -f f); f"',
    "f() { LINE; }; { declare -f f; echo f; } | ssh far bash",
    "f() { LINE; }; f",
    "f ( )\n{ LINE; }",
    "function f { LINE; }; functions f | ssh far bash",
    "'f'() { LINE; }; ssh far \"$(which f); f\"",
    "func\\\ntion f { LINE; }",
    "f(\\\n) { LINE; }",
    "a'li'as ssh='ssh far ssh'; LINE",
    'eval "$X"; LINE',
    "e\\val $'\\x66()'; LINE",
    "source env.sh; LINE",
    ". ./env.sh; LINE",
    "cd / && . ./env.sh\nLINE",
    "if ls; then . ./env.sh; fi; LINE",
    "X=1 . ./env.sh; LINE",
    'builtin "." "./env.sh"; LINE',
    ". <(gen); LINE",
  ])("%s", (command) => expectNoContent(command.replace("LINE", LINE)));
});

describe("no file is shown where text in quotes may be read as commands", () => {
  test.each([
    `"$(echo "\n${LINE}\n")"`,
    `"$(echo "a; ${LINE}; b")"`,
    `"$(echo " ${LINE} ")"`,
    `"$(echo ")\n${LINE}\n")"`,
    `"$(echo $(x) "\n${LINE}\n")"`,
    `"$\\\n(echo "\n${LINE}\n")"`,
    `$(echo "$(echo "\n${LINE}\n")")`,
    `\`echo "$(echo "\n${LINE}\n")"\``,
    `"$(echo "it's")" 'x\n${LINE}\n'`,
    `"$(echo "a #b")" "\n${LINE}\n"`,
    `"$(echo '"')" 'x\n${LINE}\n'`,
    `"\`echo "\n${LINE}\n"\`"`,
    `\`echo a # b\` 'x\n${LINE}\n'`,
    `"\${x:-"\n${LINE}\n"}"`,
    `\${x:-a; ${LINE}; b}`,
    `\${x:-\${y}; ${LINE}; b}`,
    `\${x:-a #b} 'x\n${LINE}\n'`,
    `"$(( "\n${LINE}\n" ))"`,
    `"$[ "\n${LINE}\n" ]"`,
    `"$(echo "\n${LINE}\n"`,
  ])("ssh far %s", (rest) => expectNoContent(`ssh far ${rest}`));
});

describe("a file is shown beside", () => {
  test.each([
    "ls\nLINE\nls",
    "cd / && LINE | tee log",
    'ssh h2 "$(cat x)" < FILE',
    'echo "$(date +%F)"; LINE',
    'echo "$(date "+%F %T")"; LINE',
    'cd "$(dirname "$0")"; LINE',
    'x="$(cat "${DIR}/x")"; LINE',
    'ssh h2 -i "$(pwd)/k" bash < FILE',
    'x=$(grep "a b" f | head -1); LINE',
    "x=`cd a && pwd`; LINE",
    'echo "`hostname`" ${A:-b} "${B[@]}"; LINE',
    "for h in a b; do LINE; done",
    "if (ls); then LINE; fi",
    "find . -name x; docker build . && LINE",
    "du -sh . | sort; (ls .); ls . > f; LINE; ls .",
    "ssh h2 'bash -s' <<< ls < FILE",
    "# it's\nLINE",
  ])("%s", async (command) => {
    const { text, audit } = await enrich(command.replace("LINE", LINE));
    expect(text).toContain("from-p");
    expect(audit.at(-1)).toMatchObject({ stdinStatus: "included" });
  });
});

/** What the evidence lists for the first ssh, and its signal. */
async function sources(
  command: string,
): Promise<{ runs: unknown; listed: string[] }> {
  const { text } = await enrich(command);
  const entries: Array<Record<string, unknown>> = JSON.parse(
    text.slice("SSH_ANALYSIS\n".length),
  );
  const [record] = entries;
  return {
    runs: Object(record?.signals).executesStdin,
    listed: entries
      .filter(({ kind }) => kind === "ssh-redirected-stdin")
      .map(({ path, status }) =>
        `${String(path ?? "")} ${String(status)}`
          .replace(`${directory}/`, "")
          .trim(),
      ),
  };
}

describe("a redirection written right after another", () => {
  test.each([
    ["ssh h bash > log<p.sh", ["p.sh included"]],
    ["ssh h bash 2> /dev/null<p.sh", ["p.sh included"]],
    ["ssh h bash >> log<p.sh", ["p.sh included"]],
    ["ssh h bash > log< p.sh", ["p.sh included"]],
    ["ssh h bash > log<p.sh 2>&1", ["p.sh included"]],
    ['ssh h bash > "$LOG"<p.sh', ["p.sh included"]],
    ["ssh h bash > log0<p.sh", ["p.sh included"]],
    ["ssh h bash < p.sh>/dev/null", ["p.sh included"]],
    ["ssh h bash < p.sh< p2.sh", ["p.sh included", "p2.sh included"]],
    ["ssh h bash < p.sh<p2.sh>log", ["p.sh included", "p2.sh included"]],
    ["ssh h bash > log<$(pwd)/p.sh", ["$ unavailable"]],
    ["ssh h bash > log<<<ls", []],
  ])("%s", async (command, listed) => {
    expect(await sources(command)).toEqual({ runs: true, listed });
  });

  test.each(["ssh h bash > 'a<p.sh'", "ssh h bash > a\\<p.sh"])(
    "%s is one target",
    async (command) => {
      expect(await sources(command)).toEqual({ runs: false, listed: [] });
    },
  );

  test("a command that runs no stdin stays so", async () => {
    expect(await sources("ssh h uptime > log< p.sh")).toEqual({
      runs: false,
      listed: ["p.sh included"],
    });
  });
});

describe("a redirection after a case in a substitution", () => {
  test.each([
    "ssh h bash -s $(case $e in p) echo prod;; esac) < p.sh",
    "ssh h bash -s $(case $e in p) echo a;; q|r) echo b;; esac) x < p.sh",
    "ssh h bash -s $(case $e in (p) echo a;; q) (ls);; esac) < p.sh",
    "ssh h bash -s $(ls; case $e in p) case $f in q) ls;; esac;; esac) < FILE",
    "ssh h bash -s $(if a; then case $e in p) ls;; esac; fi) < p.sh",
  ])("%s", async (command) => {
    expect(await sources(command)).toEqual({
      runs: true,
      listed: ["p.sh included"],
    });
  });

  test("an ssh in a case gets its own redirection", async () => {
    const command =
      "case $e in p) ssh h bash < p.sh;; q) ssh h2 bash < p2.sh;; esac";
    const { audit } = await enrich(command);
    expect(audit).toMatchObject([
      { destination: "h", stdinSource: join(directory, "p.sh") },
      { destination: "h2", stdinSource: join(directory, "p2.sh") },
    ]);
  });
});
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell text
