import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emergencyBrakeReason } from "../src/modules/analysis/brake/emergency-brake.ts";
import { analyzeCapability } from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { extractHeredocs } from "../src/modules/analysis/capability/heredoc/heredoc-extractor.ts";
import { separatePlaceholders } from "../src/modules/analysis/capability/heredoc/heredoc-scripts.ts";
import { analyzeSegmentRedirections } from "../src/modules/analysis/shell/shell-effective-commands.ts";
import {
  lexSegmentsBounded,
  newAnalysisBudget,
} from "../src/modules/analysis/shell/shell-lexer.ts";
import { heredocPlaceholders } from "../src/modules/analysis/shell/shell-redirections.ts";
import {
  buildFeedInput,
  pipedFromSegments,
  type SegmentFeedParts,
  scriptFeedsOfSegments,
} from "../src/modules/analysis/shell/shell-script-feed-input.ts";
import {
  type ScriptFeed,
  scriptFeeds,
  stdinScripts,
} from "../src/modules/analysis/shell/shell-script-feeds.ts";
import {
  keepsInheritedStdin,
  type ScriptRedirection,
  type SeenRedirections,
  type StdinSource,
  stdinSources,
} from "../src/modules/analysis/shell/shell-stdin-source.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../src/modules/analysis/shell/shell-token.ts";
import { request } from "./helpers.ts";

interface FeedRow {
  id: string;
  command: string;
  feeds: string[];
  remote: string[];
  unresolved?: boolean;
  dropScripts?: boolean;
  stdin?: string[];
  stdinUnresolved?: boolean;
  unspaced?: boolean;
}

const rows = JSON.parse(
  readFileSync(
    join(import.meta.dir, "fixtures/shell-script-feed-rows.json"),
    "utf8",
  ),
) as FeedRow[];

/** The parts of `command` the way the walks produce them, and the scripts
 *  its heredocs recorded. */
function partsOf(
  command: string,
  separated = true,
): {
  parts: SegmentFeedParts[];
  scripts: ReadonlyMap<string, readonly string[]>;
} {
  const extraction = extractHeredocs(command);
  const text = separated
    ? separatePlaceholders(extraction.sanitizedCommand)
    : extraction.sanitizedCommand;
  const lex = lexSegmentsBounded(text);
  const budget = newAnalysisBudget("default", "bash", {
    commands: [],
    unresolved: false,
  });
  const parts = lex.segments.map((segment) => {
    const analysis = analyzeSegmentRedirections(segment, budget);
    return {
      segment,
      effective: analysis.commands,
      redirections: analysis.redirections,
      segmentRedirections: analysis.segmentRedirections,
      bareSsh: analysis.bareSsh,
      stdinShells: analysis.stdinShells,
    };
  });
  return { parts, scripts: extraction.scripts };
}

describe("script feeds per effective command", () => {
  test("the rows are unique", () => {
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  for (const row of rows) {
    test(`${row.id}: ${JSON.stringify(row.command)}`, () => {
      const { parts, scripts } = partsOf(row.command, row.unspaced !== true);
      const used = row.dropScripts === true ? new Map() : scripts;
      const result = scriptFeedsOfSegments(parts, used);
      const feeds: ScriptFeed[] = result.feeds;
      const local = feeds.filter((f) => !f.remote).map((f) => f.script);
      const remote = feeds.filter((f) => f.remote).map((f) => f.script);
      expect(local).toEqual(row.feeds);
      expect(remote).toEqual(row.remote);
      expect(result.unresolved).toBe(row.unresolved === true);
      if (row.stdin === undefined) return;
      const input = buildFeedInput(parts, used);
      const stdin = stdinScripts(input, input.effective.length - 1);
      expect(stdin.scripts).toEqual(row.stdin);
      expect(stdin.unresolved).toBe(row.stdinUnresolved === true);
    });
  }
});

describe("placeholders of a segment's heredoc redirections", () => {
  function placeholdersOf(command: string): (string | undefined)[] {
    const { parts } = partsOf(command);
    return parts.flatMap(({ segment }) => heredocPlaceholders(segment.tokens));
  }

  test("none when the segment holds no placeholder", () => {
    expect(placeholdersOf("sh <<<x < f")).toEqual([]);
  });

  test("one per heredoc, aligned with the redirection list", () => {
    const { parts } = partsOf("cat >o <<A <<-B <f <<<s\na\nA\n\tb\nB\n");
    const [part] = parts;
    const placeholders = heredocPlaceholders(part?.segment.tokens ?? []);
    expect(part?.redirections[0]?.map((r) => r.operator)).toEqual([
      ">",
      "<<",
      "<<-",
      "<",
      "<<<",
    ]);
    expect(placeholders.map((p) => p?.startsWith("<HEREDOC:"))).toEqual([
      undefined,
      true,
      true,
    ]);
  });

  test("a marker after a redirection that is not a heredoc is left out", () => {
    const word = (value: string): ShellToken => ({ raw: value, value });
    const tokens = [
      word("cat"),
      word(">out"),
      word("<HEREDOC:sha256:abc123>"),
      word("<<A"),
      word("<HEREDOC:sha256:def456>"),
      word("<HEREDOC:sha256:012345>"),
    ];
    expect(heredocPlaceholders(tokens)).toEqual([
      undefined,
      "<HEREDOC:sha256:def456>",
    ]);
  });

  test("the same body keeps the same placeholder", () => {
    const [first, second] = placeholdersOf("sh <<A; sh <<A\nx\nA\nx\nA\n");
    expect(first).toBeDefined();
    expect(first).toBe(second);
  });

  test("an unterminated heredoc still has its placeholder", () => {
    expect(placeholdersOf("sh <<A\nx\n")).toHaveLength(1);
  });

  test("a placeholder applies to the heredoc redirection at its index", () => {
    const redirections = [
      { operator: "<<", target: "A", quoted: false },
      { operator: "<", target: "f", quoted: false },
    ];
    const placeholders = ["<HEREDOC:sha256:abc>", undefined];
    expect(stdinSources(redirections, placeholders)).toEqual([
      { kind: "script", placeholder: "<HEREDOC:sha256:abc>" },
      { kind: "pipe" },
    ]);
    expect(stdinSources(redirections)).toEqual([
      { kind: "unrecorded" },
      { kind: "pipe" },
    ]);
  });
});

describe("the pipe producer of each effective command", () => {
  const link = (precededBy?: string, endedBy?: string): ShellSegment => ({
    tokens: [],
    ...(precededBy === undefined ? {} : { precededBy }),
    ...(endedBy === undefined ? {} : { endedBy }),
  });

  test("a segment after `|` takes the single command before it", () => {
    expect(
      pipedFromSegments([link(undefined, "|"), link("|", ";")], [1, 1]),
    ).toEqual([undefined, 0]);
  });

  test("a pipe that ends a line links the segment after the newline", () => {
    expect(
      pipedFromSegments([link(undefined, "|"), link(";", ";")], [1, 1]),
    ).toEqual([undefined, 0]);
  });

  test("`|&` links too", () => {
    expect(
      pipedFromSegments([link(undefined, "|&"), link("|&", ";")], [1, 1]),
    ).toEqual([undefined, 0]);
  });

  test("every command of the consumer's segment takes the same producer", () => {
    expect(
      pipedFromSegments([link(undefined, "|"), link("|", ";")], [1, 2]),
    ).toEqual([undefined, 0, 0]);
  });

  test("a producer with several commands, or none, links nothing", () => {
    expect(
      pipedFromSegments([link(undefined, "|"), link("|", ";")], [2, 1]),
    ).toEqual([undefined, undefined, undefined]);
    expect(
      pipedFromSegments([link(undefined, "|"), link("|", ";")], [0, 1]),
    ).toEqual([undefined]);
  });

  test("a producer that a `)` or `;` ended links nothing", () => {
    expect(
      pipedFromSegments([link(undefined, ")"), link("|", ";")], [1, 1]),
    ).toEqual([undefined, undefined]);
    expect(
      pipedFromSegments([link(undefined, ";"), link(";", ";")], [1, 1]),
    ).toEqual([undefined, undefined]);
  });
});

describe("the stdin sources of a redirection list", () => {
  const re = (
    operator: string,
    target: string,
    placeholder?: string,
  ): ScriptRedirection => ({
    operator,
    target,
    quoted: false,
    ...(placeholder === undefined ? {} : { placeholder }),
  });

  const PIPE: StdinSource = { kind: "pipe" };
  const script = (placeholder: string): StdinSource => ({
    kind: "script",
    placeholder,
  });
  const text = (word: string): StdinSource => ({ kind: "text", text: word });

  test("no redirection leaves the inherited stdin", () => {
    expect(stdinSources([])).toEqual([PIPE]);
    expect(stdinSources([re(">", "o")])).toEqual([PIPE]);
  });

  test("a heredoc without a placeholder is not a script", () => {
    expect(stdinSources([re("<<", "A")])).toEqual([
      { kind: "unrecorded" },
      PIPE,
    ]);
  });

  test("a heredoc carries its placeholder and a here-string its word", () => {
    for (const operator of ["<<", "0<<-"])
      expect(stdinSources([re(operator, "A", "<P>")])).toEqual([
        script("<P>"),
        PIPE,
      ]);
    expect(stdinSources([re("<<<", "hi")])).toEqual([text("hi"), PIPE]);
  });

  test("every input counts, the last one first", () => {
    expect(
      stdinSources([
        re("<<<", "a"),
        re("<", "f"),
        re("<<", "A", "<P>"),
        re("<>", "g"),
      ]),
    ).toEqual([script("<P>"), text("a"), PIPE]);
  });

  test("a closed stdin loses what came before", () => {
    expect(stdinSources([re("<<<", "a"), re("<&", "-")])).toEqual([]);
    expect(
      stdinSources([re("<<<", "a"), re("0>&", "-"), re("<<<", "b")]),
    ).toEqual([text("b")]);
  });

  test("a descriptor other than 0 is not stdin", () => {
    expect(stdinSources([re("3<<<", "hi")])).toEqual([PIPE]);
  });

  test("a duplicate adds what the descriptor holds at that point", () => {
    expect(stdinSources([re("3<<", "A", "<P>"), re("<&", "3")])).toEqual([
      script("<P>"),
      PIPE,
    ]);
    expect(stdinSources([re("<&", "3"), re("3<<", "A", "<P>")])).toEqual([
      PIPE,
    ]);
    expect(
      stdinSources([re("3<<<", "a"), re("3<&", "-"), re("<&", "3")]),
    ).toEqual([PIPE]);
    expect(
      stdinSources([re("3<", "f"), re("<<", "A", "<P>"), re("<&", "3-")]),
    ).toEqual([script("<P>"), PIPE]);
  });

  test("a huge descriptor number is read as a number", () => {
    expect(stdinSources([re("99999999999999999999<<<", "x")])).toEqual([PIPE]);
  });

  test("the last redirection decides whether the inherited stdin is read", () => {
    const [file, close] = [re("<", "f"), re("<&", "-")];
    const [save, restore] = [re("3<&", "0"), re("<&", "3")];
    for (const kept of [
      [],
      [re(">", "o")],
      [re("3<", "f")],
      [re("0<&", "0")],
      [save, file, restore],
      [save, close, re("0<&", "3-")],
    ])
      expect(keepsInheritedStdin(kept)).toBe(true);
    for (const replaced of [
      [file],
      [close],
      [re("<<<", "a")],
      [save, restore, file],
      [file, save, restore],
      [restore],
      [re("<&", "$fd")],
    ])
      expect(keepsInheritedStdin(replaced)).toBe(false);
  });

  test("a redirection given before ends the list", () => {
    const shared = re("<<<", "a");
    const seen: SeenRedirections = new Map();
    expect(stdinSources([shared, re("<", "f")], [], seen)).toEqual([
      text("a"),
      PIPE,
    ]);
    expect(stdinSources([shared, re("<<<", "b")], [], seen)).toEqual([
      text("b"),
    ]);
  });
});

describe("direct input", () => {
  test("a missing placeholder is unresolved and feeds nothing", () => {
    const words = [{ raw: "sh", value: "sh" }];
    const result = scriptFeeds({
      effective: [words],
      redirections: [
        [{ operator: "<<", target: "A", quoted: false, placeholder: "<P>" }],
      ],
      pipedFrom: [undefined],
      scripts: new Map(),
    });
    expect(result).toEqual({ feeds: [], unresolved: true });
  });

  test("each reading is a feed of its own, once", () => {
    const words = [{ raw: "sh", value: "sh" }];
    const result = scriptFeeds({
      effective: [words, words],
      redirections: [
        [{ operator: "<<", target: "A", quoted: false, placeholder: "<P>" }],
        [{ operator: "<<", target: "A", quoted: false, placeholder: "<P>" }],
      ],
      pipedFrom: [undefined, undefined],
      scripts: new Map([["<P>", ["x", "y", "x"]]]),
    });
    expect(result.feeds).toEqual([
      { script: "x", remote: false },
      { script: "y", remote: false },
    ]);
  });

  test("a producer index out of range feeds nothing", () => {
    const words = [{ raw: "sh", value: "sh" }];
    const result = scriptFeeds({
      effective: [words],
      redirections: [[]],
      pipedFrom: [7],
      scripts: new Map(),
    });
    expect(result).toEqual({ feeds: [], unresolved: false });
  });
});

describe("work stays linear", () => {
  const FILLER = "a | ".repeat(30000);

  test("a long pipeline of plain commands", () => {
    const { parts, scripts } = partsOf(`${FILLER}cat`);
    const started = performance.now();
    expect(scriptFeedsOfSegments(parts, scripts).feeds).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("a long redirection list on one shell", () => {
    const command = `sh ${"<f ".repeat(30000)}<<<x`;
    const { parts, scripts } = partsOf(command);
    const started = performance.now();
    const feeds = scriptFeedsOfSegments(parts, scripts).feeds;
    expect(performance.now() - started).toBeLessThan(500);
    expect(feeds.length).toBeLessThanOrEqual(1);
  });

  test("many commands that share many inputs", () => {
    const shells = "sh;".repeat(4000);
    for (const command of [
      `sh -c '${shells}' ${"<<<x ".repeat(12000)}`,
      `cat ${"<<<x ".repeat(12000)} | sh -c '${shells}'`,
    ]) {
      const { parts, scripts } = partsOf(command);
      const started = performance.now();
      const feeds = scriptFeedsOfSegments(parts, scripts).feeds;
      expect(performance.now() - started).toBeLessThan(500);
      expect(feeds).toEqual([{ script: "x", remote: false }]);
    }
  });

  test("many commands that inherit one long redirection list", () => {
    const command = `sh -c '${"sh;".repeat(4000)}' <<A ${"<A ".repeat(15000)}\nA\n`;
    const { parts, scripts } = partsOf(command);
    const started = performance.now();
    const feeds = scriptFeedsOfSegments(parts, scripts).feeds;
    expect(performance.now() - started).toBeLessThan(500);
    expect(feeds).toEqual([{ script: "", remote: false }]);
  });

  test("many commands that copy inherited descriptors", () => {
    const each = (
      inner: (index: number) => string,
      input: string,
      count = 4000,
    ): string =>
      `sh -c '${Array.from({ length: count }, (_, index) => inner(index)).join("")}' ${input.repeat(count)}`;
    for (const command of [
      each(() => "sh <&3;", "3<<<x "),
      each(() => "sh <&0 <&3 <&4;", "3<<<x "),
      // Every command follows a descriptor of its own through the whole list.
      each((index) => `sh <&0 <&${index + 3};`, "<<<x ", 500),
    ]) {
      const { parts, scripts } = partsOf(command);
      const started = performance.now();
      const feeds = scriptFeedsOfSegments(parts, scripts).feeds;
      expect(performance.now() - started).toBeLessThan(700);
      expect(feeds).toEqual([{ script: "x", remote: false }]);
    }
  });
});

describe("a command with several inputs", () => {
  const SCRIPT = "rm -rf /";
  const brake = (command: string): string | undefined =>
    emergencyBrakeReason(request({ metadata: { command } }));
  const codeOf = (command: string): boolean | "unknown" =>
    analyzeCapability(parseCommand(command), "/work", "/work").createsAdHocCode
      .value;

  test.each([
    "bash <<'E' <i",
    "bash <<'E' > o<i",
    "bash <i <<'E'",
    "bash <<'E' <<'F'",
    "bash <<'E' <<<x",
    "bash <<'E' 3<i <&3",
    "bash 3<<'E' <&3 <i",
    "bash <<'E' <\"i\"<&0",
    "ssh h <<'E' <i",
    "cat <<'E' | bash <i",
    "cat <<'E' | bash > o<i",
    "cat <<'E' | zsh <\"i\"<&0",
    "cat <<'E' | bash <<<x",
    "cat <<'E' <i | bash",
    "cat - \"\">log <<'E' | bash",
    "bash -c 'x <&3; sh <&3' 3<<'E'",
    "bash -c 'sh; sh <&3' 3<<'E'",
    "bash -c 'sh <&4; sh <&3' 3<<'E' 4<i",
    "sh -c 'bash <&0' <<'E'",
    "sh -c 'bash <&0 <i' <<'E'",
    "sh -c 'bash <&3 <i' 3<<'E'",
    "sh -c 'bash <i <&3' 3<<'E'",
    "sh -c 'bash 3<&0 <i <&3' <<'E'",
    "sh -c 'bash 3<i' <<'E'",
    "sh -c 'bash <&4' 3<<'E' 4<&3",
    "sh -c 'bash <i; bash' <<'E'",
    "sh -c 'bash; bash <i' <<'E'",
    "sh -c 'sh -c \"bash <&3\" 3<&0' <<'E'",
    "cat <<'E' | sh -c 'bash <&0'",
    "cat <<'E' | sh -c 'bash 3<&0 <i <&3'",
    "cat <<'E' | sh -c 'bash <i; bash'",
    "sh -c cat <<'E' | bash",
    "sh -c 'bash </dev/stdin' <<'E'",
    "sh -c 'bash </dev/fd/0' <<'E'",
    "sh -c 'bash </dev/fd/3' 3<<'E'",
    "cat <<'E' | sh -c 'bash </dev/stdin'",
  ])("%s may run the script", (head) => {
    expect(brake(`${head}\n${SCRIPT}\nE\nx\nF`)).toBeString();
  });

  test("a here-string before another input may run", () => {
    expect(brake(`bash <<<'${SCRIPT}' > a<<<x`)).toBeString();
    expect(brake(`bash <<<'${SCRIPT}' <i`)).toBeString();
  });

  test("the code an interpreter gets this way is seen", () => {
    expect(codeOf("python3 <<'E' <i\nx\nE")).toBe(true);
    expect(codeOf("cat <<'E' | node <i\nx\nE")).toBe(true);
  });

  test("an input after a pipe from another program keeps the action class", () => {
    const classOf = (command: string): string =>
      analyzeCapability(parseCommand(command), "/work", "/work").actionClass
        .value;
    for (const tail of ["bash", "bash <i", "bash -s <i", "bash > o<i"])
      expect(classOf(`printf '%s' x | ${tail}`)).toBe("code-execution");
  });

  test.each([
    "bash <<'E' <&-",
    "cat <<'E' | bash <&-",
    "bash 3<<'E' <i",
    "bash 3<<'E' 3<&- <&3",
    "bash f <<'E' <i",
    "bash -c 'x; sh <i' <<'E'",
    "sh -c 'bash <>i' <<'E'",
    "sh -c 'bash 0>o' <<'E'",
    "sh -c 'bash <i <&0' <<'E'",
    "sh -c 'bash <&3' <<'E' 3<i",
    "sh -c 'bash <&4' 4<&3 3<<'E'",
    "sh -c 'sh -c bash <i' <<'E'",
    "cat <<'E' | sh -c 'bash <i'",
    "sh -c 'cat <i' <<'E' | bash",
    "sh -c 'bash <i </dev/stdin' <<'E'",
    "sh -c 'bash </dev/stdin.txt' <<'E'",
    "sh -c 'bash <<</dev/stdin' <<'E'",
    "sh -c 'bash </dev/fd/3' 3<i <<'E'",
  ])("%s does not run it", (head) => {
    expect(brake(`${head}\n${SCRIPT}\nE`)).toBeUndefined();
  });
});
