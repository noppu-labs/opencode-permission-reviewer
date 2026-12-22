import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sshRunsStdin } from "../src/modules/analysis/ssh/ssh-remote-stdin.ts";
import { commandSignals } from "../src/modules/evidence/files/evidence-signals.ts";
import { enrichSshEvidence } from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { request } from "./helpers.ts";

let directory = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "approval-reviewer-ssh-signal-")),
  );
  await writeFile(join(directory, "p.sh"), "echo hi\n");
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

async function executesStdin(command: string): Promise<boolean> {
  const { text } = await enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    24_000,
  );
  const [record] = JSON.parse(text.slice("SSH_ANALYSIS\n".length));
  return record.signals.executesStdin;
}

/** `remote` as the remote command of an ssh that a script is piped into. */
function piped(remote: string): Promise<boolean> {
  return executesStdin(`cat p.sh | ssh h '${remote}'`);
}

describe("remote commands that run the script on stdin", () => {
  test.each([
    "bash",
    "bash -s",
    "bash -s -- a b",
    "bash -x",
    "/bin/sh",
    "zsh",
    "dash",
    "ksh",
    "ash",
    "python3",
    "python3.12 -u",
    "python - --flag",
    "pypy3",
    "node",
    "ruby",
    "perl",
    "sudo bash -s -- a",
    "sudo -u app env A=1 bash",
    "cd /srv && bash",
    "if true; then bash; fi",
    "(cd /srv; bash)",
    "ls | wc -l; bash",
    "echo $(bash)",
    "cat | bash",
    "cat - |& cat | bash",
    "cat | (bash)",
    "bash 2>&1 | tee log",
    'sh -c "bash"',
    "docker exec -i app bash",
    "docker exec -i -u node -e A=1 app python3",
    "docker compose exec -T app sh",
    "podman exec -i app bash -s",
    "kubectl exec -i p -- sh",
    "kubectl -n ns exec p -i -c web -- bash",
    "docker exec -i app python -",
    "docker exec -iu node app bash",
    "docker exec -itu node app bash",
    "docker exec -ie A=1 app bash",
    "docker exec -iw /srv app bash",
    "docker exec -iunode app bash",
    "docker exec -ue app bash",
    "podman exec -i --preserve-fds 2 app bash",
    "podman exec -il bash",
    "podman exec -i --latest bash",
    "kubectl exec --kubeconfig f -i p -- bash",
    "kubectl exec --kubeconfig f -ic web p bash",
    "kubectl exec -i p -c web bash",
    "kubectl exec -v 4 -i p -- bash",
    "kubectl exec -i p -v 4 -- bash",
    "kubectl exec -iv 4 p -- bash",
    "kubectl exec --v 4 -i p -- bash",
    "kubectl exec --as-uid 5 -i p -- bash",
    "kubectl exec -i p --certificate-authority f -- bash",
    "kubectl exec --warnings-as-errors -i p -- bash",
    "kubectl exec --match-server-version --quiet -i p -- bash",
    "ssh h2",
    "ssh h2 bash",
  ])("%s", async (remote) => {
    expect(await piped(remote)).toBe(true);
  });

  test("a script on the stdin of ssh without a remote command", async () => {
    expect(await executesStdin("cat p.sh | ssh h")).toBe(true);
    expect(await executesStdin("cat p.sh | ssh -p 22 -T u@h")).toBe(true);
  });
});

describe("remote commands that do not run the script on stdin", () => {
  test.each([
    "cat x | bash",
    "bash < /srv/x",
    "bash <<< ls",
    "bash 0< /srv/x",
    "cat < /srv/x | bash",
    "cat x | (cd a && bash)",
    "cat x | { cd a; bash; }",
    "cat x | while read f; do bash; done",
    "(cat x) | bash",
    "cat x | tee >(bash)",
    "cat <<E > x\nbash\nE",
    "cat <<E|bash\nls\nE",
    "cat <<E|\nls\nE\nbash",
    "> log ls",
    "< /srv/x bash",
    "ssh",
    "ssh -p 22",
    'sh -c "cat x | bash"',
    "bash -n",
    "bash --version",
    "bash -c ls",
    "bash &",
    "bash a.sh",
    "python3 a.py",
    "python3 -h",
    "python3 -V",
    "python3 -m http.server",
    "python3 -uc code",
    "node -v",
    "node -h",
    "node --test",
    "ruby -v",
    "ruby --copyright",
    "perl -v",
    "perl -ne print",
    'perl -ne"print"',
    "java",
    "php",
    "fish",
    "cat > run.sh",
    "xargs -n1 bash",
    "docker exec -i app which python3",
    "docker exec -i app bash -c ls",
    "docker ps",
    "docker exec -d app bash",
    "docker exec -id app bash",
    "podman exec --detach app bash",
    "docker exec --detach=true app bash",
    "kubectl exec -i p ls -- bash",
    "kubectl exec --warnings-as-errors -i p ls -- bash",
    "docker exec -ie bash app",
    "bash <(echo hi)",
    "bash < <(echo hi)",
    "cat <(echo hi) | bash",
    "docker exec -i app",
    "ssh -n h2 bash",
    "echo bash",
  ])("%s", async (remote) => {
    expect(await piped(remote)).toBe(false);
  });
});

describe("options of ssh and the words before it", () => {
  test.each([
    ["ssh -n h bash", false],
    ["ssh -f h bash", false],
    ["ssh -N h", false],
    ["ssh -fN h", false],
    ["ssh -nT h bash", false],
    ["ssh h -n bash", false],
    ["ssh -W db:22 h", false],
    ["ssh -O exit h", false],
    ["ssh -G h", false],
    ["ssh -p 22 -vn h bash", false],
    ["ssh -i n h bash", true],
    ["ssh -in h bash", true],
    ["ssh -l f -o N=f h bash", true],
    ["ssh -T -- h bash", true],
    ["sudo -u n ssh h bash", true],
    ["timeout 10 ssh h bash", true],
    ["sshpass -p x ssh h bash", true],
    ["xargs ssh h bash", false],
    ["grep ssh hosts", false],
    ["ssh -n h python -", true],
    ["ssh h ''", true],
  ])("%s", async (command, expected) => {
    expect(await executesStdin(`cat p.sh | ${command}`)).toBe(expected);
  });
});

describe("where the stdin of ssh comes from", () => {
  test.each([
    ["gen | ssh h bash", true],
    ["gen |& ssh h python -", true],
    ["ssh h bash < p.sh", true],
    ["ssh h bash 0< p.sh", true],
    ["ssh h python - < p.sh", true],
    ["ssh h bash <<< ls", true],
    ["ssh h bash <<'E'\nls\nE", true],
    ["ssh h <<-E\nls\nE", true],
    ["ssh h bash", false],
    ["ssh h", false],
    ["ssh h bash > out", false],
    ["ssh h bash 3< p.sh", false],
    ["ssh h bash < p.sh < /dev/null", false],
    ["ssh h bash < /dev/null", false],
    ["ssh h python - < /dev/null", false],
    ["ssh h bash <&3", true],
    ["ssh h bash <&-", false],
    ["ls; ssh h bash", false],
  ])("%s", async (command, expected) => {
    expect(await executesStdin(command)).toBe(expected);
  });

  test("a remote command past the analysis limits keeps the pattern alone", () => {
    const long = "true; ".repeat(30_000);
    const signal = (remote: string): boolean | undefined =>
      commandSignals(remote, true, sshRunsStdin(["ssh", "h", remote], 0))
        .executesStdin;
    expect(signal(`${long}bash`)).toBe(false);
    expect(signal(`${long}bash -`)).toBe(true);
    expect(signal("true; bash")).toBe(true);
  });

  // The first is over the limit on words, which the lexer reports; the second
  // only over the one on commands, which the walk reports.
  test.each([
    ["the lexer", `bash; echo ${"a ".repeat(20_000)}`],
    ["the walk", `bash; ${"true;".repeat(5_000)}`],
  ])(
    "an interpreter before the part %s leaves out does not count",
    (_, remote) => {
      expect(sshRunsStdin(["ssh", "h", remote], 0)).toBe(false);
      expect(sshRunsStdin(["ssh", "h", remote.slice(0, 500)], 0)).toBe(true);
    },
  );
});
