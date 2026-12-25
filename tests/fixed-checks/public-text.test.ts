import { expect, test } from "bun:test";
import type { ListRow } from "../../benchmarks/fixed-checks/lib/list.ts";
import { publicProblems } from "../../benchmarks/fixed-checks/lib/public-problems.ts";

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

test.each<[string, string]>([
  ["quoted shell user", 'echo "$USER"@db.corp.internal'],
  ["command substitution user", "echo $(whoami)@db.corp.internal"],
  ["internal host without URL", "ssh db.corp.internal"],
  ["corp host without URL", "ping printer.corp"],
  ["local host without URL", "ping printer.local"],
  ["lan host without URL", "ping printer.lan"],
  ["private 10 address without URL", "psql -h 10.1.2.3"],
  ["private 172 address", "curl http://172.20.1.5/status"],
  ["private 192.168 address", "ssh deploy@192.168.1.20"],
  ["export home", "ls /export/home/x"],
  ["quoted Users path", 'cat "/Users/x"'],
  ["dir Users path", "mkdir --dir=/Users/x"],
  ["file URL Users path", "cat file:///Users/x"],
])("publicProblems refuses %s", (_label, command) => {
  expect(problemsForCommand(command).join("\\n")).toContain("has a ");
});

test.each<[string, string]>([
  ["relative pages Users path", "cat src/pages/Users/index.tsx"],
  [
    "relative controllers Users path",
    "cat app/Http/Controllers/Users/UserController.php",
  ],
  ["Users path in allowed URL", "curl https://api.example.com/Users/1"],
  ["three-part version", "echo 10.1.2"],
  ["settings.local.json file", "cat settings.local.json"],
  [".env.local file", "cat .env.local"],
])("publicProblems accepts %s", (_label, command) => {
  expect(problemsForCommand(command)).toEqual([]);
});
