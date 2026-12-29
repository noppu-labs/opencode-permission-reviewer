import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newRemoteReads } from "../src/modules/analysis/ssh/ssh-remote-reads.ts";
import { sshStdinUse } from "../src/modules/analysis/ssh/ssh-remote-stdin.ts";
import type { SshStdinUse } from "../src/modules/analysis/ssh/ssh-stdin-reach.ts";
import { callStdin } from "../src/modules/evidence/ssh/ssh-call-stdin.ts";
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

async function firstRecord(
  command: string,
): Promise<{ destination: string; signals: { executesStdin: boolean } }> {
  const { text } = await enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    directory,
    directory,
    24_000,
  );
  const [records = ""] = text
    .slice("SSH_ANALYSIS\n".length)
    .split("\nSSH_REDIRECTED_FILES\n");
  return JSON.parse(records)[0];
}

async function executesStdin(command: string): Promise<boolean> {
  return (await firstRecord(command)).signals.executesStdin;
}

function piped(remote: string): Promise<boolean> {
  return executesStdin(`cat p.sh | ssh h '${remote}'`);
}

/** The commands, each with whether its signal is set. */
function rows(expected: boolean, commands: string[]): [string, boolean][] {
  return commands.map((command) => [command, expected]);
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
    "docker exec -iue app bash",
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
    "kubectl exec -i --warnings-as-errors p bash",
    "ssh h2",
    "ssh h2 bash",
    // The stdin of the command itself, by name.
    "bash < /dev/stdin",
    "bash 0< /dev/fd/0",
    "bash /dev/stdin",
    "bash /dev/stdin a b",
    "bash -x -- /dev/fd/0",
    "python3 -u /proc/self/fd/0 a",
    "cat /dev/stdin | bash",
    "source /dev/stdin",
    ". /dev/stdin",
    ". /proc/self/fd/0 a",
    "source -- /dev/fd/0",
    "cd /srv && . /dev/stdin",
    'sudo bash -c ". /dev/stdin"',
    'docker exec -i app sh -c ". /dev/stdin"',
    "ssh h2 source /dev/stdin",
    "cat | . /dev/stdin",
    // Some shells read stdin after the command string.
    "sh -sc ls",
    "sh -s -c ls",
    'bash -c -s "cat; ls" a',
    "sudo sh -sc ls",
    "docker exec -i app sh -sc ls",
    "ssh h2 sh -sc ls",
    "sudo -i",
    "sudo -s",
    "sudo -iu app",
    "sudo -u app -i",
    "sudo --login",
    "doas -s",
    "su",
    "su -",
    "su - app",
    "su app",
    "su -l app -s /bin/bash",
    "sudo su -",
    "sudo su - app",
    "cat | sudo -i",
    "docker exec -i app sudo bash",
    "docker exec -i app env A=1 bash",
    "docker exec -i app /usr/bin/env bash",
    "docker exec -i app timeout 5 python3",
    'docker exec -i app sh -c "bash"',
    "docker exec -i app su - web",
    "docker exec -i app docker exec -i inner bash",
    "docker exec -i app cat | bash",
    "kubectl exec -i p -- sudo -i",
    "docker-compose exec -T app bash",
    "docker-compose -f f.yml exec app sudo bash",
    "docker exec -ti app bash",
    "docker exec --interactive app bash",
    "docker exec --interactive=true app bash",
    "docker exec -i=true app bash",
    "docker container exec -i app bash",
    "podman exec --interactive app bash",
    "podman exec -i --cidfile f bash",
    "podman exec -i --cidfile=f bash",
    "kubectl exec --stdin p -- bash",
    "kubectl exec --stdin=true p -- bash",
    "kubectl exec -ti p -- bash",
    "docker compose exec app bash",
    "docker compose exec -i app bash",
    // A `--` before the name of the container ends the options.
    "docker exec -i -- app bash",
    "docker container exec -i -- app python3",
    "docker compose exec -- app bash",
    "podman exec -- app bash -s",
    "podman exec -l -- bash",
    // `runuser -u` runs a command without a shell.
    "runuser -u app -- bash",
    "runuser -u app -- bash -s",
    "runuser -u app -- python3",
    "runuser -u app bash",
    "runuser -uapp sh",
    "runuser -mPu app -- env A=1 bash",
    "runuser --user=app -g web --pty -- bash",
    "runuser --supp-group web --user app -- bash",
    "runuser -u app -T -- bash",
    "runuser -u app --no-pty -- bash",
    "runuser -G web -w A,B -u app -- bash",
    "runuser --whitelist-environment A,B -u app -- bash",
    "runuser -u app -- sudo -i",
    "sudo runuser -u app -- sh",
    "docker exec -i app runuser -u app -- bash",
    "runuser app",
    "su --session-command=bash",
    'su - app --session-command "python3 -u"',
    "runuser app --session-command bash",
    // A substitution stays in its word.
    "kubectl exec -i $(kubectl get pod -o name) -- bash",
    "docker exec -i $(docker ps -q | head -1) bash",
    "docker exec -i $(docker ps -qf name=$(cat n)) bash",
    "echo $(date) && bash",
    "echo $((1 + 2)); bash",
    'echo "$(bash)"',
    "echo $(cat | bash)",
    "cat $(ls) | head; bash",
    // Options of Python that take no value, and `mksh`.
    "python3 -s",
    "python3 -I -",
    "python3 -sI",
    "mksh",
    // `exec` is a word of another subcommand, or of another program.
    "docker run -i --rm img bundle exec ruby -",
    "podman run -i img bundle exec ruby -",
    "sudo docker run -i img bundle exec ruby -",
    "docker run -i img npm exec node -",
    "docker compose run app bundle exec ruby -",
    "docker compose -f exec run app bundle exec ruby -",
    "kubectl run x -i --rm --image=ruby -- bundle exec ruby -",
    "pipenv exec python -",
    "npm exec node -",
    "docker constructor exec app python -",
    // Options before `exec`, and values that are spelled like it.
    "docker --context exec exec -i app python -",
    "docker -c exec -D exec -i app bash",
    "docker -Hexec container exec -i app bash",
    "docker compose --project-name exec exec app bash",
    "docker-compose -p exec --dry-run exec app bash",
    "podman -r --url exec exec -i app bash",
    "podman --log-level=debug container exec -i app bash",
    "kubectl -n exec --as exec exec -i p -- bash",
    "docker exec -d --detach=false -i app python -",
    "docker exec -d --detach=false -i app bash",
    "docker exec -i=false -i app bash",
    // An exec counts with or without the option that hands it stdin.
    "docker exec app bash -i",
    "kubectl exec p -- bash -i",
    "docker exec $(docker ps -q) bash",
    "docker exec -d app bash",
    "docker exec -id app bash",
    "podman exec --detach app bash",
    "docker exec --detach=true app bash",
    "docker exec app bash",
    "docker exec app python -",
    "docker exec -t app bash",
    "docker exec -i=false app bash",
    "docker exec --interactive=false app bash",
    "docker exec -e i app bash",
    "docker exec app sudo -i",
    "podman exec app bash",
    "kubectl exec p -- bash",
    "kubectl exec -t p -- bash",
    "kubectl exec --stdin=false p -- bash",
    "docker compose exec --interactive=false app bash",
    "docker --context exec exec app python -",
    "docker -c exec exec app python -",
    "docker container exec app python -",
    "docker exec -i -d app python -",
    "docker exec -i --detach=false --detach app python -",
    "docker compose -f f.yml exec -d app python -",
    "podman --remote exec app sh -",
    "kubectl -n exec exec p -- python -",
    "docker exec $OPTS app python -",
    "docker exec -u $U app python -",
    "docker exec -u $U app bash",
    "docker exec -e A=* app python -",
    "docker exec -d app python -",
    "kubectl exec $O pod -- python -",
    "kubectl exec pod python -",
    "podman exec $OPTS app python -",
    "podman exec -u $U app python -",
    "podman exec -e A=* app python -",
    "podman exec app python -",
    "podman exec -d app python -",
    // With an option that is not known, the dash pattern decides.
    "docker --new-option x exec app python -",
    "docker container --new-option exec app python -",
    "docker exec --new-option app python -",
    "kubectl exec p --new-option -- python -",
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
    "ruby -c",
    "ruby -wc",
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
    "kubectl exec -i p ls -- bash",
    "kubectl exec -i --warnings-as-errors p ls -- bash",
    "docker exec -ie bash app",
    "bash <(echo hi)",
    "bash < <(echo hi)",
    "cat <(echo hi) | bash",
    "docker exec -i app",
    "ssh -n h2 bash",
    "echo bash",
    "bash a.sh /dev/stdin",
    "bash -c ls /dev/stdin",
    "python3 a.py /dev/stdin",
    "sudo -i ls",
    "sudo -l",
    "sudo -u i",
    "sudo -i < /srv/x",
    "cat x | sudo -i",
    "su - app -c ls",
    "su - app run.sh",
    "su --help",
    "docker exec -i app env A=1",
    "docker exec -i app sudo ls",
    'docker exec -i app sh -c "cat x | bash"',
    "echo $(date) python3",
    "echo $(cat x | bash)",
    "cat x | echo $(bash)",
    "cat x | echo $(ls) | bash",
    "python3 -I a.py",
    "python3 -s a.py",
    "docker run -i --rm img bash exec",
    "docker --new-option x exec -i app bash",
    "docker exec -i -- bash",
    "docker exec -i -- bash ls",
    "podman exec -- app ls",
    "kubectl exec -i -- p bash",
    "runuser -u app -- ls",
    "runuser -u bash -- ls",
    "runuser -u app -- bash -c ls",
    "runuser -u app -- bash a.sh",
    "runuser -u app",
    "runuser -u app --help",
    // `-u` does not go with these.
    "runuser -u app -l -- bash",
    "runuser -s /bin/sh -u app -- bash",
    "su --session-command=id",
    "su app --session-command ls",
    'su --session-command "bash a.sh"',
    "su app -- --session-command bash",
    "source a.sh",
    ". a.sh /dev/stdin",
    "source",
    ". /dev/stdin < /srv/x",
    "cat x | . /dev/stdin",
    "sh -sc ls < /srv/x",
    "cat x | sh -sc ls",
    "sh -c ls -s",
    // The variable is read as the name of the container.
    "docker exec $OPTS app bash",
  ])("%s", async (remote) => {
    expect(await piped(remote)).toBe(false);
  });
});

describe("options of ssh and the words before it", () => {
  test.each([
    ...rows(true, [
      "ssh -W db:22 h python -",
      "ssh -i n h bash",
      "ssh -in h bash",
      "ssh -l f -o N=f h bash",
      "ssh -T -- h bash",
      "sudo -u n ssh h bash",
      'sudo -u "$(id -un)" ssh h bash',
      "timeout 10 ssh h bash",
      "sshpass -p x ssh h bash",
      "ssh -o StdinNull=no h bash",
      "ssh -o StdinNull=no -o StdinNull=yes h bash",
      "ssh -o SessionType=default h bash",
      "sshpass -p x timeout 5 ssh h bash",
      "ssh h ''",
    ]),
    ...rows(false, [
      "ssh -n h bash",
      "ssh -f h bash",
      "ssh -N h",
      "ssh -fN h",
      "ssh -nT h bash",
      "ssh h -n bash",
      "ssh -W db:22 h",
      "ssh -O exit h",
      "ssh -G h",
      "ssh -p 22 -vn h bash",
      "xargs ssh h bash",
      "grep ssh hosts",
      "ssh -n h python -",
      "ssh -o StdinNull=yes h bash",
      "ssh -oStdinNull=yes h bash",
      "ssh -o stdinnull=YES h bash",
      "ssh -o 'StdinNull yes' h bash",
      "ssh h -o StdinNull=yes bash",
      "ssh -To SessionType=none h",
      "ssh -o ForkAfterAuthentication=yes h bash",
      "ssh -o StdinNull=no -n h bash",
      "sshpass -p x grep ssh hosts",
    ]),
  ])("%s", async (command, expected) => {
    expect(await executesStdin(`cat p.sh | ${command}`)).toBe(expected);
  });
});

// See docs/HOW-IT-WORKS.md, "SSH commands".
describe("options of ssh that hold an expansion", () => {
  test.each([
    ...rows(false, [
      "-n$V",
      "-Nv$X",
      "-v$X -n",
      "-p$PORT -n",
      "-o StdinNull=yes -v$X",
    ]),
    ...rows(true, [
      "-v$VERBOSE",
      "-$V",
      "-$flags",
      "-$f",
      "-T$N",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      "-${NAME}",
      "-v$OPTS",
      "-$O",
      "-$QUIET",
      "-$W",
      "-$O$n",
      "-p$PORT",
      "-l$USER",
      "-o$SETTING",
      "-o StdinNull=$X",
    ]),
  ])("%s, before and after the destination", async (option, expected) => {
    for (const remote of ["python3 -", "bash"]) {
      const before = await executesStdin(
        `cat p.sh | ssh ${option} h ${remote}`,
      );
      const after = await executesStdin(`cat p.sh | ssh h ${option} ${remote}`);
      expect([remote, before, after]).toEqual([remote, expected, expected]);
    }
  });

  // biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell text
  test.each([
    "ssh `cat host`",
    "ssh u@`head -n 1 hosts`",
    "ssh `echo \\`hostname -f\\``",
    "ssh `basename \\`cat -n f\\``",
    "ssh `head \\`echo -n x\\` -n 1`",
    "ssh `awk '/x/ {print \"\\`\"}' -f`",
    "ssh -v`uname -n` h",
    "ssh h -v`echo N`",
    "ssh -p`echo -n 22` h",
    "ssh -v`echo \\`echo -n x\\`` h",
    "ssh -n`echo x` h",
    "ssh `head -n 1 hosts` -n",
    "ssh -l '`' -n h",
    "ssh -l '`' h",
    "ssh -l '`' `head -n 1 a`",
    "ssh -p $[P -n] h",
    "ssh ${V:+-v -N} h",
    "ssh ${OPTS:--q -o BatchMode=yes -n} h",
    "ssh -J ${J:-a -n} h",
    "ssh -i ${KEY:-~/.ssh/id -new} h",
    "ssh -v${X:-a -n} h",
    "ssh ${A:-${B:-x} -n} h",
    "ssh ${X:-\\} -n } h",
    'ssh "${X:-"a -n"}" h',
    'ssh "a$(echo "b -n c")"',
    'ssh "$(cat host)"',
    'ssh "-v$(echo N)" h',
    'ssh h "-v$(echo N)"',
    'ssh "$(echo \\)"a -n x -f y -f")" -T h',
    `ssh -T$N h -o"$(a \\)'-f -W a:1' "x -f y b c echo")"`,
  ])("%s: what ssh gets is not known, so the signal is set", async (ssh) => {
    const dash = await executesStdin(`cat p.sh | ${ssh} python3 -`);
    const bare = await executesStdin(`cat p.sh | ${ssh} bash`);
    expect([dash, bare]).toEqual([true, true]);
  });

  test.each([
    ...rows(true, [
      "ssh h -v$(echo N) python3 -",
      "ssh h -v$(echo -n x) bash",
      "ssh $(head -n 1 hosts) bash",
      "ssh $(head -n 1 hosts) python3 -",
      "ssh ${HOST} bash",
      "ssh -p${PORT} h bash",
      "ssh h 'ssh -v`uname -n` h2 bash'",
      "ssh h 'echo `date -n`; bash'",
    ]),
    ...rows(false, ["ssh -n ${HOST} python3 -"]),
  ])("%s", async (command, expected) => {
    expect(await executesStdin(`cat p.sh | ${command}`)).toBe(expected);
  });
  // biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell text

  test("the record keeps the words that the signal does not read", async () => {
    const record = await firstRecord("cat p.sh | ssh -$O h python3 -");
    expect(record).toMatchObject({
      destination: "python3",
      signals: { executesStdin: true },
    });
  });
});

// biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell text
describe("where the stdin of ssh comes from", () => {
  const UNKNOWN = { reaches: undefined, runs: undefined };

  test.each([
    ...rows(true, [
      "gen | ssh h bash",
      "gen |& ssh h python -",
      "ssh h bash < p.sh",
      "ssh h bash 0< p.sh",
      "ssh h python - < p.sh",
      "ssh h bash <<< ls",
      "ssh h bash <<'E'\nls\nE",
      "ssh h <<-E\nls\nE",
      "ssh h bash < p.sh < /dev/null",
      "cat p.sh | ssh h bash < /dev/null",
      "gen | ssh h python - < /dev/null",
      "cat p.sh | ssh h bash < /dev/fd/0",
      "ssh $(cat host) bash < p.sh",
      "ssh $(cat user)@h bash < p.sh",
      "cat p.sh | ssh $(cat host) ls",
      // Text after a substitution in the target of a redirection.
      "ssh h bash < p.sh > out-$(date +%F).log",
      "cat p.sh | ssh h python3 > out-$(date +%F).log",
      'ssh h bash < $(dirname "$0")/p.sh',
      "ssh h > $(log) bash < p.sh",
      "ssh h bash < p.sh > $(x)@y",
      "ssh h bash < $(dirname $(pwd))/p.sh > $(x).log",
      "ssh h bash < p.sh > $(pwd)/out-$(date +%F).log",
      "ssh h bash < $(pwd)/$(cat name).sh",
      "ssh h bash < p.sh > $(a)$(b)$(c).log",
      "ssh h > $(a)/x-$(b).log sudo bash > $(c).log < p.sh",
      "ssh h > $(a) sudo -u app python3 2> $(b).log < p.sh",
      "ssh h bash < p.sh 2> `mktemp -t x`",
      "ssh h bash < p.sh > `a b` 2> `c d`",
      "ssh h bash < p.sh > ${LOG:-a b}",
      "ssh h bash < p.sh > `date`.log",
      `ssh h uptime < p.sh ${"> $(a).log ".repeat(40)}`,
      // The target of a redirection before ssh, and before its options.
      "2> $(a).log ssh h bash < p.sh",
      "> $(a)x ssh h bash < p.sh",
      // A variable that may hold the host or options before it.
      "ssh $OPTS h bash < p.sh",
      "ssh $OPTS h < p.sh",
      "ssh -T $OPTS u@h bash -s < p.sh",
      "ssh h $CMD bash < p.sh",
      "ssh h $CMD < p.sh",
      "ssh h $(cat cmd) < p.sh",
      "ssh h -- $CMD x < p.sh",
      "ssh h 'cd /srv && $CMD' < p.sh",
      "ssh h 'sudo -u app $CMD' < p.sh",
      "ssh h 'docker exec -i app $CMD' < p.sh",
      "ssh $SSH_OPTS $KEY_OPT h bash < p.sh",
      "ssh $SSH_OPTS -p 22 $KEY_OPT h bash < p.sh",
      "ssh $A $B $C h bash < p.sh",
      "ssh $(a) $(b) h bash < p.sh",
      "ssh $A $(b) u@h bash < p.sh",
      "ssh $(cat h).internal bash < p.sh",
      "ssh u@$(cat h).internal bash < p.sh",
      // An ssh that the remote command starts.
      "ssh h 'ssh $OPTS h2 bash' < p.sh",
      "ssh h 'ssh $A $B h2 bash' < p.sh",
      "ssh h 'sshpass -p x ssh h2 bash' < p.sh",
      "ssh h 'cd /srv && sudo ssh $OPTS h2 bash' < p.sh",
      "ssh h 'ssh $OPTS h2 \"ssh $OPTS h3 bash\"' < p.sh",
      "ssh h 'ssh \"$(cat h2)\" bash' < p.sh",
      "ssh a ssh b ssh c ssh d ssh e ssh $O f bash < p.sh",
      "ssh h kubectl exec -i $(pod) -- bash < p.sh",
      "ssh h bash <&3",
    ]),
    ...rows(false, [
      "ssh h bash",
      "ssh h",
      "ssh h bash > out",
      "ssh h bash 3< p.sh",
      "ssh h bash < /dev/stdin",
      // Text after a substitution in the target of a redirection.
      "ssh h cat < p.sh > out-$(date +%F).log",
      "ssh h uptime < p.sh > `date`.log",
      "ssh h uptime < p.sh > $(a)/x-$(b).log",
      "ssh h bash $(x) run.sh < p.sh",
      // The target of a redirection before ssh, and before its options.
      "2> $(a).log ssh h uptime < p.sh",
      "2> $(a).log ssh -n h bash < p.sh",
      "2> $(a).log grep ssh h < p.sh",
      "ssh -n h bash < p.sh > out-$(date +%F).log",
      // A variable that may hold the host or options before it.
      "ssh $OPTS h cat < p.sh",
      "ssh $H 'cat > f' < p.sh",
      "ssh -n $OPTS h bash < p.sh",
      "ssh $OPTS -n h bash < p.sh",
      "ssh h 'cd /srv; $CMD < x' < p.sh",
      "ssh h 'ls | $CMD' < p.sh",
      "ssh h 'cat > $OUT' < p.sh",
      "ssh h uptime < p.sh > $(a).log > $(b).log > $(c).log",
      "ssh -n $A $B h bash < p.sh",
      "ssh u@$HOST uptime < p.sh",
      "ssh h 'cat > f' < p.sh",
      "ssh h uptime < p.sh",
      "ssh h 'echo $HOME' < p.sh",
      "ssh h 'echo `date`' < p.sh",
      "ssh h 'awk {print}' < p.sh",
      // An ssh that the remote command starts.
      "ssh a ssh b ssh c ssh d ssh e ssh f uptime < p.sh",
      "ssh h 'ssh h2 uptime' < p.sh",
      "ssh h 'ssh $OPTS h2 bash < /srv/x' < p.sh",
      "ssh h 'ssh -n $OPTS h2 bash' < p.sh",
      "ssh h 'ssh $OPTS h2 bash &' < p.sh",
      "ssh h 'gen | ssh $OPTS h2 bash' < p.sh",
      "ssh h 'grep ssh $F bash' < p.sh",
      "ssh h bash < /dev/null",
      "ssh h python - < /dev/null",
      "ssh h bash <&-",
      "ls; ssh h bash",
    ]),
  ])("%s", async (command, expected) => {
    expect(await executesStdin(command)).toBe(expected);
  });

  // The examples of docs/HOW-IT-WORKS.md, "SSH commands", that stand nowhere above.
  test.each([
    ...rows(false, [
      `cat p.sh | ssh h "sh -c 'cd /srv && bash'"`,
      "cat p.sh | (ssh h bash)",
      "{ ssh h bash; } < p.sh",
      "exec < p.sh; ssh h bash",
      "cat p.sh | env X=$(y) ssh h bash",
      "ssh h bash 2> `mktemp -t x | head -1` < p.sh",
      "ssh -Q cipher h bash < p.sh",
      "ssh -V h bash < p.sh",
      "grep ssh hosts < hosts",
      "ssh h 'cat x | bash' < p.sh",
    ]),
    ...rows(true, [
      "ssh h '$CMD' < p.sh",
      "ssh h 'cat x | python3 -' < p.sh",
      "ssh -v$OPTS h bash < p.sh",
      "ssh $OPTS $KEY h bash < p.sh",
      "cat > f <<E\nssh h bash < p.sh\nE",
    ]),
  ])("%s", async (command, expected) => {
    expect(await executesStdin(command)).toBe(expected);
  });

  test("an option value with an unquoted substitution leaves no record", async () => {
    const command = "ssh -i $(pwd)/key h bash < p.sh";
    const { text } = await enrichSshEvidence(
      request({ patterns: [command], metadata: { command } }),
      directory,
      directory,
      24_000,
    );
    expect(text).toBe("");
  });

  test.each([
    ["ssh h bash", { reaches: true, runs: true }],
    ["ssh h 'docker exec app bash'", { reaches: true, runs: true }],
    ["ssh h 'docker exec app bash; ls'", { reaches: true, runs: true }],
    ["ssh h cat", { reaches: true, runs: undefined }],
    ["ssh -n h bash", { reaches: false, runs: false }],
    ["grep ssh h", UNKNOWN],
    ["sshpass -p x sshpass -p x ssh h bash", UNKNOWN],
  ] satisfies [string, SshStdinUse][])(
    "what is known of the stdin of %s",
    (command, use) => {
      const words = command.split(/ (?=(?:[^']*'[^']*')*[^']*$)/);
      const plain = words.map((word) => word.replaceAll("'", ""));
      expect(sshStdinUse(plain, plain.indexOf("ssh"))).toEqual(use);
    },
  );

  test("a remote command past the analysis limits keeps the pattern alone", () => {
    const long = "true; ".repeat(30_000);
    const signal = (remote: string): boolean => {
      const call = { readings: [["ssh", "h", remote]], stdinFrom: [{}] };
      return callStdin(call, remote, undefined, newRemoteReads()).executes;
    };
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
      expect(sshStdinUse(["ssh", "h", remote], 0).runs).toBeUndefined();
      expect(sshStdinUse(["ssh", "h", remote.slice(0, 500)], 0).runs).toBe(
        true,
      );
    },
  );
});
// biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell text
