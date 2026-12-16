import { describe, expect, test } from "bun:test";
import { createHerdr } from "../server/herdr";
import { createHistory, openSessionStore } from "../server/history";
import { createRoster } from "../server/roster";
import { makeFakeHerdr } from "./fake-herdr";
import { addEntries, bumpLastSeq, makeStore, type Entry, type Session } from "./support/session-store";
import { WEIR_BOSS, WEIR_BOSS_SCRIBE_ENDED, WEIR_MAIN, WEIR_PAUSED_BOSS_SCREEN } from "./support/atomic-01210";

// Atomic 0.12.10: a helper launches helpers of its own, recorded in its own
// session. Pausing a helper (Esc) leaves the ones it launched running, and
// main's screen lists none of them.
describe("a paused helper whose own helpers Atomic 0.12.10 keeps running", () => {
  const PANE = "w8:p1";
  const CWD = WEIR_MAIN.cwd;
  const child = (owner: string, childId: string, agentName: string, state: string, extra: Record<string, unknown> = {}): Entry => ({ type: "custom", customType: "subagent-child", data: { version: 1, childId, owner: { kind: "session", sessionId: owner }, agent: agentName, state, ...extra } });

  function rosterWith(sessions: Session[]) {
    const store = makeStore(sessions);
    const fake = makeFakeHerdr({
      agents: [{ pane_id: PANE, workspace_id: "w8", tab_id: "w8:t1", agent: "atomic", agent_status: "working", state_change_seq: 5, cwd: CWD, terminal_title_stripped: "atomic - weir" }],
      outputs: { [PANE]: WEIR_PAUSED_BOSS_SCREEN },
    });
    const herdr = createHerdr(fake.bin);
    const history = createHistory({ herdr, openStore: () => openSessionStore(store) });
    let clock = 1_000;
    const roster = createRoster(herdr, () => clock, { pausedInStore: history.pausedHelpers });
    const status = async () => (await roster.agents([])).map((row) => [row.agent_status, row.latest_line]);
    return { store, status, later: () => (clock += 5_000) };
  }

  const WORKING = [["working", "The boss is hiring a slow scribe to watch the weir gauge."]];
  const PAUSED = [["paused", "boss is paused · send to continue"]];

  test("as captured: boss paused 16 s in while the scribe it launched still runs, so the agent is working; paused once the scribe ends", async () => {
    const { store, status, later } = rosterWith([WEIR_MAIN, WEIR_BOSS]);
    expect(await status()).toEqual(WORKING);
    addEntries(store, WEIR_BOSS.id, 15, WEIR_BOSS_SCRIBE_ENDED);
    bumpLastSeq(store, WEIR_BOSS.id, 14 + WEIR_BOSS_SCRIBE_ENDED.length);
    later();
    expect(await status()).toEqual(PAUSED);
  });

  test("a helper two levels below the paused one, launched by a helper that has since finished, keeps the agent working too", async () => {
    const inner: Session = { id: "weir-inner", cwd: CWD, internal: 1, entries: [child("weir-inner", "d:0", "scribe", "running", { childSessionId: "weir-deep" })] };
    const boss: Session = { ...WEIR_BOSS, entries: [child(WEIR_BOSS.id, "c:0", "boss", "terminal", { terminalStatus: "ok", childSessionId: "weir-inner" })] };
    expect(await rosterWith([WEIR_MAIN, boss, inner]).status()).toEqual(WORKING);
    const innerDone: Session = { ...inner, entries: [...inner.entries, child("weir-inner", "d:0", "scribe", "terminal", { terminalStatus: "ok", childSessionId: "weir-deep" })] };
    expect(await rosterWith([WEIR_MAIN, boss, innerDone]).status()).toEqual(PAUSED);
  });

  test("the paused helper's own helper paused by you too, or its session not in the store: paused", async () => {
    const pausedBelow: Session = { ...WEIR_BOSS, entries: [child(WEIR_BOSS.id, "c:0", "scribe", "running", { pausedByUser: true })] };
    expect(await rosterWith([WEIR_MAIN, pausedBelow]).status()).toEqual(PAUSED);
    expect(await rosterWith([WEIR_MAIN]).status()).toEqual(PAUSED);
  });

  test("helpers that name each other in a loop are each looked at once", async () => {
    const boss: Session = { ...WEIR_BOSS, entries: [child(WEIR_BOSS.id, "c:0", "boss", "terminal", { terminalStatus: "ok", childSessionId: "weir-inner" })] };
    const inner: Session = { id: "weir-inner", cwd: CWD, internal: 1, entries: [child("weir-inner", "d:0", "boss", "terminal", { terminalStatus: "ok", childSessionId: WEIR_BOSS.id })] };
    expect(await rosterWith([WEIR_MAIN, boss, inner]).status()).toEqual(PAUSED);
  });
});
