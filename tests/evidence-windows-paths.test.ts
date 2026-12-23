import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import * as fsPromises from "node:fs/promises";
import * as nodePath from "node:path";
import { evidenceSourcePath } from "../src/modules/evidence/files/evidence-source-path.ts";
import { enrichLocalScriptEvidence } from "../src/modules/evidence/local-script/local-script-evidence.ts";
import { enrichPackageScriptEvidence } from "../src/modules/evidence/package-script/package-script-evidence.ts";
import { enrichSshEvidence } from "../src/modules/evidence/ssh/ssh-evidence.ts";
import { request } from "./helpers.ts";
import { useLinkedTree } from "./linked-path-fixtures.ts";

const ROOT = "C:\\repo";
const tree = useLinkedTree();
let restore = (): void => undefined;

/** Runs the evidence code with the Windows half of `node:path`. `C:\repo` is the tree on disk, and
 *  no other path exists. */
beforeEach(async () => {
  await Bun.write(
    `${tree.root}/package.json`,
    JSON.stringify({ scripts: { run: "bash plain/../p.sh" } }),
  );
  const onDisk = (path: unknown): string =>
    String(path).startsWith(ROOT)
      ? `${tree.root}${String(path).slice(ROOT.length).replaceAll("\\", "/")}`
      : String(path).startsWith(tree.root)
        ? String(path)
        : "/nowhere";
  const { lstat, open, realpath, stat } = { ...fsPromises };
  const { win32 } = nodePath;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  // Before the first change, so a failure below cannot leave Windows paths to other tests.
  restore = (): void => {
    mock.restore();
    if (platform) Object.defineProperty(process, "platform", platform);
  };
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  spyOn(nodePath, "resolve").mockImplementation(win32.resolve);
  spyOn(nodePath, "join").mockImplementation(win32.join);
  spyOn(nodePath, "normalize").mockImplementation(win32.normalize);
  spyOn(nodePath, "dirname").mockImplementation(win32.dirname);
  spyOn(nodePath, "relative").mockImplementation(win32.relative);
  spyOn(nodePath, "isAbsolute").mockImplementation(win32.isAbsolute);
  spyOn(fsPromises, "lstat").mockImplementation(((path: string) =>
    lstat(onDisk(path))) as typeof lstat);
  spyOn(fsPromises, "stat").mockImplementation(((path: string) =>
    stat(onDisk(path))) as typeof stat);
  spyOn(fsPromises, "realpath").mockImplementation(((path: string) =>
    realpath(onDisk(path))) as typeof realpath);
  spyOn(fsPromises, "open").mockImplementation(((path: string, flags: number) =>
    open(onDisk(path), flags)) as typeof open);
});

afterEach(() => restore());

async function evidence(
  enrich:
    | typeof enrichLocalScriptEvidence
    | typeof enrichPackageScriptEvidence
    | typeof enrichSshEvidence,
  command: string,
): Promise<{ text: string; preflightDenial?: string }> {
  return enrich(
    request({ patterns: [command], metadata: { command } }),
    ROOT,
    ROOT,
    12_000,
  );
}

describe("evidence paths on Windows", () => {
  test.each([
    [ROOT, "plain/../p.sh", "C:\\repo\\p.sh"],
    [ROOT, "plain\\..\\p.sh", "C:\\repo\\p.sh"],
    [`${ROOT}\\new`, "../p.sh", "C:\\repo\\p.sh"],
    [ROOT, "C:/repo/plain/../p.sh", "C:\\repo\\p.sh"],
    ["C:\\", "a/../../p.sh", "C:\\p.sh"],
    ["\\\\host\\share\\a", "../b/../p.sh", "\\\\host\\share\\p.sh"],
    [ROOT, "link/../p.sh", "C:\\repo\\p.sh"],
    [ROOT, "p.sh/", "C:\\repo\\p.sh"],
  ])("from %s, %s is resolved as text", async (directory, source, path) => {
    expect(await evidenceSourcePath(directory, source)).toEqual({
      opened: path,
      name: path,
    });
  });

  test.each([
    ["bash plain/../p.sh", "p.sh", "TOP"],
    ["cd plain && bash ../p.sh", "p.sh", "TOP"],
    ["mkdir -p new && cd new && bash ../p.sh", "p.sh", "TOP"],
    ["python3 ./plain/../p.py", "p.py", "TOP"],
    ["bun plain/../p.js", "p.js", "TOP"],
    ["bun link/../p.js", "p.js", "TOP"],
    ["node plain/../p.js", "p.js", "TOP"],
    ["node C:/repo/link/../p.js/", "p.js", "TOP"],
    ["bash deep/p.sh", "deep\\p.sh", "DEEP"],
  ])("%s shows %s", async (command, path, mark) => {
    const { text } = await evidence(enrichLocalScriptEvidence, command);
    expect(JSON.parse(text.slice(text.indexOf("\n") + 1))).toMatchObject([
      {
        path: `${ROOT}\\${path}`,
        status: "included",
        content: expect.stringContaining(mark),
      },
    ]);
  });

  test("a missing script is reported", async () => {
    const { text } = await evidence(
      enrichLocalScriptEvidence,
      "bash plain/../gone.sh",
    );
    expect(text).toContain("unavailable");
    expect(text).toContain("ENOENT");
  });

  test("a file piped to ssh is denied only when it is missing", async () => {
    const send = (path: string): ReturnType<typeof evidence> =>
      evidence(enrichSshEvidence, `cat ${path} | ssh host.invalid bash`);
    const sent = await send("plain/../p.sh");
    expect(sent.preflightDenial).toBeUndefined();
    expect(sent.text).toContain("echo TOP");
    expect((await send("plain/../gone.sh")).preflightDenial).toContain(
      "does not exist after a second check: C:\\repo\\gone.sh.",
    );
  });

  test("the nearest package.json is searched for above the path as text", async () => {
    const { text } = await evidence(
      enrichPackageScriptEvidence,
      "cd link && npm run run",
    );
    expect(text).toContain("bash plain/../p.sh");
  });
});
