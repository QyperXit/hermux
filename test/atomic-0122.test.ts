import { afterAll, describe, expect, test } from "bun:test";
import type { LiveEvent } from "../server/events";
import { createHerdr, type Agent, type Herdr } from "../server/herdr";
import { createHistory, openSessionStore } from "../server/history";
import { latestLine, readLook } from "../server/latest-line";
import { createNeedsYou } from "../server/needs-you";
import { createNotifier } from "../server/notifier";
import type { Payload } from "../server/push";
import { createRoster } from "../server/roster";
import { readerParts } from "../web/reader.js";
import { plainText, readScreen } from "../web/screen.js";
import { mayHidePaused, pausedHelpers, showHelpersStep, stepToTask, taskRows } from "../web/subagents.js";
import { makeFakeHerdr, type FakeAgent } from "./fake-herdr";
import * as A from "./support/atomic-0122";
import * as A10 from "./support/atomic-01010";
import { until } from "./support/fake-events";
import { makeStore, type Entry, type Session } from "./support/session-store";

const stops: (() => void)[] = [];
afterAll(() => {
  stops.splice(0).forEach((stop) => stop());
});

const DOCK = "~/projects/dock";
const PANE = "w8:p1";
const atomic = (agent_status: string): FakeAgent => ({ pane_id: PANE, workspace_id: "w8", tab_id: "w8:t1", agent: "atomic", agent_status, state_change_seq: 5, cwd: DOCK, terminal_title_stripped: "atomic - dock" });
const herdrShowing = (agent_status: string, screen: string) => createHerdr(makeFakeHerdr({ agents: [atomic(agent_status)], outputs: { [PANE]: screen }, tabs: [{ tab_id: "w8:t1", workspace_id: "w8", label: "dock", number: 1 }] }).bin);

describe("Atomic 0.12.2: main's own question while a helper still runs (herdr says working)", () => {
  test("the question on screen makes the agent need you, its question the Latest line", () => {
    expect(readLook(A.MAIN_QUESTION_HELPER_RUNNING_SCREEN)).toEqual({ line: "Latch: Which latch should the gate get?", waiting: true, paused: null, unlisted: false });
  });

  test("the trust prompt too", () => {
    expect(readLook(A10.TRUST_SCREEN)).toMatchObject({ waiting: true, paused: null, unlisted: false });
  });

  test("the agent list, terminals and the look say blocked (Inbox, lamp); herdr's own status is kept for done or idle", async () => {
    const roster = createRoster(herdrShowing("working", A.MAIN_QUESTION_HELPER_RUNNING_SCREEN), () => 1_000);
    expect((await roster.agents([])).map((row) => [row.agent_status, row.latest_line])).toEqual([["blocked", "Latch: Which latch should the gate get?"]]);
    expect((await roster.terminal(PANE))?.status).toBe("blocked");
    expect(await roster.lookForWaiting()).toEqual([{ pane_id: PANE, agent_status: "working", waiting: true, paused: false }]);
    for (const status of ["done", "idle"]) expect((await createRoster(herdrShowing(status, A.MAIN_QUESTION_HELPER_RUNNING_SCREEN), () => 1_000).agents([]))[0].agent_status).toBe(status);
  });

  test("a notification says the agent needs you, with its question", async () => {
    const config = { agents: [atomic("working")], outputs: { [PANE]: A.FOLDED_DURING_TOOL_SCREEN }, tabs: [{ tab_id: "w8:t1", workspace_id: "w8", label: "dock", number: 1 }] };
    const fake = makeFakeHerdr(config);
    const herdr = createHerdr(fake.bin);
    let clock = 1_000;
    const roster = createRoster(herdr, () => clock);
    const events = { subscribe: (listener: (event: LiveEvent) => void) => (listener({ type: "live", live: true }), () => {}), isLive: () => true };
    const needsYou = createNeedsYou({ events, roster, lookMs: 60_000 });
    needsYou.start();
    const sent: Payload[] = [];
    const notifier = createNotifier({ events: needsYou, herdr, roster, push: { broadcast: async (payload) => void sent.push(payload), hasSubscribers: () => true }, watcher: { viewed: () => false }, debounceMs: 20 });
    notifier.start();
    stops.push(needsYou.stop, notifier.stop);
    await needsYou.look();
    fake.setConfig({ ...config, outputs: { [PANE]: A.MAIN_QUESTION_HELPER_RUNNING_SCREEN } });
    clock += 5_000;
    await needsYou.look();
    await until(() => sent.length > 0, 3_000, "the notification");
    expect(sent).toEqual([{ title: "dock · dock needs you", body: "Latch: Which latch should the gate get?", pane_id: PANE, tag: `pane-${PANE}` }]);
  });

  test("a working agent with no question and no waiting helper stays working", () => {
    expect(readLook(A.FOLDED_DURING_TOOL_SCREEN).waiting).toBe(false);
  });
});

describe("Atomic 0.12.2: Atomic's own rows are never the Latest line", () => {
  test("the folded run of background notices, after main's words or its running tool", () => {
    expect(latestLine(A.FOLDED_NOTICES_SCREEN)).toBe("Seven pips are away and I will not wait for them.");
    expect(latestLine(A.FOLDED_DURING_TOOL_SCREEN)).toBe("∀ Bash(sleep 20; echo rested)");
  });

  test("its other counts, as Atomic's source draws them (not seen live)", () => {
    for (const counts of ["9 agent updates · 7 finished · 2 resumed", "3 agent updates", "2 resumed", "1 message", "4 messages", "1 heartbeat", "2 heartbeats"]) {
      expect(latestLine(A.FOLDED_NOTICES_SCREEN.replace("7\u001b[0m \u001b[0m\u001b[38;5;242mfinished", counts))).toBe("Seven pips are away and I will not wait for them.");
    }
  });

  test("a bare expand hint under a finished background command: the command's row, never a lone ⎿", () => {
    expect(latestLine(A.BARE_HINT_SCREEN)).toBe('● Background command "sleep 20; echo rested" completed (exit code 0) · 20s');
  });

  test("a start-up warning under the banner's Model scope row", () => {
    expect(latestLine(A.MODEL_SCOPE_SCREEN)).toBeNull();
  });
});

describe("Atomic 0.12.2: queued helpers behind a paused one", () => {
  test("main at rest, its panel holding a paused helper and queued ones: Paused, naming the paused one", () => {
    expect(pausedHelpers(readScreen(A.PAUSED_QUEUED_PANEL_SCREEN))).toEqual({ names: ["scribe"] });
    expect(readLook(A.PAUSED_QUEUED_PANEL_SCREEN)).toMatchObject({ waiting: false, paused: { names: ["scribe"] } });
  });

  test("the agent list says paused, quietly: its line, no lamp, and nothing in the look's waiting", async () => {
    const roster = createRoster(herdrShowing("working", A.PAUSED_QUEUED_PANEL_SCREEN), () => 1_000);
    expect((await roster.agents([])).map((row) => [row.agent_status, row.latest_line])).toEqual([["paused", "scribe is paused · send to continue"]]);
    expect(await roster.lookForWaiting()).toEqual([{ pane_id: PANE, agent_status: "working", waiting: false, paused: true }]);
  });

  test("every helper queued and none paused, a running one, or the paused one on screen: not Paused", () => {
    for (const screen of [A.ALL_QUEUED_PANEL_SCREEN, A.QUEUED_RUNNING_PANEL_SCREEN, A.QUEUED_RUNNING_TASKS_SCREEN, A.PAUSED_QUEUED_SHOWN_SCREEN]) {
      expect(pausedHelpers(readScreen(screen))).toBeNull();
      expect(readLook(screen).paused).toBeNull();
    }
  });

  test("a queued shell is not a queued helper", () => {
    const shell = A.PAUSED_QUEUED_TASKS_SCREEN.replace(" scribe        \u001b[0m\u001b[38;5;242mRun the shell command: sleep 40; echo two", " shell         \u001b[0m\u001b[38;5;242msleep 40; echo two                       ");
    expect(taskRows(readScreen(shell))!.map((row) => [row.name, row.state])).toContainEqual(["shell", "queued"]);
    expect(pausedHelpers(readScreen(shell))).toBeNull();
  });

  test("/tasks counting the paused and queued helpers as working: Paused, and only the paused row is a key", () => {
    const screen = readScreen(A.PAUSED_QUEUED_TASKS_SCREEN);
    expect(taskRows(screen)!.map((row) => `${row.cursor ? "∀" : " "} ${row.mark} ${row.name} · ${row.state}`)).toEqual(["  ‖ scribe · paused · 18s", "  ○ scribe · queued", "  ○ scribe · queued", "∀ ● scribe · done · 3s"]);
    expect(pausedHelpers(screen)).toEqual({ names: ["scribe"] });
    const keys = readerParts(A.PAUSED_QUEUED_TASKS_SCREEN).join("").match(/<button class="task-open[^>]*>/g);
    expect(keys).toEqual(['<button class="task-open" type="button" data-task="0" data-task-name="scribe">']);
  });

  test("its key opens the paused row past the queued ones; a queued row is never opened", () => {
    const screen = readScreen(A.PAUSED_QUEUED_TASKS_SCREEN);
    expect(stepToTask(screen, { name: "scribe", row: 0 })).toEqual({ keys: ["up", "up", "up"], then: { sent: "moves", from: 3 } });
    expect(stepToTask(screen, { name: "scribe", row: 1 })).toEqual({ refused: "Atomic's /tasks list changed. Check it and tap the helper again." });
  });

  test("Show helpers types /tasks from main's empty prompt, and is done once /tasks shows", () => {
    expect(showHelpersStep(readScreen(A.PAUSED_QUEUED_PANEL_SCREEN))).toEqual({ text: "/tasks" });
    expect(showHelpersStep(readScreen(A.PAUSED_QUEUED_TASKS_SCREEN))).toEqual({ done: true });
  });
});

const page = async (sessions: Session[], screen: string, segments?: { session: string; source: string; from: number; to: number; base: number }[]) => {
  const agent: Agent = { pane_id: PANE, agent: "atomic", agent_status: "done", cwd: DOCK };
  const herdr = { get: async () => agent, read: async () => plainText(screen) } as unknown as Herdr;
  const history = createHistory({ herdr, openStore: () => openSessionStore(makeStore(sessions, { segments })) });
  return history.page(PANE, { limit: 100 });
};
const sessionOf = async (...args: Parameters<typeof page>) => {
  const read = await page(...args);
  return read.history ? read.history.session : read.reason;
};
const storePaused = (sessions: Session[], screen: string) => {
  const history = createHistory({ herdr: {} as Herdr, openStore: () => openSessionStore(makeStore(sessions)) });
  return history.pausedHelpers({ pane_id: PANE, agent: "atomic", agent_status: "working", cwd: DOCK }, screen);
};

describe("Atomic 0.12.2: main's latest reply too short to match (\"Noted.\")", () => {
  test("the screen may hide a paused helper, and the store confirms it by the reply before", () => {
    expect(mayHidePaused(readScreen(A.PAUSED_SHORT_REPLY_SCREEN))).toBe(true);
    expect(storePaused([A.DOCK_EBB], A.PAUSED_SHORT_REPLY_SCREEN)).toEqual(["scribe"]);
  });

  test("the agent list says paused, naming it", async () => {
    const history = createHistory({ herdr: {} as Herdr, openStore: () => openSessionStore(makeStore([A.DOCK_EBB])) });
    const roster = createRoster(herdrShowing("working", A.PAUSED_SHORT_REPLY_SCREEN), () => 1_000, { pausedInStore: history.pausedHelpers });
    expect((await roster.agents([])).map((row) => [row.agent_status, row.latest_line])).toEqual([["paused", "scribe is paused · send to continue"]]);
  });

  test("Earlier messages page that session", async () => {
    const read = await page([A.DOCK_EBB], A.PAUSED_SHORT_REPLY_SCREEN);
    expect(read.history?.session).toBe("dock-ebb");
    expect(read.history!.messages[0].blocks[0]).toEqual({ kind: "text", text: "Start two background shells, sleep 30; echo first and sleep 30; echo second, and do not wait for them." });
  });

  test("up to four replies before the latest are tried, no more", async () => {
    const more = (count: number): Session => ({ ...A.DOCK_EBB, entries: [...A.DOCK_EBB.entries, ...Array.from({ length: count }, (): Entry[] => [{ type: "message", message: { role: "user", content: [{ type: "text", text: "Once more." }] } }, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Noted." }] } }]).flat()] });
    expect(storePaused([more(3)], A.PAUSED_SHORT_REPLY_SCREEN)).toEqual(["scribe"]);
    expect(await sessionOf([more(3)], A.PAUSED_SHORT_REPLY_SCREEN)).toBe("dock-ebb");
    expect(storePaused([more(4)], A.PAUSED_SHORT_REPLY_SCREEN)).toBeNull();
    expect(await sessionOf([more(4)], A.PAUSED_SHORT_REPLY_SCREEN)).toBe("no_match");
  });
});

describe("Atomic 0.12.2: Earlier messages never load a helper's conversation in main", () => {
  test("main's \"Launched.\" under its finished helper's answer: main, by its reply before, and its scribe confirmed paused", async () => {
    expect(await sessionOf([A.DOCK_MAIN, A.DOCK_ASKER], A.HELPER_ANSWER_LAUNCHED_SCREEN)).toBe("dock-main");
    expect(storePaused([A.DOCK_MAIN, A.DOCK_ASKER], A.HELPER_ANSWER_LAUNCHED_SCREEN)).toEqual(["scribe"]);
  });

  test("straight after /fork, only the helper's words matching: nothing to load", async () => {
    expect(await sessionOf([A.DOCK_MAIN_LATER, A.DOCK_ASKER, A.DOCK_FORK_NEW], A.FORKED_SCREEN, A.DOCK_FORK_SEGMENTS)).toBe("no_match");
  });

  test("a helper's own chat, named over the prompt, still matches the helper", async () => {
    expect(await sessionOf([A.DOCK_MAIN_LATER, A.DOCK_ASKER_HINGE], A.HELPER_CHAT_SCREEN)).toBe("dock-asker-hinge");
  });
});

describe("Atomic 0.12.2: a fork's screen quoting a helper answer from before the fork point", () => {
  test("the helper is left out, named by the session the fork shares history with, so Earlier messages page the fork through its parent's rows", async () => {
    const read = await page([A.DOCK_MAIN_LATER, A.DOCK_ASKER, A.DOCK_FORK], A.FORK_FIRST_REPLY_SCREEN, A.DOCK_FORK_SEGMENTS);
    expect(read.history?.session).toBe("dock-fork");
    expect(read.history!.messages.map((message) => [message.seq, message.role, message.partial ?? false])).toEqual([
      [2, "user", false],
      [3, "assistant", false],
    ]);
    expect(read.history!.messages[0].blocks[0]).toMatchObject({ text: expect.stringMatching(/^Launch the asker subagent/) });
  });

  test("without the fork table the fork and the helper stay ambiguous, as before", async () => {
    expect(await sessionOf([A.DOCK_MAIN_LATER, A.DOCK_ASKER, A.DOCK_FORK], A.FORK_FIRST_REPLY_SCREEN)).toBe("ambiguous");
  });
});
