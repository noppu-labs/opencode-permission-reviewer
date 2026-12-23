import { describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fsPromises from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { includeEvidenceFile } from "../src/modules/evidence/files/evidence-file-reader.ts";
import type { FileEvidence } from "../src/modules/evidence/files/file-evidence.ts";
import { enrichLocalScriptEvidence } from "../src/modules/evidence/local-script/local-script-evidence.ts";
import { enrichPackageScriptEvidence } from "../src/modules/evidence/package-script/package-script-evidence.ts";
import { enrichSshEvidence } from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { collectVerifiedSshScript } from "../src/modules/evidence/ssh/verified-script-evidence.ts";
import { ScriptAnalysisRegistry } from "../src/modules/evidence/ssh/verified-ssh-script.ts";
import { request } from "./helpers.ts";
import { useLinkedTree } from "./linked-path-fixtures.ts";

const tree = useLinkedTree();
const CLI = resolve(import.meta.dir, "../src/cli/explain.ts");
const OUTSIDE_ROOTS = "outside approved enrichment roots";

function read(source: string, directory = tree.root): Promise<FileEvidence> {
  return includeEvidenceFile(source, directory, tree.root, tree.root, 1_000);
}

interface ScriptRecord {
  path: string;
  status: string;
  reason?: string;
  content?: string;
}

async function scriptRecords(command: string): Promise<ScriptRecord[]> {
  const { text } = await enrichLocalScriptEvidence(
    request({ patterns: [command], metadata: { command } }),
    tree.root,
    tree.root,
    12_000,
  );
  return JSON.parse(text.slice(text.indexOf("\n") + 1)) as ScriptRecord[];
}

function piped(command: string): ReturnType<typeof enrichSshEvidence> {
  return enrichSshEvidence(
    request({ patterns: [command], metadata: { command } }),
    tree.root,
    tree.root,
    12_000,
  );
}

describe("evidence file reads through links", () => {
  test.each([
    ["link/../p.sh", "deep/p.sh", "DEEP"],
    ["./link/.././p.sh", "deep/p.sh", "DEEP"],
    ["chain/../p.sh", "deep/p.sh", "DEEP"],
    ["link/../er/../p.sh", "deep/p.sh", "DEEP"],
    ["link/../../p.sh", "p.sh", "TOP"],
  ])("%s reads %s and names it", async (source, path, mark) => {
    const expected = { path: join(tree.root, path), status: "included" };
    const content = `echo ${mark}\n`;
    expect(await read(source)).toMatchObject({ ...expected, content });
    expect(await read(`${tree.root}/${source}`)).toMatchObject({
      ...expected,
      content,
    });
  });

  test("a climb from a directory entered through a link leaves the real directory", async () => {
    expect(await read("../p.sh", join(tree.root, "link"))).toMatchObject({
      path: join(tree.root, "deep/p.sh"),
      content: "echo DEEP\n",
    });
  });

  test("a link out of the roots is blocked under the path as given", async () => {
    expect(await read("out/../p.sh")).toStrictEqual({
      source: "file",
      path: `${tree.root}/out/../p.sh`,
      status: "blocked",
      reason: OUTSIDE_ROOTS,
    });
  });

  test("a link into a sensitive folder is blocked", async () => {
    expect(await read("private/../p.sh")).toStrictEqual({
      source: "file",
      path: `${tree.root}/private/../p.sh`,
      status: "blocked",
      reason: "sensitive resolved path",
    });
  });

  test("a path that is sensitive as text stays blocked, whatever it leads to", async () => {
    expect(await read("link/../.ssh/p.sh")).toStrictEqual({
      source: "file",
      path: `${tree.root}/link/../.ssh/p.sh`,
      status: "blocked",
      reason: "sensitive path",
    });
  });

  test("a missing folder before .. makes the file unavailable", async () => {
    const result = await read("missing/../p.sh");
    expect(result).toMatchObject({
      path: `${tree.root}/missing/../p.sh`,
      status: "unavailable",
    });
    expect(result.reason).toContain("ENOENT");
    expect(result.content).toBeUndefined();
  });

  test("a file used as a folder makes the file unavailable", async () => {
    for (const source of ["p.sh/../deep/p.sh", "p.sh/", "p.sh/."]) {
      const result = await read(source);
      expect(result.status).toBe("unavailable");
      expect(result.content).toBeUndefined();
    }
  });

  test("no path with .. reaches the file system", async () => {
    // Bun before 1.4 removes `link/..` as text inside these calls.
    const spies = [
      spyOn(fsPromises, "realpath"),
      spyOn(fsPromises, "lstat"),
      spyOn(fsPromises, "stat"),
      spyOn(fsPromises, "open"),
      spyOn(fsPromises, "readlink"),
    ];
    try {
      for (const source of [
        "link/../p.sh",
        "chain/.././../p.sh",
        "sibling/../p.sh",
        "plain/../p.sh",
        "missing/../p.sh",
        "p.sh/../p.sh",
        "link/../p.sh/",
      ])
        await read(source);
      await read("../../p.sh", join(tree.root, "link/new"));
      await scriptRecords("cd link && node .././link/../p.js");
      await piped("cat link/../p.sh | ssh h.invalid 'bash -'");
      await collectVerifiedSshScript(
        {
          path: "link/../p.sh",
          destination: "h",
          sha256: "0".repeat(64),
          shell: "bash",
        },
        tree.root,
        tree.root,
        "s",
        "c",
        new ScriptAnalysisRegistry(),
      );
      for (const command of [
        "cd link && npm run x",
        "cd link/.. && npm run x",
        "cd link && cd ../plain && npm run x",
        "mkdir -p new && cd new && npm run x",
        "npm --prefix link/.. run x",
      ])
        await enrichPackageScriptEvidence(
          request({ patterns: [command], metadata: { command } }),
          tree.root,
          tree.root,
          12_000,
        );
      const given = spies.flatMap((spy) =>
        (spy.mock.calls as unknown[][]).map(([path]) => String(path)),
      );
      expect(given.length).toBeGreaterThan(20);
      expect(given.filter((path) => path.split("/").includes(".."))).toEqual(
        [],
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("a path the system finds too long is not read through a link", async () => {
    // The system's limit is 1024 bytes on macOS and 4096 on Linux.
    const steps = "er/../".repeat(process.platform === "darwin" ? 200 : 700);
    const result = await read(`link/../${steps}p.sh`);
    expect(result.status).toBe("unavailable");
    expect(result.reason).toContain("ENAMETOOLONG");
  });

  test.each([
    "p.sh/",
    "p.sh//",
    "p.sh/.",
    "p.sh//.",
    "p.sh/./",
    "link/../p.sh//",
  ])("%s asks for a folder, so the file is not read", async (source) => {
    const result = await read(source);
    expect(result.status).toBe("unavailable");
    expect(result.reason).toContain("ENOTDIR");
  });

  test("a missing file behind a link is reported under the path as given", async () => {
    const result = await read("out/../gone.sh");
    expect(result.reason).toContain("ENOENT");
    expect(JSON.stringify(result)).toContain("/out/../gone.sh");
    expect(JSON.stringify(result)).not.toContain(tree.outside);
  });

  test.each([
    "p.sh",
    "./p.sh",
    "deep//p.sh",
    "plain/../p.sh",
    "deep/er/../../p.sh",
    "sibling/../p.sh",
    "link/p.sh",
    "../p.sh",
    "gone.sh",
    "./gone.sh",
    "plain/../gone.sh",
    "plain/../gone/p.sh",
    "deep/",
  ])("%s keeps the path resolved as text", async (source) => {
    const path = resolve(tree.root, source);
    expect(await read(source)).toStrictEqual(await read(path));
    expect((await read(source)).path).toBe(path);
  });
});

describe("local script evidence through links", () => {
  test.each([
    ["bash link/../p.sh", "deep/p.sh", "DEEP"],
    ["python3 link/../p.py", "deep/p.py", "DEEP"],
    ["cd link && bash ../p.sh", "deep/p.sh", "DEEP"],
    ["cd link && node ../p.js", "deep/p.js", "DEEP"],
    ["cd link/.. && bash p.sh", "p.sh", "TOP"],
    ["cd link && cd .. && bash p.sh", "p.sh", "TOP"],
    ["cd link && node .././p.js", "deep/p.js", "DEEP"],
    ["cd link && node ./../p.js", "deep/p.js", "DEEP"],
    ["cd link && node ../../link/../p.js", "p.js", "TOP"],
    ["node link/../p.js", "p.js", "TOP"],
    ["node22 ./link/../p.js", "p.js", "TOP"],
    ["node missing/../p.js", "p.js", "TOP"],
    ["node p.js/../deep/p.js", "deep/p.js", "DEEP"],
    ["node p.js/", "p.js", "TOP"],
    ["node --require ./link/../p.js -e 0", "p.js", "TOP"],
    ["node --import=./link/../p.js -e 0", "p.js", "TOP"],
    ["node --test link/../p.js", "p.js", "TOP"],
    ["node plain/../p.js", "p.js", "TOP"],
    ["node sibling/../p.js", "p.js", "TOP"],
  ])("%s shows %s", async (command, path, mark) => {
    const [record, ...rest] = await scriptRecords(command);
    expect(rest).toEqual([]);
    expect(record?.path).toBe(join(tree.root, path));
    expect(record?.content).toContain(mark);
  });

  test.each([
    ["mkdir -p new && cd new && bash ../p.sh", "p.sh", "TOP"],
    [
      "mkdir -p new/er && cd new/er && bash ./.././../deep/p.sh",
      "deep/p.sh",
      "DEEP",
    ],
    ["mkdir -p new && cd new && bash ..//p.sh", "p.sh", "TOP"],
    ["mkdir -p new && cd new && node ../p.js", "p.js", "TOP"],
    ["mkdir -p new && cd new && node ../link/../p.js", "p.js", "TOP"],
    ["mkdir -p new && cd new && bun ../p.js", "p.js", "TOP"],
    ["mkdir -p new && cd new && bash ../link/../p.sh", "deep/p.sh", "DEEP"],
    [
      "mkdir -p link/new && cd link/new && bash ../../p.sh",
      "deep/p.sh",
      "DEEP",
    ],
    ["mkdir -p link/new && cd link/new && bash ../p.sh", "link/p.sh", "INNER"],
    [
      "mkdir -p link/new && cd link/new && node ../../p.js",
      "deep/p.js",
      "DEEP",
    ],
    ["rm p.py && mkdir p.py && cd p.py && bash ../p.sh", "p.sh", "TOP"],
  ])(
    "%s takes the new folder as an ordinary one",
    async (command, path, mark) => {
      const [record] = await scriptRecords(command);
      expect(record?.path).toBe(join(tree.root, path));
      expect(record?.content).toContain(mark);
    },
  );

  test("a new working directory does not cover a missing folder in the path", async () => {
    for (const command of [
      "cd new && bash missing/../../p.sh",
      "cd new && bash ../missing/../p.sh",
      "cd new && bash ../new/../p.sh",
    ])
      expect(await scriptRecords(command)).toMatchObject([
        { status: "unavailable" },
      ]);
  });

  test("a new folder below a link out of the roots is blocked", async () => {
    expect(
      await scriptRecords("mkdir out/new && cd out/new && bash ../../p.sh"),
    ).toMatchObject([
      {
        path: `${tree.root}/out/../p.sh`,
        status: "blocked",
        reason: OUTSIDE_ROOTS,
      },
    ]);
  });

  test("the two files behind one path text are two records", async () => {
    const records = await scriptRecords("bash p.sh && bash link/../p.sh");
    expect(records.map(({ path, content }) => [path, content])).toEqual([
      [join(tree.root, "p.sh"), "echo TOP\n"],
      [join(tree.root, "deep/p.sh"), "echo DEEP\n"],
    ]);
  });

  test("node's text reading of a path is one record with the plain path", async () => {
    const records = await scriptRecords("node p.js && node link/../p.js");
    expect(records.map(({ path }) => path)).toEqual([join(tree.root, "p.js")]);
  });

  test("node's text reading takes the checks of any file", async () => {
    const outside = `../${basename(tree.outside)}/p.js`;
    const [climbed] = await scriptRecords(`node link/../${outside}`);
    expect(climbed).toMatchObject({ status: "blocked", reason: OUTSIDE_ROOTS });
    await Bun.write(join(tree.root, "out/p.js"), "OUTSIDE\n");
    await Bun.write(join(tree.root, "private/p.js"), "PRIVATE\n");
    const [followed] = await scriptRecords("node missing/../out/p.js");
    expect(followed).toMatchObject({
      path: join(tree.root, "out/p.js"),
      status: "blocked",
      reason: OUTSIDE_ROOTS,
    });
    const [hidden] = await scriptRecords("node missing/../private/p.js");
    expect(hidden?.reason).toBe("sensitive resolved path");
  });

  test("one file named twice through ordinary folders is one record", async () => {
    expect(
      await scriptRecords("bash p.sh; bash ./p.sh; bash plain/../p.sh"),
    ).toHaveLength(1);
  });

  test.each([
    "bun missing/../p.js",
    "bun link/../p.js",
    "bun run link/../p.js",
    "deno run link/../p.js",
    "tsx link/../p.js",
  ])("%s shows neither of the files it may run", async (command) => {
    const [record] = await scriptRecords(command);
    expect(record?.status).toBe("unavailable");
    expect(record?.path).toMatch(/\/(?:link|missing)\/\.\.\/p\.js$/);
    expect(record?.reason).toContain("symbolic link or a missing folder");
    expect(record?.content).toBeUndefined();
  });
});

describe("piped ssh file evidence through links", () => {
  test.each(["cat link/../p.sh", "cd link && cat ../p.sh"])(
    "%s sends the file behind the link",
    async (producer) => {
      const result = await piped(`${producer} | ssh host.invalid 'bash -'`);
      expect(result.preflightDenial).toBeUndefined();
      expect(result.audit).toMatchObject([
        { stdinSource: join(tree.root, "deep/p.sh"), stdinStatus: "included" },
      ]);
      expect(result.text).toContain("echo DEEP");
      expect(result.text).not.toContain("echo TOP");
    },
  );

  test("a link out of the roots is blocked without its content", async () => {
    const result = await piped("cat out/../p.sh | ssh host.invalid 'bash -'");
    expect(result.audit).toMatchObject([
      { stdinStatus: "blocked", stdinReason: OUTSIDE_ROOTS },
    ]);
    expect(result.text).not.toMatch(/echo (?:TOP|OUTSIDE)/);
  });

  test("a missing folder is denied, unless an earlier command may create it", async () => {
    const send = "cat missing/../p.sh | ssh host.invalid 'bash -'";
    const denied = await piped(send);
    expect(denied.preflightDenial).toContain(
      `does not exist after a second check: ${tree.root}/missing/../p.sh.`,
    );
    expect(denied.text).not.toContain("echo TOP");

    const created = await piped(`mkdir missing && ${send}`);
    expect(created.preflightDenial).toBeUndefined();
    expect(created.audit).toMatchObject([{ stdinStatus: "unavailable" }]);
    expect(created.text).not.toContain("echo TOP");
  });
});

describe("a piped ssh file read from a new working directory", () => {
  const send = "cat ../p.sh | ssh host.invalid 'bash -'";

  test.each([`mkdir -p new && cd new && ${send}`, `cd new && ${send}`])(
    "%s sends the file above the folder",
    async (command) => {
      const result = await piped(command);
      expect(result.preflightDenial).toBeUndefined();
      expect(result.audit).toMatchObject([
        { stdinSource: join(tree.root, "p.sh"), stdinStatus: "included" },
      ]);
      expect(result.text).toContain("echo TOP");
    },
  );

  test("a file missing above the folder is still denied", async () => {
    const result = await piped(
      "cd new && cat ../gone.sh | ssh host.invalid 'bash -'",
    );
    expect(result.preflightDenial).toContain(join(tree.root, "gone.sh"));
  });
});

describe("a piped ssh file below a file", () => {
  const send = "cat p.sh/x.sh | ssh host.invalid 'bash -'";

  test.each([send, "cat p.sh/../gone.sh | ssh host.invalid 'bash -'"])(
    "%s is denied as missing",
    async (command) => {
      const result = await piped(command);
      expect(result.preflightDenial).toContain("does not exist");
      expect(result.audit).toMatchObject([{ stdinStatus: "unavailable" }]);
    },
  );

  test("an earlier command that may create the folder prevents the denial", async () => {
    const result = await piped(
      `rm p.sh && mkdir p.sh && cp a.sh p.sh/x.sh && ${send}`,
    );
    expect(result.preflightDenial).toBeUndefined();
    expect(result.audit).toMatchObject([{ stdinStatus: "unavailable" }]);
  });
});

describe("verified ssh scripts through links", () => {
  const sha256 = createHash("sha256").update("echo DEEP\n").digest("hex");

  test("the file behind the link is the one checked against the hash", async () => {
    const collect = (
      path: string,
      start = ".",
    ): ReturnType<typeof collectVerifiedSshScript> =>
      collectVerifiedSshScript(
        { path, destination: "host.invalid", sha256, shell: "bash" },
        tree.root,
        tree.root,
        "scope",
        "config",
        new ScriptAnalysisRegistry(),
        { directory: join(tree.root, start) },
      );
    expect(await collect("link/../p.sh")).toMatchObject({ status: "full" });
    expect(await collect("p.sh")).toMatchObject({ status: "unavailable" });
    expect(await collect("../deep/p.sh", "new")).toMatchObject({
      status: "full",
    });
    expect((await collect("out/../p.sh")).text).toContain("reason: blocked");
  });

  test("the script command prints the hash of the file behind the link", async () => {
    const run = (file: string): ReturnType<typeof Bun.spawnSync> =>
      Bun.spawnSync(
        [process.execPath, CLI, "script", "command"].concat(
          ["--file", file],
          ["--host", "host.invalid"],
        ),
        { cwd: tree.root },
      );
    const printed = run("link/../p.sh");
    expect(printed.exitCode).toBe(0);
    expect(String(printed.stdout)).toContain(sha256);
    expect(String(printed.stdout)).toContain("cat -- link/../p.sh |");
    expect(run("out/../p.sh").exitCode).toBe(1);
    expect(run("missing/../p.sh").exitCode).toBe(1);
  });
});
