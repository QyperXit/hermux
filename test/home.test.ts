import { expect, test } from "bun:test";
import { homeLists, memoryStorage, recordFirstSight, recordOpened } from "../web/home.js";

type Agent = { pane_id: string; agent_status: string; state_change_seq?: number; completion_seq?: number; cwd: string; terminal_title_stripped: string };
type Store = ReturnType<typeof memoryStorage>;

const storage = (): Store => memoryStorage();
const stored = (store: Store) =>
  Object.fromEntries(Array.from({ length: store.length }, (_, index) => [store.key(index), store.getItem(store.key(index)!)]));

const agent = (pane_id: string, agent_status: string, seqs: { state_change_seq?: number; completion_seq?: number } = {}): Agent => ({
  pane_id,
  agent_status,
  ...seqs,
  cwd: `/home/you/${pane_id.replace(":", "-")}`,
  terminal_title_stripped: `atomic - ${pane_id.replace(":", "-")}`,
});

const panes = (list: Agent[]) => list.map((entry) => entry.pane_id);

// One list refresh: the page records first sight, then works out home.
function visit(agents: Agent[], store: Store) {
  recordFirstSight(store, agents);
  return homeLists(agents, store);
}

test("a finished agent stays finished until it is opened, and is finished again only when it completes again", () => {
  const store = storage();
  let finisher = agent("wA:pD", "done", { state_change_seq: 384, completion_seq: 384 });
  expect(panes(visit([finisher], store).finished)).toEqual(["wA:pD"]);

  recordOpened(store, finisher);
  expect(panes(visit([finisher], store).finished)).toEqual([]);

  finisher = agent("wA:pD", "idle", { state_change_seq: 384, completion_seq: 384 });
  expect(panes(visit([finisher], store).finished)).toEqual([]);

  finisher = agent("wA:pD", "working", { state_change_seq: 389 });
  expect(panes(visit([finisher], store).finished)).toEqual([]);
  expect(panes(visit([finisher], store).working)).toEqual(["wA:pD"]);

  finisher = agent("wA:pD", "done", { state_change_seq: 390, completion_seq: 390 });
  expect(panes(visit([finisher], store).finished)).toEqual(["wA:pD"]);
});

test("an opened agent that completes again and is then cleared on the laptop stays finished until opened here", () => {
  const store = storage();
  recordOpened(store, agent("w8:p1", "done", { state_change_seq: 100, completion_seq: 100 }));
  const cleared = agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 });
  expect(panes(visit([cleared], store).finished)).toEqual(["w8:p1"]);
  recordOpened(store, cleared);
  expect(panes(visit([cleared], store).finished)).toEqual([]);
});

test("first visit: an agent never opened here counts as finished only while herdr says done", () => {
  const store = storage();
  const lists = visit(
    [
      agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 }),
      agent("w9:pF", "idle", { state_change_seq: 88, completion_seq: 88 }),
      agent("wA:pD", "done", { state_change_seq: 359, completion_seq: 359 }),
      agent("wA:pE", "idle", { state_change_seq: 10 }),
    ],
    store,
  );
  expect(panes(lists.finished)).toEqual(["wA:pD"]);
  expect(panes(lists.idle)).toEqual(["w8:p1", "w9:pF", "wA:pE"]);
});

test("a never-opened finished agent stays finished when it turns idle, until it is opened here", () => {
  const store = storage();
  const done = agent("wA:pD", "done", { state_change_seq: 10, completion_seq: 10 });
  expect(panes(visit([done], store).finished)).toEqual(["wA:pD"]);

  const cleared = agent("wA:pD", "idle", { state_change_seq: 11, completion_seq: 10 });
  expect(panes(visit([cleared], store).finished)).toEqual(["wA:pD"]);

  recordOpened(store, cleared);
  expect(panes(visit([cleared], store).finished)).toEqual([]);

  const again = agent("wA:pD", "done", { state_change_seq: 20, completion_seq: 20 });
  expect(panes(visit([again], store).finished)).toEqual(["wA:pD"]);
});

test("first sight: an agent seen idle with an old completion is not finished, and is after its next completion", () => {
  const store = storage();
  expect(panes(visit([agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 })], store).finished)).toEqual([]);
  expect(panes(visit([agent("w8:p1", "working", { state_change_seq: 130 })], store).finished)).toEqual([]);
  expect(panes(visit([agent("w8:p1", "done", { state_change_seq: 140, completion_seq: 140 })], store).finished)).toEqual(["w8:p1"]);
  expect(panes(visit([agent("w8:p1", "idle", { state_change_seq: 141, completion_seq: 140 })], store).finished)).toEqual(["w8:p1"]);
});

test("first sight: an agent first seen working, then done with its first completion, is finished", () => {
  const store = storage();
  expect(panes(visit([agent("w9:pF", "working", { state_change_seq: 5 })], store).finished)).toEqual([]);
  expect(panes(visit([agent("w9:pF", "done", { state_change_seq: 6, completion_seq: 6 })], store).finished)).toEqual(["w9:pF"]);
});

test("first load: the baseline for every pane in the first list is its current completion, so none of their old completions count as finished", () => {
  const store = storage();
  const firstList = [
    agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 }),
    agent("w9:pF", "idle", { state_change_seq: 88, completion_seq: 88 }),
    agent("wA:pD", "idle", { state_change_seq: 359, completion_seq: 359 }),
    agent("w9:pE", "idle", { state_change_seq: 5 }),
  ];
  expect(panes(visit(firstList, store).finished)).toEqual([]);
  expect(stored(store)).toEqual({
    "agents.opened-completion.w8:p1": "118",
    "agents.opened-completion.w9:pF": "88",
    "agents.opened-completion.wA:pD": "359",
    "agents.opened-completion.w9:pE": "null",
  });
});

test("app in use: a new pane first seen idle with a completion it finished while the page was hidden is finished until opened", () => {
  const store = storage();
  visit([agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 })], store);

  const fresh = agent("wB:p1", "idle", { state_change_seq: 41, completion_seq: 40 });
  const list = [agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 }), fresh];
  expect(panes(visit(list, store).finished)).toEqual(["wB:p1"]);
  expect(panes(visit(list, store).finished)).toEqual(["wB:p1"]);

  recordOpened(store, fresh);
  expect(panes(visit(list, store).finished)).toEqual([]);
});

test("app in use: a new pane first seen working is not finished until its first completion", () => {
  const store = storage();
  visit([agent("w8:p1", "idle", { state_change_seq: 118, completion_seq: 118 })], store);
  expect(panes(visit([agent("wB:p2", "working", { state_change_seq: 3 })], store).finished)).toEqual([]);
  expect(panes(visit([agent("wB:p2", "idle", { state_change_seq: 4 })], store).finished)).toEqual([]);
  expect(panes(visit([agent("wB:p2", "idle", { state_change_seq: 9, completion_seq: 8 })], store).finished)).toEqual(["wB:p2"]);
});

test("first sight is recorded once per pane and never overwrites an opened agent", () => {
  const store = storage();
  recordFirstSight(store, [agent("w8:p1", "idle", { completion_seq: 118 }), agent("w9:pE", "done", { completion_seq: 3 })]);
  recordOpened(store, agent("wA:pD", "done", { completion_seq: 5 }));
  recordFirstSight(store, [agent("wA:pD", "idle", { completion_seq: 9 }), agent("w8:p1", "idle", { completion_seq: 500 }), agent("w9:pF", "idle", { completion_seq: 7 })]);
  expect(stored(store)).toEqual({
    "agents.opened-completion.w8:p1": "118",
    "agents.opened-completion.w9:pE": "null",
    "agents.opened-completion.wA:pD": "5",
    "agents.opened-completion.w9:pF": "null",
  });
});

test("opening an agent stores its completion_seq per pane, or null when it has none", () => {
  const store = storage();
  recordOpened(store, agent("wA:pD", "done", { state_change_seq: 384, completion_seq: 384 }));
  recordOpened(store, agent("w9:pE", "idle", { state_change_seq: 5 }));
  expect(stored(store)).toEqual({ "agents.opened-completion.wA:pD": "384", "agents.opened-completion.w9:pE": "null" });
  expect(panes(visit([agent("w9:pE", "idle", { state_change_seq: 6, completion_seq: 6 })], store).finished)).toEqual(["w9:pE"]);
});

test("home groups agents by state, each newest first: every one that isn't idle, and the 5 most recently active idle ones", () => {
  const store = storage();
  const idle = [31, 32, 33, 34, 35, 36, 37].map((seq) => agent(`w2:p${seq}`, "idle", { state_change_seq: seq }));
  const opened = agent("w3:p1", "done", { state_change_seq: 90, completion_seq: 90 });
  recordOpened(store, opened);
  const lists = visit(
    [
      ...idle,
      agent("w2:pX", "idle"),
      opened,
      agent("w1:p1", "working", { state_change_seq: 2 }),
      agent("w1:p2", "working", { state_change_seq: 40 }),
      agent("w1:p3", "blocked", { state_change_seq: 3 }),
      agent("w1:p4", "unknown", { state_change_seq: 1 }),
      agent("w1:p5", "blocked", { state_change_seq: 70, completion_seq: 60 }),
      agent("w1:p6", "done", { state_change_seq: 4, completion_seq: 4 }),
      agent("w1:p7", "done", { state_change_seq: 80, completion_seq: 80 }),
      agent("w1:p8", "paused", { state_change_seq: 5, completion_seq: 3 }),
      agent("w1:p9", "a status from a newer herdr", { state_change_seq: 6 }),
    ],
    store,
  );
  expect(Object.fromEntries(Object.entries(lists).map(([state, agents]) => [state, panes(agents)]))).toEqual({
    blocked: ["w1:p5", "w1:p3"],
    finished: ["w1:p7", "w1:p6"],
    paused: ["w1:p8"],
    working: ["w1:p2", "w1:p1"],
    unclear: ["w1:p9", "w1:p4"],
    idle: ["w3:p1", "w2:p37", "w2:p36", "w2:p35", "w2:p34"],
  });
});
