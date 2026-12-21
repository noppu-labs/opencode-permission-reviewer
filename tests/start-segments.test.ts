import { describe, expect, test } from "bun:test";
import { shellCommandSegmentsWithDirectory } from "../src/modules/analysis/walk/working-directory-segments.ts";
import { startSegments } from "../src/modules/evidence/files/start-segments.ts";

const START = "/work/start";

describe("startSegments", () => {
  test("with a defined start it equals shellCommandSegmentsWithDirectory", () => {
    for (const command of [
      "bash z.sh",
      "cd sub && bash z.sh | ssh host python3",
      "(cd a && git status); git log",
    ])
      expect(startSegments(command, { directory: START })).toEqual(
        shellCommandSegmentsWithDirectory(command, START),
      );
  });

  test("with an undefined start every segment has the reason and no directory", () => {
    const segments = startSegments("cd sub && bash z.sh", {
      directory: undefined,
      reason: "the shell workdir is not an existing directory",
    });
    expect(segments).toHaveLength(2);
    for (const segment of segments) {
      expect(segment.directory).toBeUndefined();
      expect(segment.directoryReason).toBe(
        "the shell workdir is not an existing directory",
      );
    }
  });

  test("an undefined start without a reason gets a default one", () => {
    const [segment] = startSegments("bash z.sh", { directory: undefined });
    expect(segment?.directoryReason).toBe("working directory is unresolved");
  });

  test("both branches give the same keys, in the same order", () => {
    const command = "true && bash z.sh | ssh host";
    const located = startSegments(command, { directory: START });
    const unlocated = startSegments(command, { directory: undefined });
    expect(unlocated.map((segment) => Object.keys(segment))).toEqual(
      located.map((segment) =>
        Object.keys(segment).map((key) =>
          key === "directory" ? "directoryReason" : key,
        ),
      ),
    );
  });

  test('a quoted tilde names a directory called "~", not $HOME', () => {
    const segments = startSegments('cd "~" && bash z.sh', { directory: START });
    expect(segments.at(-1)?.directory).toBe(`${START}/~`);
  });

  test("a split expansion makes the later segments unknown", () => {
    const segments = startSegments("echo ${x; cd sub && bash z.sh", {
      directory: START,
    });
    const last = segments.at(-1);
    expect(last?.directory).toBeUndefined();
    expect(last?.directoryReason).toBeString();
  });
});
