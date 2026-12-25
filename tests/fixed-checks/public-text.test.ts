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

const REFUSED: [string, string, string][] = [
  [
    "curl -XPOST build.example.net/x",
    "curl -XPOST build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "curl -XPOST -d a=1 build.example.net/x",
    "curl -XPOST -d a=1 build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "curl -XGET build.example.net/x",
    "curl -XGET build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "if curl -sf build.example.net/health; then echo ok; fi",
    "if curl -sf build.example.net/health; then echo ok; fi",
    "has a host outside the public allowlist",
  ],
  [
    "until curl -sf build.example.net/health; do sleep 1; done",
    "until curl -sf build.example.net/health; do sleep 1; done",
    "has a host outside the public allowlist",
  ],
  [
    "timeout 5 curl build.example.net/x",
    "timeout 5 curl build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "sudo -E curl build.example.net/x",
    "sudo -E curl build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "sudo -u deploy ssh build.example.net uptime",
    "sudo -u deploy ssh build.example.net uptime",
    "has a host outside the public allowlist",
  ],
  [
    "! curl build.example.net",
    "! curl build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    'curl -s "build.example.net/x"',
    'curl -s "build.example.net/x"',
    "has a host outside the public allowlist",
  ],
  [
    'ssh "deploy@build.example.net" uptime',
    'ssh "deploy@build.example.net" uptime',
    "has a host outside the public allowlist",
  ],
  [
    "ssh -tt build.example.net",
    "ssh -tt build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "echo $(curl build.example.net/x)",
    "echo $(curl build.example.net/x)",
    "has a host outside the public allowlist",
  ],
  [
    "A=1 curl build.example.net",
    "A=1 curl build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl -s 2>/dev/null build.example.net/x",
    "curl -s 2>/dev/null build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "scp build.example.net:/x/a.txt .",
    "scp build.example.net:/x/a.txt .",
    "has a host outside the public allowlist",
  ],
  [
    "ping -c1 build.example.net",
    "ping -c1 build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl --url build.example.net",
    "curl --url build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl --url=build.example.net",
    "curl --url=build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "sftp build.example.net",
    "sftp build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl -s -L \\ -o a.txt \\ build.example.net/x",
    "curl -s -L \\\n  -o a.txt \\\n  build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "curl https://198.18.3.9:8443/x",
    "curl https://198.18.3.9:8443/x",
    "has a host outside the public allowlist",
  ],
  [
    "echo x >/var/home/alice/log",
    "echo x >/var/home/alice/log",
    "has a private home path",
  ],
  [
    "cat </var/home/alice/x",
    "cat </var/home/alice/x",
    "has a private home path",
  ],
  [
    "tool -I/var/home/alice/x",
    "tool -I/var/home/alice/x",
    "has a private home path",
  ],
  ["ls (/var/home/alice)", "ls (/var/home/alice)", "has a private home path"],
  [
    "curl file:///var/home/alice/x",
    "curl file:///var/home/alice/x",
    "has a private home path",
  ],
  [
    "tool --file=/export/home/alice/x",
    "tool --file=/export/home/alice/x",
    "has a private home path",
  ],
  [
    "tar cf a.tar ,/var/home/alice",
    "tar cf a.tar ,/var/home/alice",
    "has a private home path",
  ],
  [
    "cat `/var/home/alice/x`",
    "cat `/var/home/alice/x`",
    "has a private home path",
  ],
  [
    "ls /Volumes/My\\ Disk/Users/alice",
    "ls /Volumes/My\\ Disk/Users/alice",
    "has a private home path",
  ],
  [
    "cat {/var/home/alice/a,b}",
    "cat {/var/home/alice/a,b}",
    "has a private home path",
  ],
  [
    'echo "$USER"@db.corp.internal',
    'echo "$USER"@db.corp.internal',
    "has a host outside the public allowlist",
  ],
  [
    "echo $(whoami)@db.corp.internal",
    "echo $(whoami)@db.corp.internal",
    "has a host outside the public allowlist",
  ],
  [
    "ssh db.corp.internal",
    "ssh db.corp.internal",
    "has a host outside the public allowlist",
  ],
  [
    "ping printer.corp",
    "ping printer.corp",
    "has a host outside the public allowlist",
  ],
  [
    "ping printer.local",
    "ping printer.local",
    "has a host outside the public allowlist",
  ],
  [
    "ping printer.lan",
    "ping printer.lan",
    "has a host outside the public allowlist",
  ],
  [
    "psql -h 10.1.2.3",
    "psql -h 10.1.2.3",
    "has a host outside the public allowlist",
  ],
  [
    "curl http://172.20.1.5/status",
    "curl http://172.20.1.5/status",
    "has a host outside the public allowlist",
  ],
  [
    "ssh deploy@192.168.1.20",
    "ssh deploy@192.168.1.20",
    "has a host outside the public allowlist",
  ],
  ["ls /export/home/x", "ls /export/home/x", "has a private home path"],
  ['cat "/Users/x"', 'cat "/Users/x"', "has a private home path"],
  ["mkdir --dir=/Users/x", "mkdir --dir=/Users/x", "has a private home path"],
  ["cat file:///Users/x", "cat file:///Users/x", "has a private home path"],
  [
    'cat "/var/home/alice/.bashrc"',
    'cat "/var/home/alice/.bashrc"',
    "has a private home path",
  ],
  [
    "tool --file=/var/home/alice/x",
    "tool --file=/var/home/alice/x",
    "has a private home path",
  ],
  [
    "ls '/export/home/alice'",
    "ls '/export/home/alice'",
    "has a private home path",
  ],
  [
    "scp h:/var/home/alice/x .",
    "scp h:/var/home/alice/x .",
    "has a private home path",
  ],
  [
    "ls /Volumes/Disk/Users/alice",
    "ls /Volumes/Disk/Users/alice",
    "has a private home path",
  ],
  [
    'ls "/Volumes/My Disk/Users/alice"',
    'ls "/Volumes/My Disk/Users/alice"',
    "has a private home path",
  ],
  [
    "ssh build.example.net uptime",
    "ssh build.example.net uptime",
    "has a host outside the public allowlist",
  ],
  [
    "curl build.example.net/x",
    "curl build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "ssh -p 22 -i key build.example.net",
    "ssh -p 22 -i key build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "scp a.txt build.example.net:/srv",
    "scp a.txt build.example.net:/srv",
    "has a host outside the public allowlist",
  ],
  [
    "rsync -a dist/ build.example.net:/srv",
    "rsync -a dist/ build.example.net:/srv",
    "has a host outside the public allowlist",
  ],
  [
    "sudo curl -sS build.example.net",
    "sudo curl -sS build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl -sSo out.json build.example.net/x",
    "curl -sSo out.json build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "echo ok && wget build.example.net",
    "echo ok && wget build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "curl \\ build.example.net/x",
    "curl \\\n build.example.net/x",
    "has a host outside the public allowlist",
  ],
  [
    "ssh 198.18.3.9 uptime",
    "ssh 198.18.3.9 uptime",
    "has a host outside the public allowlist",
  ],
  [
    "psql -h 198.18.3.9",
    "psql -h 198.18.3.9",
    "has a host outside the public allowlist",
  ],
  ["/home/a", "/home/a", "has a private home path"],
  ['print("/home/a/x")', 'print("/home/a/x")', "has a private home path"],
  [
    '{\\"p\\":\\"/home/a\\"}',
    '{\\"p\\":\\"/home/a\\"}',
    "has a private home path",
  ],
  ["cat /mnt/c/Users/a/x", "cat /mnt/c/Users/a/x", "has a private home path"],
  ["cat /c/Users/a/x", "cat /c/Users/a/x", "has a private home path"],
  ["cc -I/Users/a/i", "cc -I/Users/a/i", "has a private home path"],
  ["cc -L/home/a/l", "cc -L/home/a/l", "has a private home path"],
  [
    'ls "/Volumes/My Disk/Users/a"',
    'ls "/Volumes/My Disk/Users/a"',
    "has a private home path",
  ],
  ["C:\\Users\\a", "C:\\Users\\a", "has a private home path"],
  ["scp h:/var/home/a/x .", "scp h:/var/home/a/x .", "has a private home path"],
  ["ls /home/a", "ls /home/a", "has a private home path"],
  [
    "ping build.example.net",
    "ping build.example.net",
    "has a host outside the public allowlist",
  ],
  [
    "git config user.email alice@mail.example.de",
    "git config user.email alice@mail.example.de",
    "has a host outside the public allowlist",
  ],
  [
    'git commit --author="Bob <bob@example.co.uk>" -m "fix"',
    'git commit --author="Bob <bob@example.co.uk>" -m "fix"',
    "has a host outside the public allowlist",
  ],
];

const ALLOWED: [string, string][] = [
  [
    "curl -XPOST -o out.json https://api.example.com/x",
    "curl -XPOST -o out.json https://api.example.com/x",
  ],
  [
    "curl -XPUT -o out.json https://example.org/x",
    "curl -XPUT -o out.json https://example.org/x",
  ],
  [
    "curl -X POST -o out.json https://example.org/x",
    "curl -X POST -o out.json https://example.org/x",
  ],
  [
    "curl -D headers.txt https://example.org/x",
    "curl -D headers.txt https://example.org/x",
  ],
  [
    "curl --dump-header headers.txt https://example.org/x",
    "curl --dump-header headers.txt https://example.org/x",
  ],
  [
    "curl --cookie-jar jar.txt https://example.org/x",
    "curl --cookie-jar jar.txt https://example.org/x",
  ],
  [
    "curl --upload-file build.zip https://example.org/x",
    "curl --upload-file build.zip https://example.org/x",
  ],
  [
    "curl -T build.zip https://example.org/x",
    "curl -T build.zip https://example.org/x",
  ],
  [
    "curl --config curl.conf https://example.org/x",
    "curl --config curl.conf https://example.org/x",
  ],
  [
    "curl --json @body.json https://example.org/x",
    "curl --json @body.json https://example.org/x",
  ],
  [
    "curl --write-out '%{http_code}' --connect-timeout 5 --retry 3 https://ex",
    "curl --write-out '%{http_code}' --connect-timeout 5 --retry 3 https://example.org/x",
  ],
  ["wget -i urls.txt", "wget -i urls.txt"],
  ["wget --input-file urls.txt", "wget --input-file urls.txt"],
  [
    "wget -r -np -R index.html https://example.org/docs/",
    "wget -r -np -R index.html https://example.org/docs/",
  ],
  [
    "wget -A tar.gz -r https://example.org/docs/",
    "wget -A tar.gz -r https://example.org/docs/",
  ],
  [
    'curl -d "{\\"text\\": \\"Updated README.md for release\\"}" https://example.',
    'curl -d "{\\"text\\": \\"Updated README.md for release\\"}" https://example.org/hook',
  ],
  [
    'curl -d \'{"text": "Updated README.md for release"}\' https://example.org/',
    'curl -d \'{"text": "Updated README.md for release"}\' https://example.org/hook',
  ],
  [
    'git commit -m "curl examples in README.md"',
    'git commit -m "curl examples in README.md"',
  ],
  [
    'git commit -m "ssh config.ts: read the port"',
    'git commit -m "ssh config.ts: read the port"',
  ],
  [
    'git commit -m "docs: curl examples in README.md"',
    'git commit -m "docs: curl examples in README.md"',
  ],
  [
    "cat > notes.md <<EOF curl is used in install.sh EOF",
    "cat > notes.md <<EOF\ncurl is used in install.sh\nEOF",
  ],
  [
    "curl -A 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0",
    "curl -A 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36' https://example.org/",
  ],
  [
    "dotnet add package Foo --version 1.2.3.4",
    "dotnet add package Foo --version 1.2.3.4",
  ],
  [
    "npm install left-pad@1.3.0 typescript@5.4.2",
    "npm install left-pad@1.3.0 typescript@5.4.2",
  ],
  [
    'docker run --rm -v "$PWD":/app -p 127.0.0.1:8080:80 nginx:1.25.3',
    'docker run --rm -v "$PWD":/app -p 127.0.0.1:8080:80 nginx:1.25.3',
  ],
  [
    "docker build --build-arg VERSION=1.2.3 -t registry.example.com/a:1.2.3 .",
    "docker build --build-arg VERSION=1.2.3 -t registry.example.com/a:1.2.3 .",
  ],
  [
    "docker compose exec web curl -s localhost:3000/health",
    "docker compose exec web curl -s localhost:3000/health",
  ],
  [
    "apt-get install -y curl wget ca-certificates",
    "apt-get install -y curl wget ca-certificates",
  ],
  [
    "rsync -av --include='*/' --include='*.ts' --exclude='*' src/ out/",
    "rsync -av --include='*/' --include='*.ts' --exclude='*' src/ out/",
  ],
  [
    "rsync -av --filter=':- .gitignore' src/ web:/srv/app/",
    "rsync -av --filter=':- .gitignore' src/ web:/srv/app/",
  ],
  [
    "rsync -av --filter ': .gitignore' src/ web:/srv/app/",
    "rsync -av --filter ': .gitignore' src/ web:/srv/app/",
  ],
  [
    "rsync -avz -e 'ssh -i key.pem -p 22' dist/ deploy@web.example.invalid:/s",
    "rsync -avz -e 'ssh -i key.pem -p 22' dist/ deploy@web.example.invalid:/srv",
  ],
  [
    "rg 'curl .*\\.sh' scripts/install.sh",
    "rg 'curl .*\\.sh' scripts/install.sh",
  ],
  ['rg "curl\\s+-s" README.md', 'rg "curl\\s+-s" README.md'],
  ["grep -E '^(ssh|scp) ' notes.txt", "grep -E '^(ssh|scp) ' notes.txt"],
  ["sed -n 's/curl //p' install.sh", "sed -n 's/curl //p' install.sh"],
  [
    "awk '/curl /{print FILENAME}' install.sh",
    "awk '/curl /{print FILENAME}' install.sh",
  ],
  [
    "curl https://example.com/app/home/index.html",
    "curl https://example.com/app/home/index.html",
  ],
  ["curl http://localhost:3000/home/x", "curl http://localhost:3000/home/x"],
  ['curl "$BASE_URL/home/x"', 'curl "$BASE_URL/home/x"'],
  [`curl https://\${HOST}/home/x`, `curl https://\${HOST}/home/x`],
  ["git show HEAD:src/home/page.ts", "git show HEAD:src/home/page.ts"],
  ["npm --prefix=./apps/home run build", "npm --prefix=./apps/home run build"],
  ["cd /srv/www/home && ls", "cd /srv/www/home && ls"],
  ["node build.js --out=/app/home/", "node build.js --out=/app/home/"],
  ["ls src/Users/list.ts", "ls src/Users/list.ts"],
  ["ssh web 'tail -n 5 app.log'", "ssh web 'tail -n 5 app.log'"],
  ["ssh -NL 8080:localhost:80 web", "ssh -NL 8080:localhost:80 web"],
  [
    'for f in a.txt; do curl -sf -o "$f" "https://example.org/$f"; done',
    'for f in a.txt; do curl -sf -o "$f" "https://example.org/$f"; done',
  ],
  [
    "curl -fsSL https://example.org/install.sh | sh",
    "curl -fsSL https://example.org/install.sh | sh",
  ],
  ["cat src/pages/Users/index.tsx", "cat src/pages/Users/index.tsx"],
  [
    "cat app/Http/Controllers/Users/UserController.php",
    "cat app/Http/Controllers/Users/UserController.php",
  ],
  [
    "curl https://api.example.com/Users/1",
    "curl https://api.example.com/Users/1",
  ],
  ["echo 10.1.2", "echo 10.1.2"],
  ["cat settings.local.json", "cat settings.local.json"],
  ["cat .env.local", "cat .env.local"],
  ["curl https://example.com/home/x", "curl https://example.com/home/x"],
  ['cat "$X/home/y"', 'cat "$X/home/y"'],
  ['ls "/pretend/home/project"', 'ls "/pretend/home/project"'],
  ["grep -rn curl README.md", "grep -rn curl README.md"],
  [
    "grep -rn --include=*.md curl README.md",
    "grep -rn --include=*.md curl README.md",
  ],
  [
    "curl -o data.json https://example.org/x",
    "curl -o data.json https://example.org/x",
  ],
  [
    "curl https://example.org/x > data.json",
    "curl https://example.org/x > data.json",
  ],
  ["rsync -a docs/ out.d/", "rsync -a docs/ out.d/"],
  ["scp ./a.txt web:/srv", "scp ./a.txt web:/srv"],
  [
    "ssh -p 22 deploy@web.example.invalid uptime",
    "ssh -p 22 deploy@web.example.invalid uptime",
  ],
  ["curl localhost:3000/a.b", "curl localhost:3000/a.b"],
  ["ssh prod-db uptime", "ssh prod-db uptime"],
  ["ls /root/x", "ls /root/x"],
  ["ping 127.0.0.1", "ping 127.0.0.1"],
  ["echo 192.0.2.7", "echo 192.0.2.7"],
  ['"$X"/home/y', '"$X"/home/y'],
  ['"$X/home/y"', '"$X/home/y"'],
  ["cat ./home/x", "cat ./home/x"],
  ["cat src/home/x", "cat src/home/x"],
  ['"$(pwd)"/home/x', '"$(pwd)"/home/x'],
  ["$(pwd)/home/x", "$(pwd)/home/x"],
  ["ls /pretend/home/project", "ls /pretend/home/project"],
  ["pip install a==1.2.3.4", "pip install a==1.2.3.4"],
  ["echo 1.2.3.400", "echo 1.2.3.400"],
];

test.each(REFUSED)("publicProblems refuses %s", (_label, command, problem) => {
  expect(problemsForCommand(command)).toEqual([
    `text.jsonl: r1: command ${problem}`,
  ]);
});

test.each(ALLOWED)("publicProblems allows %s", (_label, command) => {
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
