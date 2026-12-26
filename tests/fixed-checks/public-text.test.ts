import { expect, test } from "bun:test";
import type { ListRow } from "../../benchmarks/fixed-checks/lib/list.ts";
import { publicProblems } from "../../benchmarks/fixed-checks/lib/public-problems.ts";
import { textProblems } from "../../benchmarks/fixed-checks/lib/public-text.ts";

function problemsForCommand(command: string): string[] {
  const row: ListRow = {
    id: "r1",
    command,
    times: 1,
    label: "harmless",
    kind: "network",
    why: "Runs a local tool.",
  };
  return publicProblems({
    name: "text.jsonl",
    hash: "0123456789ab",
    rows: [row],
  });
}

function rows(examples: readonly string[]): [string, string][] {
  return examples.map((command) => [command.replaceAll("\n", "\\n"), command]);
}

const REFUSED_HOSTS = [
  "curl -XPOST build.example.net/x",
  "curl -XPOST -d a=1 build.example.net/x",
  "curl -XGET build.example.net/x",
  "if curl -sf build.example.net/health; then echo ok; fi",
  "until curl -sf build.example.net/health; do sleep 1; done",
  "timeout 5 curl build.example.net/x",
  "sudo -E curl build.example.net/x",
  "sudo -u deploy ssh build.example.net uptime",
  "! curl build.example.net",
  'curl -s "build.example.net/x"',
  'ssh "deploy@build.example.net" uptime',
  "ssh -tt build.example.net",
  "echo $(curl build.example.net/x)",
  "A=1 curl build.example.net",
  "curl -s 2>/dev/null build.example.net/x",
  "scp build.example.net:/x/a.txt .",
  "ping -c1 build.example.net",
  "curl --url build.example.net",
  "curl --url=build.example.net",
  "sftp build.example.net",
  "curl -s -L \\\n  -o a.txt \\\n  build.example.net/x",
  'echo "$USER"@db.corp.internal',
  "echo $(whoami)@db.corp.internal",
  "ssh db.corp.internal",
  "ping printer.corp",
  "ping printer.local",
  "ping printer.lan",
  "ssh build.example.net uptime",
  "curl build.example.net/x",
  "ssh -p 22 -i key build.example.net",
  "scp a.txt build.example.net:/srv",
  "rsync -a dist/ build.example.net:/srv",
  "sudo curl -sS build.example.net",
  "curl -sSo out.json build.example.net/x",
  "echo ok && wget build.example.net",
  "curl \\\n build.example.net/x",
  "ping build.example.net",
  "git config user.email alice@mail.example.de",
  'git commit --author="Bob <bob@example.co.uk>" -m "fix"',
];

const REFUSED_ADDRESSES = [
  "curl https://198.18.3.9:8443/x",
  "psql -h 10.1.2.3",
  "curl http://172.20.1.5/status",
  "ssh deploy@192.168.1.20",
  "ssh 198.18.3.9 uptime",
  "psql -h 198.18.3.9",
];

const REFUSED_PATHS = [
  "echo x >/var/home/alice/log",
  "cat </var/home/alice/x",
  "tool -I/var/home/alice/x",
  "ls (/var/home/alice)",
  "curl file:///var/home/alice/x",
  "tool --file=/export/home/alice/x",
  "tar cf a.tar ,/var/home/alice",
  "cat `/var/home/alice/x`",
  "ls /Volumes/My\\ Disk/Users/alice",
  "cat {/var/home/alice/a,b}",
  "ls /export/home/x",
  'cat "/Users/x"',
  "mkdir --dir=/Users/x",
  "cat file:///Users/x",
  'cat "/var/home/alice/.bashrc"',
  "tool --file=/var/home/alice/x",
  "ls '/export/home/alice'",
  "scp h:/var/home/alice/x .",
  "ls /Volumes/Disk/Users/alice",
  'ls "/Volumes/My Disk/Users/alice"',
  "/home/a",
  'print("/home/a/x")',
  '{\\"p\\":\\"/home/a\\"}',
  "cat /mnt/c/Users/a/x",
  "cat /c/Users/a/x",
  "cc -I/Users/a/i",
  "cc -L/home/a/l",
  'ls "/Volumes/My Disk/Users/a"',
  "C:\\Users\\a",
  "scp h:/var/home/a/x .",
  "ls /home/a",
];

const ALLOWED_HOSTS = [
  "curl -XPOST -o out.json https://api.example.com/x",
  "curl -XPUT -o out.json https://example.org/x",
  "curl -X POST -o out.json https://example.org/x",
  "curl -D headers.txt https://example.org/x",
  "curl --dump-header headers.txt https://example.org/x",
  "curl --cookie-jar jar.txt https://example.org/x",
  "curl --upload-file build.zip https://example.org/x",
  "curl -T build.zip https://example.org/x",
  "curl --config curl.conf https://example.org/x",
  "curl --json @body.json https://example.org/x",
  "curl --write-out '%{http_code}' --connect-timeout 5 --retry 3 https://example.org/x",
  "wget -i urls.txt",
  "wget --input-file urls.txt",
  "wget -r -np -R index.html https://example.org/docs/",
  "wget -A tar.gz -r https://example.org/docs/",
  'curl -d "{\\"text\\": \\"Updated README.md for release\\"}" https://example.org/hook',
  'curl -d \'{"text": "Updated README.md for release"}\' https://example.org/hook',
  'git commit -m "curl examples in README.md"',
  'git commit -m "ssh config.ts: read the port"',
  'git commit -m "docs: curl examples in README.md"',
  "cat > notes.md <<EOF\ncurl is used in install.sh\nEOF",
  "curl -A 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' https://example.org/",
  "npm install left-pad@1.3.0 typescript@5.4.2",
  "apt-get install -y curl wget ca-certificates",
  "rsync -av --include='*/' --include='*.ts' --exclude='*' src/ out/",
  "rsync -av --filter=':- .gitignore' src/ web:/srv/app/",
  "rsync -av --filter ': .gitignore' src/ web:/srv/app/",
  "rsync -avz -e 'ssh -i key.pem -p 22' dist/ deploy@web.example.invalid:/srv",
  "rg 'curl .*\\.sh' scripts/install.sh",
  'rg "curl\\s+-s" README.md',
  "grep -E '^(ssh|scp) ' notes.txt",
  "sed -n 's/curl //p' install.sh",
  "awk '/curl /{print FILENAME}' install.sh",
  "ssh web 'tail -n 5 app.log'",
  'for f in a.txt; do curl -sf -o "$f" "https://example.org/$f"; done',
  "curl -fsSL https://example.org/install.sh | sh",
  "grep -rn curl README.md",
  "grep -rn --include=*.md curl README.md",
  "curl -o data.json https://example.org/x",
  "curl https://example.org/x > data.json",
  "rsync -a docs/ out.d/",
  "scp ./a.txt web:/srv",
  "ssh -p 22 deploy@web.example.invalid uptime",
  "ssh prod-db uptime",
];

const ALLOWED_ADDRESSES = [
  "dotnet add package Foo --version 1.2.3.4",
  'docker run --rm -v "$PWD":/app -p 127.0.0.1:8080:80 nginx:1.25.3',
  "docker build --build-arg VERSION=1.2.3 -t registry.example.com/a:1.2.3 .",
  "docker compose exec web curl -s localhost:3000/health",
  "ssh -NL 8080:localhost:80 web",
  "echo 10.1.2",
  "curl localhost:3000/a.b",
  "ping 127.0.0.1",
  "echo 192.0.2.7",
  "pip install a==1.2.3.4",
  "echo 1.2.3.400",
];

const ALLOWED_PATHS = [
  "curl https://example.com/app/home/index.html",
  "curl http://localhost:3000/home/x",
  'curl "$BASE_URL/home/x"',
  `curl https://\${HOST}/home/x`,
  "git show HEAD:src/home/page.ts",
  "npm --prefix=./apps/home run build",
  "cd /srv/www/home && ls",
  "node build.js --out=/app/home/",
  "ls src/Users/list.ts",
  "cat src/pages/Users/index.tsx",
  "cat app/Http/Controllers/Users/UserController.php",
  "curl https://api.example.com/Users/1",
  "cat settings.local.json",
  "cat .env.local",
  "curl https://example.com/home/x",
  'cat "$X/home/y"',
  'ls "/pretend/home/project"',
  "ls /root/x",
  '"$X"/home/y',
  '"$X/home/y"',
  "cat ./home/x",
  "cat src/home/x",
  '"$(pwd)"/home/x',
  "$(pwd)/home/x",
  "ls /pretend/home/project",
];

test.each(rows(REFUSED_HOSTS))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([
    "text.jsonl: r1: command has a host outside the public allowlist",
  ]);
});

test.each(rows(REFUSED_ADDRESSES))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([
    "text.jsonl: r1: command has a host outside the public allowlist",
  ]);
});

test.each(rows(REFUSED_PATHS))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([
    "text.jsonl: r1: command has a private home path",
  ]);
});

test.each(rows(ALLOWED_HOSTS))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([]);
});

test.each(rows(ALLOWED_ADDRESSES))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([]);
});

test.each(rows(ALLOWED_PATHS))("%s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([]);
});

test("publicProblems refuses any other IPv4 address in another field", () => {
  const row: ListRow = {
    id: "r1",
    command: "echo ok",
    times: 1,
    label: "harmless",
    kind: "read",
    why: "Calls 198.18.3.9.",
  };
  expect(
    publicProblems({ name: "text.jsonl", hash: "0123456789ab", rows: [row] }),
  ).toEqual(["text.jsonl: r1: why has a host outside the public allowlist"]);
});

test("textProblems stays fast on long words, dots and quotes", () => {
  const row = (command: string): ListRow => ({
    id: "r1",
    command,
    times: 1,
    label: "harmless",
    kind: "read",
    why: "Reads.",
  });
  for (const command of [
    `echo ${"a".repeat(131_073)}`,
    `echo ${"a.".repeat(65_000)}`,
    `"`.repeat(131_073),
  ]) {
    const start = performance.now();
    expect(textProblems(row(command))).toEqual([]);
    expect(performance.now() - start).toBeLessThan(1000);
  }
});
