import { describe, expect, test } from "bun:test";
import { createUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../src/modules/status/services/plugin-message.ts";
import { defined, request } from "./helpers.ts";
import { until } from "./poll-until.ts";
import { setupTuiV2, testRender } from "./tui-loader.ts";
import {
  type Channel,
  event,
  push,
  snapshot,
  update,
} from "./tui-v2-feed-data.ts";
import { subscription } from "./tui-v2-feed-rpc.ts";

const { createMemo, createSignal, untrack }: typeof import("solid-js") =
  await import("solid-js");
const { brakeQuestionReason }: typeof import("../src/ui/brake-question.tsx") =
  await import("../src/ui/brake-question.tsx");
const {
  openRequests,
  promptedRequests,
}: typeof import("../src/ui/open-requests.ts") = await import(
  "../src/ui/open-requests.ts"
);

type OpenRequest = import("../src/ui/open-requests.ts").OpenPermission;
type OrdinaryLineRule = import("../src/ui/open-requests.ts").OrdinaryLineRule;
type Requests = Record<string, OpenRequest[]>;

const REASON = "Emergency brake: the command carries a key.";
const own = (message = REASON, id = "per_brake"): OpenRequest => ({
  id,
  sessionID: "root",
  metadata: { required: true, brakeQuestion: "question-id" },
  message,
});
const plain: OpenRequest = {
  id: "per_plain",
  sessionID: "root",
  metadata: { command: "printf harmless" },
  message: "A plain request",
};
const ordinary = (id: string): OpenRequest => {
  const reason = `Reason ${id}.`;
  const message = `Guard ${id}.`;
  return {
    id,
    sessionID: "root",
    metadata: { command: `printf ${id}` },
    message: joinPluginMessage(reason, message),
  };
};
const manualStatus = (
  id: string,
  reason: string,
  pluginMessage: string,
): ReturnType<typeof createUiStatus> =>
  createUiStatus(request({ id, sessionID: "root" }), "manual", {
    model: "fixture/reviewer",
    variant: "medium",
    timeoutMs: 10_000,
    reason,
    pluginMessage,
  });

/** The host's rule for its prompt: the shown request stays while it is open. */
function hostPrompt(
  shown: OpenRequest | undefined,
  open: readonly OpenRequest[],
  auto: boolean,
): OpenRequest | undefined {
  const prompted = auto
    ? open.filter((request) => request.metadata?.required === true)
    : open;
  return prompted.find((request) => request.id === shown?.id) ?? prompted[0];
}

describe("which request the host's prompt may show", () => {
  test("lists a session's requests first, then those of its descendants", () => {
    const list = (id: string): OpenRequest[] | undefined =>
      ({ root: [plain], child: [own()] })[id];
    const family = ["child", "root", "quiet"];
    expect(openRequests("root", undefined, family, list)).toEqual([
      plain,
      own(),
    ]);
    expect(openRequests("child", "root", family, list)).toEqual([own()]);
  });

  test("keeps the shown request while it is open, else takes the first", () => {
    const question = own();
    const other = own("Another", "per_other");
    expect(promptedRequests([], [question, plain])).toEqual([question]);
    expect(promptedRequests([question], [plain, question])).toEqual([question]);
    expect(promptedRequests([other], [question, plain])).toEqual([question]);
    expect(promptedRequests([question], [])).toEqual([]);
  });

  test("a plain request leaves two candidates, one per permission mode", () => {
    const question = own();
    const both = [plain, question];
    expect(promptedRequests([], [plain, question])).toEqual(both);
    expect(promptedRequests([plain], [question, plain])).toEqual(both);
    expect(promptedRequests(both, [question])).toEqual([question]);
  });

  test("gives a reason only when every candidate has the same one", () => {
    expect(brakeQuestionReason([])).toBeUndefined();
    expect(brakeQuestionReason([own()])).toBe(REASON);
    expect(brakeQuestionReason([own(), plain])).toBeUndefined();
    expect(brakeQuestionReason([own(), own("Another")])).toBeUndefined();
    expect(brakeQuestionReason([own(), own(REASON, "per_2")])).toBe(REASON);
  });

  test("needs required metadata, the brake marker and a non-empty reason", () => {
    const { message: _, ...withoutMessage } = own();
    for (const request of [
      { ...own(), metadata: { required: true } },
      { ...own(), metadata: { required: false, brakeQuestion: "q" } },
      own(""),
      withoutMessage,
    ])
      expect(brakeQuestionReason([request])).toBeUndefined();
  });

  test("never gives the reason of a request the host does not show", () => {
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const statuses: ReturnType<typeof createUiStatus>[] = [];
    const requestFor = (id: string): OpenRequest => {
      const pick = random(3);
      if (pick === 0) return own(id, id);
      if (pick === 1) return { ...plain, id };
      statuses.push(manualStatus(id, `Reason ${id}.`, `Guard ${id}.`));
      return ordinary(id);
    };
    const autoKeepRequired = (sessions: OpenRequest[][]): void => {
      for (const list of sessions)
        list.splice(
          0,
          list.length,
          ...list.filter((item) => item.metadata?.required === true),
        );
    };
    const keptLine = (
      shown: OpenRequest | undefined,
      open: readonly OpenRequest[],
    ): boolean =>
      shown !== undefined &&
      shown.message?.includes("Message from another plugin:") === true &&
      open[0]?.id !== shown.id;
    const change = (
      sessions: OpenRequest[][],
      id: string,
      auto: boolean,
    ): void => {
      const list = defined(sessions[random(3)]);
      if (random(5) < 2) list.splice(random(list.length), 1);
      else list.push(requestFor(id));
      if (auto) autoKeepRequired(sessions);
    };
    let kept = 0;
    /** One session view under random changes; returns how often it had a reason. */
    const view = (run: number, rule: OrdinaryLineRule): number => {
      const sessions: OpenRequest[][] = [[], [], []];
      let reasons = 0;
      let auto = run % 2 === 0;
      let shown: OpenRequest | undefined;
      let candidates: readonly OpenRequest[] = [];
      for (let step = 0; step < 25; step++) {
        change(sessions, `per_${run}_${step}`, auto);
        const open = sessions.flat();
        shown = hostPrompt(shown, open, auto);
        candidates = promptedRequests(candidates, open);
        expect([undefined, ...candidates]).toContain(shown);
        const reason = brakeQuestionReason(candidates, statuses, open, rule);
        if (reason !== undefined) {
          expect(reason).toBe(defined(shown?.message));
          reasons++;
          kept += Number(keptLine(shown, open));
        }
        // The user can change the mode while a prompt is on the screen.
        if (shown === undefined || random(4) > 0) continue;
        auto = !auto;
        shown = hostPrompt(shown, open, auto);
      }
      return reasons;
    };
    const runs = Array.from({ length: 400 }, (_, run) =>
      view(run, run % 2 === 0 ? "first-open" : "prompted"),
    );
    expect(runs.reduce((sum, reasons) => sum + reasons, 0)).toBeGreaterThan(
      100,
    );
    expect(kept).toBeGreaterThan(0);
  });
});

interface QuestionHostOptions {
  family?: string[];
  parentID?: string;
  requests?: Requests;
  omitPermission?: boolean;
  slotThrows?: boolean;
  /** The route at the start is home instead of the session `root`. */
  home?: boolean;
  /** The host has not loaded any session yet. */
  unloaded?: boolean;
  /** The host's version in `ctx.app`; null for a host without it. */
  version?: string | null;
  /** Collects the channel of each subscription the review feed opens. */
  channels?: Channel[];
  /** The snapshot reviews of the review feed; a pending snapshot when unset. */
  reviews?: unknown[];
}

interface QuestionSession {
  dispose: () => void;
  requests: () => Requests;
  setRequests: (value: Requests) => void;
  setFailing: (value: boolean) => void;
  routed: () => string | undefined;
  /** Opens a session, or home without one. */
  navigate: (sessionID?: string) => void;
  render: (sessionID?: string) => Element;
}

async function questionHost(
  options: QuestionHostOptions = {},
): Promise<QuestionSession> {
  const [requests, setRequests] = createSignal<Requests>(
    options.requests ?? {},
  );
  const [routed, setRouted] = createSignal<string | undefined>(
    options.home ? undefined : "root",
  );
  const [failing, setFailing] = createSignal(false);
  let composer: ((input: { sessionID: string }) => unknown) | undefined;
  const info = {
    location: { directory: "/workspace/fixture" },
    ...(options.parentID === undefined ? {} : { parentID: options.parentID }),
  };
  const permission = {
    list: (id: string): OpenRequest[] => {
      if (failing()) throw new Error("no permission data");
      return requests()[id] ?? [];
    },
    sync: async (): Promise<void> => {},
    invalidate: (): void => {},
  };
  const ctx = {
    location: { directory: "/workspace/fixture" },
    ...(options.version === null
      ? {}
      : { app: { version: options.version ?? "2.7.0" } }),
    data: {
      session: {
        get: () => (options.unloaded ? undefined : info),
        family: (id: string): string[] => options.family ?? [id],
        ...(options.omitPermission ? {} : { permission }),
      },
    },
    keymap: {
      layer: (): void => {},
      mode: { push: (): (() => void) => (): void => {} },
    },
    ui: {
      router: {
        current: (): { type: string; sessionID?: string } => {
          const sessionID = routed();
          return sessionID === undefined
            ? { type: "home" }
            : { type: "session", sessionID };
        },
      },
      toast: { show: (): void => {} },
      slot: (definition: {
        append?: string;
        render: (input: { sessionID: string }) => unknown;
      }): (() => void) => {
        if (definition.append === "session.composer.top") {
          if (options.slotThrows) throw new Error("unknown slot");
          composer = definition.render;
        }
        return (): void => {};
      },
    },
    client: {
      rpc: (): object => ({
        snapshot: (): Promise<unknown> =>
          options.reviews === undefined
            ? new Promise(() => {})
            : Promise.resolve(snapshot(options.reviews)),
        status: async (): Promise<object> => ({}),
        events: {
          subscribe: (
            _name: string,
            { signal }: { signal: AbortSignal },
          ): AsyncGenerator<unknown, void, unknown> =>
            subscription(options.channels ?? [], signal),
        },
      }),
    },
  } as unknown as Parameters<typeof setupTuiV2>[0];
  const dispose = await setupTuiV2(ctx);
  return {
    dispose,
    requests,
    setRequests,
    setFailing,
    routed,
    navigate: (sessionID?: string): void => {
      setRouted(sessionID);
    },
    render: (sessionID = "root"): Element =>
      defined(composer)({ sessionID }) as Element,
  };
}

interface SessionScreen {
  running: QuestionSession;
  /** Draws the plugin's line anew while the session view stays. */
  redraw: () => void;
  /** The request the host's prompt shows, and whether our reason is there. */
  screen: () => Promise<{ prompt: string | undefined; reason: boolean }>;
  close: () => void;
}

/** The host's session view, as far as it decides which request it shows. It
 *  opens with the session route and is made again for another session. */
async function sessionScreen(
  options: QuestionHostOptions & {
    auto?: boolean;
    /** What the host showed before the plugin's line was there. */
    shownBefore?: OpenRequest;
  } = {},
): Promise<SessionScreen> {
  const family = ["root", "child", "other"];
  const running = await questionHost({ family, home: true, ...options });
  const [draws, setDraws] = createSignal(0);
  let prompt: (() => OpenRequest | undefined) | undefined;
  const sessionView = (sessionID: string): Element => {
    prompt = createMemo<OpenRequest | undefined>((shown) => {
      const open = family.flatMap((id) => running.requests()[id] ?? []);
      return hostPrompt(shown, open, options.auto === true);
    }, options.shownBefore);
    return createMemo(() => {
      draws();
      return untrack(() => running.render(sessionID));
    }) as unknown as Element;
  };
  const view = await testRender(
    () =>
      createMemo(() => {
        const sessionID = running.routed();
        return sessionID && untrack(() => sessionView(sessionID));
      }) as unknown as Element,
    { width: 100, height: 10 },
  );
  return {
    running,
    redraw: (): void => {
      setDraws((count) => count + 1);
    },
    async screen(): ReturnType<SessionScreen["screen"]> {
      await view.flush();
      await Bun.sleep(20);
      await view.flush();
      return {
        prompt: prompt?.()?.id,
        reason: view.captureCharFrame().includes(REASON),
      };
    },
    close(): void {
      running.dispose();
      view.renderer.destroy();
    },
  };
}

describe("the brake question's reason next to the host's prompt", () => {
  test("a new question waits behind the plain prompt on the screen", async () => {
    const { running, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ child: [plain] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      running.setRequests({ root: [own()], child: [plain] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      running.setRequests({ root: [own()], child: [] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
    } finally {
      close();
    }
  });

  test("the reason stays with its question when a plain request comes first in the list", async () => {
    const { running, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ child: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      running.setRequests({ root: [plain], child: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      running.setRequests({ root: [plain], child: [] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
    } finally {
      close();
    }
  });

  test("follows the host to the next request when the shown one is answered", async () => {
    const third = { ...plain, id: "per_third" };
    const { running, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ child: [plain] });
      running.setRequests({ child: [plain], other: [third] });
      running.setRequests({ root: [own()], child: [plain], other: [third] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      running.setRequests({ root: [own()], other: [third] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      running.setRequests({ root: [], other: [third] });
      expect(await screen()).toEqual({ prompt: "per_third", reason: false });
    } finally {
      close();
    }
  });

  test("forgets the shown request when the user leaves the session", async () => {
    const { running, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ child: [plain] });
      running.setRequests({ root: [own()], child: [plain] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      running.navigate();
      running.navigate("root");
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
    } finally {
      close();
    }
  });

  test("a line drawn twice for one opened session does not start over", async () => {
    const { running, redraw, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ child: [plain] });
      running.setRequests({ root: [own()], child: [plain] });
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      redraw();
      expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
      running.setRequests({ root: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
    } finally {
      close();
    }
  });

  test("waits for the plain request to go in auto-accept mode", async () => {
    const { running, screen, close } = await sessionScreen({ auto: true });
    try {
      running.navigate("root");
      running.setRequests({ root: [plain] });
      running.setRequests({ root: [plain], child: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: false });
      running.setRequests({ root: [], child: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      running.setRequests({ root: [plain], child: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
    } finally {
      close();
    }
  });

  for (const [when, options] of [
    ["before the plugin started", { home: false }],
    ["while the session was loading", { unloaded: true }],
  ] as const)
    test(`shows no reason while the host may keep a request it chose ${when}`, async () => {
      const { running, screen, close } = await sessionScreen({
        ...options,
        requests: { root: [own()], child: [plain] },
        shownBefore: plain,
      });
      try {
        running.navigate("root");
        expect(await screen()).toEqual({ prompt: "per_plain", reason: false });
        running.setRequests({ root: [own()] });
        expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      } finally {
        close();
      }
    });

  test("shows no reason while the permission data cannot be read", async () => {
    const { running, screen, close } = await sessionScreen();
    try {
      running.navigate("root");
      running.setRequests({ root: [own()] });
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
      running.setFailing(true);
      expect((await screen()).reason).toBe(false);
      running.setFailing(false);
      expect(await screen()).toEqual({ prompt: "per_brake", reason: true });
    } finally {
      close();
    }
  });
});

describe("the brake question reason above the prompt", () => {
  interface Mounted {
    running: QuestionSession;
    view: Awaited<ReturnType<typeof testRender>>;
    waitFor: (text: string, present: boolean) => Promise<string>;
  }

  async function mount(options: QuestionHostOptions): Promise<Mounted> {
    const running = await questionHost(options);
    const view = await testRender(() => running.render(), {
      width: 100,
      height: 10,
    });
    const waitFor = async (text: string, present: boolean): Promise<string> => {
      const deadline = Date.now() + 3000;
      do {
        await view.flush();
        if (view.captureCharFrame().includes(text) === present)
          return view.captureCharFrame();
        await Bun.sleep(10);
      } while (Date.now() < deadline);
      const frame = view.captureCharFrame();
      expect(frame.includes(text), frame).toBe(present);
      return frame;
    };
    return { running, view, waitFor };
  }

  test("shows the reason for the plugin's own question", async () => {
    const { running, view, waitFor } = await mount({
      requests: { root: [own()] },
    });
    try {
      expect(await waitFor(REASON, true)).toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("shows a subagent's reason while the parent session is open", async () => {
    const { running, view, waitFor } = await mount({
      family: ["root", "child"],
      requests: { child: [own()] },
    });
    try {
      expect(await waitFor(REASON, true)).toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("shows nothing for a plain request", async () => {
    const { running, view } = await mount({ requests: { root: [plain] } });
    try {
      await view.flush();
      await Bun.sleep(50);
      await view.flush();
      expect(view.captureCharFrame()).not.toContain("A plain request");
      expect(view.captureCharFrame()).not.toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("shows nothing when another request comes first", async () => {
    const { running, view } = await mount({
      family: ["root", "child"],
      requests: { root: [plain], child: [own()] },
    });
    try {
      await view.flush();
      await Bun.sleep(50);
      await view.flush();
      expect(view.captureCharFrame()).not.toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("the reason is gone after the question is answered", async () => {
    const { running, view, waitFor } = await mount({
      requests: { root: [own()] },
    });
    try {
      await waitFor(REASON, true);
      running.setRequests({ root: [] });
      expect(await waitFor(REASON, false)).not.toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("shows the line for an ordinary question when its status arrives later", async () => {
    const channels: Channel[] = [];
    const ourReason = "Our reason.";
    const message = "Local guard: confirm.";
    const line = joinPluginMessage(ourReason, message);
    const ordinary: OpenRequest = {
      id: "per_ordinary",
      sessionID: "root",
      metadata: { command: "printf safe" },
      message: line,
    };
    const { running, view, waitFor } = await mount({
      requests: { root: [ordinary] },
      channels,
      reviews: [],
    });
    try {
      await view.flush();
      await Bun.sleep(50);
      await view.flush();
      expect(view.captureCharFrame()).not.toContain(ourReason);
      await until(() => channels.length > 0, "the feed subscription");
      const status = createUiStatus(request({ sessionID: "root" }), "manual", {
        model: "fixture/reviewer",
        variant: "medium",
        timeoutMs: 10_000,
        reason: ourReason,
        pluginMessage: message,
      });
      push(defined(channels[0]), event(update(2, status)));
      expect(await waitFor(line, true)).toContain(line);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  for (const [name, version, shown] of [
    ["2.4.2", "2.4.2", false],
    ["without a version", null, false],
    ["2.4.3", "2.4.3", true],
  ] as const)
    test(`the line of an ordinary question on ${name} ${shown ? "stays with the shown request" : "needs the first open request"}`, async () => {
      const a = ordinary("a");
      const b = ordinary("b");
      const lineA = defined(a.message);
      const lineB = defined(b.message);
      const { running, view, waitFor } = await mount({
        requests: { root: [a] },
        reviews: [
          manualStatus("a", "Reason a.", "Guard a."),
          manualStatus("b", "Reason b.", "Guard b."),
        ],
        version,
      });
      try {
        expect(await waitFor(lineA, true)).toContain(lineA);
        running.setRequests({ root: [a, b] });
        await view.flush();
        await Bun.sleep(20);
        expect(view.captureCharFrame()).toContain(lineA);
        running.setRequests({ root: [b, a] });
        await view.flush();
        await Bun.sleep(20);
        await view.flush();
        const frame = view.captureCharFrame();
        expect(frame.includes(lineA)).toBe(shown);
        expect(frame).not.toContain(lineB);
      } finally {
        running.dispose();
        view.renderer.destroy();
      }
    });

  for (const [name, version, shown] of [
    ["2.3.0", "2.3.0", false],
    ["without a version", null, false],
    ["2.3.1", "2.3.1", true],
  ] as const)
    test(`a subagent's ordinary question on ${name} ${shown ? "shows a line" : "has no line"}`, async () => {
      const ourReason = "Our reason.";
      const message = "Local guard: confirm.";
      const line = joinPluginMessage(ourReason, message);
      const ordinary: OpenRequest = {
        id: "per_ordinary",
        sessionID: "root",
        metadata: { command: "printf safe" },
        message: line,
      };
      const { running, view, waitFor } = await mount({
        requests: { root: [ordinary] },
        reviews: [manualStatus("per_ordinary", ourReason, message)],
        parentID: "parent",
        version,
      });
      try {
        if (shown) expect(await waitFor(line, true)).toContain(line);
        else {
          await view.flush();
          await Bun.sleep(50);
          await view.flush();
          expect(view.captureCharFrame()).not.toContain(ourReason);
        }
      } finally {
        running.dispose();
        view.renderer.destroy();
      }
    });

  test("a main session's ordinary question shows a line on 2.3.0", async () => {
    const ourReason = "Our reason.";
    const message = "Local guard: confirm.";
    const line = joinPluginMessage(ourReason, message);
    const ordinary: OpenRequest = {
      id: "per_ordinary",
      sessionID: "root",
      metadata: { command: "printf safe" },
      message: line,
    };
    const { running, view, waitFor } = await mount({
      requests: { root: [ordinary] },
      reviews: [manualStatus("per_ordinary", ourReason, message)],
      version: "2.3.0",
    });
    try {
      expect(await waitFor(line, true)).toContain(line);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("a subagent's own question shows a line on 2.3.0", async () => {
    const { running, view, waitFor } = await mount({
      requests: { root: [own()] },
      parentID: "parent",
      version: "2.3.0",
    });
    try {
      expect(await waitFor(REASON, true)).toContain(REASON);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("wraps a long reason on a narrow terminal", async () => {
    const reason = "one two three four five six seven eight nine ten";
    const running = await questionHost({ requests: { root: [own(reason)] } });
    const view = await testRender(() => running.render(), {
      width: 24,
      height: 12,
    });
    try {
      await view.flush();
      const frame = view.captureCharFrame();
      expect(frame).toContain("one");
      expect(frame).toContain("ten");
      const lines = frame.split("\n").filter((line) => line.trim() !== "");
      expect(lines.length).toBeGreaterThan(1);
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });

  test("an older host without the slot or permission list still starts", async () => {
    const rejected = await questionHost({ slotThrows: true });
    rejected.dispose();
    const running = await questionHost({ omitPermission: true });
    const view = await testRender(() => running.render(), {
      width: 60,
      height: 5,
    });
    try {
      await view.flush();
      expect(view.captureCharFrame()).not.toContain("Emergency brake");
    } finally {
      running.dispose();
      view.renderer.destroy();
    }
  });
});
