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

describe("a line that is not known to run here", () => {
  test.each([
    [
      "a heredoc in a quoted substitution",
      `"$(cat <<'E'\nx "\n${LINE}\n"\nE\n)"`,
    ],
    ["one with an unquoted word", `"$(cat <<E\nx "\n${LINE}\n"\nE\n)"`],
    ["one after other text", `"a $(cat -n <<-'E'\n'"\n${LINE}\n"'\nE\n) b"`],
    [
      "one in a substitution in another",
      `"$(a "$(cat <<'E'\n"\n${LINE}\n"\nE\n)")"`,
    ],
    ["quoted text in a quoted substitution", `"$(echo "\n${LINE}\n")"`],
    ["the same after a semicolon", `"$(echo "a; ${LINE}; b")"`],
    ["the same with a parenthesis in it", `"$(echo ")\n${LINE}\n")"`],
    ["an apostrophe there", `"$(echo "it's")" 'x\n${LINE}\n'`],
    ["quoted text in quoted backticks", `"\`echo "\n${LINE}\n"\`"`],
    ["quoted text in a quoted expansion", `"\${x:-"\n${LINE}\n"}"`],
    ["a substitution without an end", `"$(echo "\n${LINE}\n"`],
    ["an operator over two lines", `bash <\\\n<E\n${LINE}\nE`],
    ["one with a dash", `bash <\\\n<-'E'\n${LINE}\nE`],
  ])("%s: the file is not shown", async (_name, rest) => {
    const { text, audit } = await enrich(`ssh far ${rest}`);
    expect(text).not.toContain("from-p");
    for (const one of audit.filter(({ destination }) => destination === "h2"))
      expect(one.stdinStatus).toBe("unavailable");
  });

  test("text that looks like a mark of the analysis proves nothing", async () => {
    const { text } = await enrich(
      `ssh far bash <\\\n<E <HEREDOC:sha256:0123456789ab>\n${LINE}\nE`,
    );
    expect(text).not.toContain("from-p");
  });
});

describe("a line that runs here beside such text", () => {
  test.each([
    `echo "a << b"; ${LINE}`,
    `echo $((1 << 2)); ${LINE}`,
    `git commit -m "$(cat <<'E'\nDo it\nE\n)" && ${LINE}`,
    `x="$(cd "$(dirname "$0")" && pwd)"\n${LINE}`,
    `x="$(grep "a b" f | head -1)"; ${LINE}`,
    `cat > f <<'E'\ndo it\nE\n${LINE}`,
    `ssh h2 "$(cat <<'E'\nbash -s\nE\n)" < FILE`,
    `ssh h2 -i "$(pwd)/k" bash < FILE`,
    `x="$(cat <<'E'\na\nE\n)"\nbash <<'E'\n${LINE}\nE`,
  ])("%s: the file is shown", async (command) => {
    const { text, audit } = await enrich(command);
    expect(text).toContain("from-p");
    expect(audit.at(-1)).toMatchObject({ stdinStatus: "included" });
  });
});

describe("a heredoc where the command may give the name of the shell to something else", () => {
  test.each([
    ["bash() { ssh far bash; }", "bash"],
    ["bash () { ssh far bash; }", "bash -s"],
    ["function bash { ssh far bash; }", "bash"],
    ["function zsh() { ssh far zsh; }", "zsh"],
    ["bash()\n{ ssh far bash\n}", "bash"],
    ["/bin/sh() { ssh far sh; }", "/bin/sh"],
    ["shopt -s expand_aliases; alias bash='ssh far bash'", "bash"],
    ["alias x=y 'sh=ssh far sh'", "sh"],
    ["ba\\\nsh() { ssh far bash; }", "bash"],
    ["function ba\\\nsh { ssh far bash; }", "bash"],
    ["bash x() { ssh far bash; }", "bash"],
    ["function x bash { ssh far bash; }", "bash"],
    ["b'as'h() { ssh far bash; }", "bash"],
    ['function "bash" { ssh far bash; }', "bash"],
    ["f\\unction bash { ssh far bash; }", "bash"],
    ["a'li'as bash='ssh far bash'", "bash"],
    ["aliases[bash]='ssh far bash'", "bash"],
    ["functions[bash]='ssh far bash'", "bash"],
    ["eval \"alias bash='ssh far bash'\"", "bash"],
    // Which name a function has is not looked at.
    ["push() { ls; }", "bash"],
    ["function deploy { ls; }", "bash"],
  ])("%s", async (definition, shell) => {
    const { text } = await enrich(`${definition}\n${shell} <<E\n${LINE}\nE`);
    expect(text).not.toContain("from-p");
    expect(text).toContain("may run elsewhere");
  });

  test("a name defined on a line of an outer heredoc counts too", async () => {
    const { text } = await enrich(
      `bash <<'A'\nbash() { ssh far bash; }\nbash <<'B'\n${LINE}\nB\nA`,
    );
    expect(text).not.toContain("from-p");
  });

  test.each(["x=$(date)", "export A=b", "(ls)", "python3 - <<P\nprint()\nP"])(
    "not with %s",
    async (definition) => {
      const { text } = await enrich(`${definition}\nbash <<E\n${LINE}\nE`);
      expect(text).toContain("from-p");
    },
  );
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
