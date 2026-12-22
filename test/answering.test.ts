import { describe, expect, test } from "bun:test";
import { createAnswering } from "../web/answering.js";
import { memoryStorage } from "../web/home.js";
import { createSampleClient } from "../web/sample-data.js";
import { plainText, readScreen } from "../web/screen.js";
import { createSession } from "../web/session.js";
import type { Screen } from "../web/screen.js";
import type { Terminal } from "../web/types.js";
import * as A from "./support/atomic-0100";
import * as Q from "./support/atomic-0990-question";
import { fakeClock } from "./support/fake-clock";
import { settle } from "./support/fake-dom";

const PANE = "w9:pE";
const OTHER = "w9:pD";
const STEP_MS = 150;
const terminal: Terminal = {
  pane_id: PANE,
  kind: "atomic",
  status: "working",
  workspace: { id: null, label: null },
  tab: { id: "w9:t1", label: "1", number: 1 },
  cwd: "/home/you/usage-dashboard",
  title: "atomic",
};
const other: Terminal = { ...terminal, pane_id: OTHER, tab: { id: "w9:t2", label: "2", number: 2 } };

const said = (message: string) => ({ message, error: false });
const warned = (message: string) => ({ message, error: true });
const busy = () => Object.assign(new Error("herdr is busy."), { code: "server_unavailable" });

const replaced = (screen: string, from: string, to: string) => {
  expect(screen).toContain(from);
  return screen.replace(from, to);
};
const TASKS_DOWN_SCREEN = replaced(replaced(plainText(A.TASKS_SCREEN), " ❯ ◆ asker", "   ◆ asker"), "   ‖ worker", " ❯ ‖ worker");
const MAIN_FOCUSED_SCREEN = replaced(replaced(plainText(A.FOCUSED_SCREEN), "  ● main", "∀ ● main"), "∀ ◆ asker", "  ◆ asker");

// The real session, over an Atomic whose screen is `page.atomic`. `page.live`
// is the screen the phone last drew, which can be older. `page.other` is the
// screen of the second Atomic, whose keys keep their pane id in `page.sent()`.
async function phone(atomic: string, { live = atomic as string | null } = {}) {
  const clock = fakeClock();
  const sent: string[] = [];
  const notices: { message: string; error: boolean }[] = [];
  const releases: (() => void)[] = [];
  const readReleases: (() => void)[] = [];
  const send = async (made: string) => {
    sent.push(made);
    if (page.holding) await new Promise<void>((resolve) => releases.push(resolve));
    if (page.sendFails) throw page.sendFails;
  };
  const session = createSession({
    client: {
      ...createSampleClient(),
      listAgents: async () => [],
      listTerminals: async () => page.terminals,
      readOutput: async (paneId) => {
        if (page.holdingReads) await new Promise<void>((resolve) => readReleases.push(resolve));
        if (page.readFails) throw page.readFails;
        return paneId === OTHER ? page.other : page.atomic;
      },
      sendKeys: (paneId, keys, kind) => send(`${paneId} ${kind} keys: ${keys.join(" ")}`),
      sendPrompt: (paneId, text, kind) => send(`${paneId} ${kind} text: ${text}`),
    },
    openStream: () => {
      throw new Error("no stream here");
    },
    timers: { setInterval: () => 0, now: () => 0 },
    opened: memoryStorage(),
  });
  const page = {
    atomic,
    other: atomic,
    terminals: [terminal, other],
    live,
    sendFails: null as Error | null,
    readFails: null as Error | null,
    holding: false,
    holdingReads: false,
    session,
    notices,
    answering: createAnswering({
      session,
      liveScreen: (): Screen | null => (page.live === null ? null : readScreen(page.live)),
      notify: (message, { error = false } = {}) => void notices.push({ message, error }),
      timers: clock.timers,
    }),
    sent: () => sent.map((made) => made.replace(`${PANE} atomic `, "")),
    async release() {
      page.holding = false;
      for (const release of releases.splice(0)) release();
      await settle();
    },
    async releaseReads() {
      page.holdingReads = false;
      for (const release of readReleases.splice(0)) release();
      await settle();
    },
    async wait(ms: number) {
      clock.advance(ms);
      await settle();
    },
    async shows(screen: string) {
      page.atomic = screen;
      await page.wait(STEP_MS);
    },
    async leave() {
      session.open({ name: "home" });
      await settle();
    },
    async open(paneId = PANE) {
      session.open({ name: "agent", paneId });
      await settle();
    },
    clear() {
      sent.length = 0;
      notices.length = 0;
    },
  };
  await page.open();
  return page;
}

type Page = Awaited<ReturnType<typeof phone>>;

describe("tapping an answer", () => {
  test("sends the keys to that option and says so", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.answering.answerWith(2);
    await settle();
    expect(page.sent()).toEqual(["keys: down enter"]);
    expect(page.notices).toEqual([said("Sent Blue")]);
  });

  test("counts from the cursor Atomic shows just before sending, not from the older screen on the phone", async () => {
    const page = await phone(Q.ASK_DOWN_SCREEN, { live: Q.ASK_SCREEN });
    page.answering.answerWith(1);
    await settle();
    expect(page.sent()).toEqual(["keys: up enter"]);
    expect(page.notices).toEqual([said("Sent Red")]);
  });

  test("a typed-answer option is only moved to, and the notice points at the box", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.answering.answerWith(3);
    await settle();
    expect(page.sent()).toEqual(["keys: down down"]);
    expect(page.notices).toEqual([said("Type your answer in the box below.")]);
  });

  test("with nothing to press it says why and sends nothing", async () => {
    const cases: [string | null, number, ReturnType<typeof said>][] = [
      [null, 1, warned("There is no answer 1.")],
      [A.MAIN_AGAIN_SCREEN, 1, warned("There is no answer 1.")],
      [Q.ASK_SCREEN, 5, warned("There is no answer 5.")],
      [Q.ASK_TYPED_SCREEN, 3, said("Type your answer in the box below.")],
      [Q.NOTES_SCREEN, 1, warned("Close the notes with Enter first.")],
    ];
    for (const [live, number, notice] of cases) {
      const page = await phone(Q.ASK_SCREEN, { live });
      page.answering.answerWith(number);
      await settle();
      expect(page.sent()).toEqual([]);
      expect(page.notices).toEqual([notice]);
    }
  });

  test("sends nothing when the question changed or went away since the tap, even if the phone has drawn the new screen", async () => {
    for (const next of [Q.MULTI_SCREEN, A.MAIN_AGAIN_SCREEN]) {
      const page = await phone(Q.ASK_SCREEN);
      page.answering.answerWith(2);
      page.atomic = next;
      page.live = next;
      await settle();
      expect(page.sent()).toEqual([]);
      expect(page.notices).toEqual([warned("Blue not sent. The question changed; check it again.")]);
    }
  });

  test("an error from the session, reading or sending, is said with the option's name", async () => {
    for (const fails of ["readFails", "sendFails"] as const) {
      const page = await phone(Q.ASK_SCREEN);
      page[fails] = busy();
      page.answering.answerWith(2);
      await settle();
      expect(page.sent()).toEqual(fails === "sendFails" ? ["keys: down enter"] : []);
      expect(page.notices).toEqual([warned("Blue not sent. herdr is busy.")]);
    }
  });

  test("with no Terminal open it does nothing and says nothing", async () => {
    const page = await phone(Q.ASK_SCREEN);
    await page.leave();
    page.answering.answerWith(2);
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([]);
  });

  test("a second tap while one is in flight is dropped; one that has nothing to press still says why", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.holding = true;
    page.answering.answerWith(2);
    page.answering.answerWith(1);
    await settle();
    page.answering.answerWith(2);
    page.answering.answerWith(5);
    await settle();
    expect(page.sent()).toEqual(["keys: down enter"]);
    expect(page.notices).toEqual([warned("There is no answer 5.")]);
    await page.release();
    expect(page.sent()).toEqual(["keys: down enter"]);
    expect(page.notices).toEqual([warned("There is no answer 5."), said("Sent Blue")]);
  });

  test("a tap works again after one was sent, failed, found the question changed, or was ignored", async () => {
    const endings: [string, (page: Page) => Promise<void> | void, (page: Page) => Promise<void> | void][] = [
      ["sent", () => {}, () => {}],
      ["failed", (page) => void (page.sendFails = busy()), (page) => void (page.sendFails = null)],
      ["changed", (page) => void (page.atomic = Q.MULTI_SCREEN), (page) => void (page.atomic = Q.ASK_SCREEN)],
      ["ignored", (page) => page.leave(), (page) => page.open()],
    ];
    for (const [ending, before, after] of endings) {
      const page = await phone(Q.ASK_SCREEN);
      await before(page);
      page.answering.answerWith(2);
      await settle();
      await after(page);
      page.clear();
      page.answering.answerWith(2);
      await settle();
      expect([ending, page.sent(), page.notices]).toEqual([ending, ["keys: down enter"], [said("Sent Blue")]]);
    }
  });
});

describe("a key from the key bar", () => {
  test("1-9 while a question shows answers it", async () => {
    const outcomes: [string, string[], ReturnType<typeof said>][] = [
      ["1", ["keys: enter"], said("Sent Red")],
      ["2", ["keys: down enter"], said("Sent Blue")],
      ["3", ["keys: down down"], said("Type your answer in the box below.")],
      ["4", ["keys: down down down"], said("Type your answer in the box below.")],
      ...["5", "6", "7", "8", "9"].map((digit): [string, string[], ReturnType<typeof said>] => [digit, [], warned(`There is no answer ${digit}.`)]),
    ];
    for (const [digit, keys, notice] of outcomes) {
      const page = await phone(Q.ASK_SCREEN);
      page.answering.sendKey(digit, `Key ${digit}`);
      await settle();
      expect([digit, page.sent(), page.notices]).toEqual([digit, keys, [notice]]);
    }
  });

  test("a digit goes through the answer's own checks: dropped while an answer is in flight, not sent once the question changed", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.holding = true;
    page.answering.answerWith(2);
    page.answering.sendKey("1", "1");
    await page.release();
    await page.release();
    expect(page.sent()).toEqual(["keys: down enter"]);
    page.clear();
    page.atomic = Q.MULTI_SCREEN;
    page.answering.sendKey("1", "1");
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([warned("Red not sent. The question changed; check it again.")]);
  });

  test("a digit with no question on the phone's screen, or no screen read yet, is a plain key", async () => {
    for (const live of [A.MAIN_AGAIN_SCREEN, null]) {
      for (const digit of ["1", "9"]) {
        const page = await phone(A.MAIN_AGAIN_SCREEN, { live });
        page.answering.sendKey(digit, digit);
        await settle();
        expect(page.sent()).toEqual([`keys: ${digit}`]);
        expect(page.notices).toEqual([said(`Sent ${digit}`)]);
      }
    }
  });

  test("any other key while a question shows is a plain key, named by its label", async () => {
    for (const key of ["0", "enter", "down", "esc", "ctrl+1", "f1"]) {
      const page = await phone(Q.ASK_SCREEN);
      page.answering.sendKey(key, `the ${key} key`);
      await settle();
      expect(page.sent()).toEqual([`keys: ${key}`]);
      expect(page.notices).toEqual([said(`Sent the ${key} key`)]);
    }
  });

  test("plain keys are not dropped while others are on their way", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.holding = true;
    page.answering.sendKey("down", "Down");
    page.answering.sendKey("down", "Down");
    await settle();
    expect(page.sent()).toEqual(["keys: down", "keys: down"]);
    await page.release();
    expect(page.notices).toEqual([said("Sent Down"), said("Sent Down")]);
  });

  test("says when a plain key was not sent, and nothing with no Terminal open", async () => {
    const page = await phone(A.MAIN_AGAIN_SCREEN);
    page.sendFails = busy();
    page.answering.sendKey("esc", "Esc");
    await settle();
    expect(page.notices).toEqual([warned("Esc not sent. herdr is busy.")]);
    page.clear();
    await page.leave();
    page.answering.sendKey("esc", "Esc");
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([]);
  });
});

const ASKER = { name: "asker", row: 0 };

describe("bringing an agent to Atomic's screen", () => {
  test("Open the question: ↓, then ⏎ on the waiting helper's row, each once the screen shows the last one took", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    await settle();
    expect(page.sent()).toEqual(["keys: down"]);
    await page.shows(A.WAITING_SCREEN);
    expect(page.sent()).toEqual(["keys: down"]);
    await page.shows(A.FOCUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    await page.shows(A.FOCUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    expect(page.notices).toEqual([]);
    await page.shows(A.QUESTION_SCREEN);
    expect(page.notices).toEqual([said("The question is on screen.")]);
    await page.wait(STEP_MS * 20);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    expect(page.notices).toHaveLength(1);
  });

  test("Back to main: ↓, ↑ to main's row, then ⏎", async () => {
    const page = await phone(A.SHOWN_WORKING_SCREEN);
    page.answering.backToMain();
    await settle();
    await page.shows(A.SHOWN_FOCUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: up"]);
    await page.shows(A.SHOWN_FOCUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: up"]);
    await page.shows(MAIN_FOCUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: up", "keys: enter"]);
    expect(page.notices).toEqual([]);
    await page.shows(A.MAIN_AGAIN_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: up", "keys: enter"]);
    expect(page.notices).toEqual([said("Main is on screen.")]);
  });

  test("a paused helper's /tasks row: ↑ to it, then ⏎", async () => {
    const page = await phone(A.TASKS_PAUSED_DOWN_SCREEN);
    page.answering.openHelper(ASKER);
    await settle();
    expect(page.sent()).toEqual(["keys: up"]);
    await page.shows(A.TASKS_PAUSED_DOWN_SCREEN);
    expect(page.sent()).toEqual(["keys: up"]);
    await page.shows(A.TASKS_PAUSED_SCREEN);
    await page.shows(A.TASKS_PAUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: up", "keys: enter"]);
    expect(page.notices).toEqual([]);
    await page.shows(A.PAUSED_SHOWN_SCREEN);
    expect(page.sent()).toEqual(["keys: up", "keys: enter"]);
    expect(page.notices).toEqual([said("asker is on screen. Send it a message to carry on.")]);
  });

  test("a paused helper further down /tasks: ↓ to its own row, then ⏎", async () => {
    const page = await phone(A.TASKS_SCREEN);
    page.answering.openHelper({ name: "worker", row: 1 });
    await settle();
    expect(page.sent()).toEqual(["keys: down"]);
    await page.shows(TASKS_DOWN_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    await page.shows(A.SHOWN_PAUSED_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    expect(page.notices).toEqual([said("worker is on screen. Send it a message to carry on.")]);
  });

  test("already there: said at once, nothing pressed", async () => {
    const page = await phone(A.MAIN_AGAIN_SCREEN);
    page.answering.backToMain();
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([said("Main is on screen.")]);
  });

  test("the screen is read again 150 ms after a step, not sooner", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    await settle();
    page.atomic = A.FOCUSED_SCREEN;
    await page.wait(149);
    expect(page.sent()).toEqual(["keys: down"]);
    await page.wait(1);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
  });

  test("the wait starts once the keys have gone", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.holding = true;
    page.answering.openQuestion();
    await settle();
    page.atomic = A.FOCUSED_SCREEN;
    await page.wait(STEP_MS * 3);
    await page.release();
    expect(page.sent()).toEqual(["keys: down"]);
    await page.wait(STEP_MS);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
  });

  test("refused, at the first step or a later one: it stops and says why", async () => {
    const draft = await phone(A.SHOWN_DRAFT_SCREEN);
    draft.answering.backToMain();
    await settle();
    expect(draft.sent()).toEqual([]);
    expect(draft.notices).toEqual([warned("Atomic's prompt has a draft in it, so the arrow keys won't reach its list of agents. Send or clear it first.")]);

    const gone = await phone(A.PAUSED_MAIN_SCREEN);
    gone.answering.openHelper(ASKER);
    await settle();
    expect(gone.sent()).toEqual([]);
    expect(gone.notices).toEqual([warned("Atomic's /tasks list isn't on screen. Tap Show helpers first.")]);

    const closed = await phone(A.TASKS_PAUSED_DOWN_SCREEN);
    closed.answering.openHelper(ASKER);
    await settle();
    await closed.shows(A.PAUSED_MAIN_SCREEN);
    await closed.wait(STEP_MS * 20);
    expect(closed.sent()).toEqual(["keys: up"]);
    expect(closed.notices).toEqual([warned("Atomic's /tasks list changed. Check it and tap the helper again.")]);
  });

  test("an error from the session, reading or sending, stops it and names what was tapped", async () => {
    const taps: [string, string, (page: Page) => unknown][] = [
      ["Back to main", A.SHOWN_WORKING_SCREEN, (page) => page.answering.backToMain()],
      ["Open the question", A.WAITING_SCREEN, (page) => page.answering.openQuestion()],
      ["Opening asker", A.TASKS_PAUSED_SCREEN, (page) => page.answering.openHelper(ASKER)],
    ];
    for (const [label, screen, tap] of taps) {
      for (const fails of ["readFails", "sendFails"] as const) {
        const page = await phone(screen);
        page[fails] = busy();
        tap(page);
        await settle();
        page[fails] = null;
        await page.wait(STEP_MS * 20);
        expect(page.sent()).toHaveLength(fails === "sendFails" ? 1 : 0);
        expect(page.notices).toEqual([warned(`${label} stopped. herdr is busy.`)]);
      }
    }
  });

  test("leaving the Agent while it runs ends it without a word", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    await settle();
    await page.leave();
    await page.shows(A.FOCUSED_SCREEN);
    await page.wait(STEP_MS * 20);
    expect(page.sent()).toEqual(["keys: down"]);
    expect(page.notices).toEqual([]);
  });

  test("it gives up after 16 reads and the wait after the last", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    await settle();
    for (let step = 0; step < 15; step++) await page.wait(STEP_MS);
    await page.wait(STEP_MS - 1);
    expect(page.notices).toEqual([]);
    page.atomic = A.FOCUSED_SCREEN;
    await page.wait(1);
    expect(page.notices).toEqual([warned("Open the question didn't finish. Check the screen and try again.")]);
    await page.wait(STEP_MS * 20);
    expect(page.sent()).toEqual(["keys: down"]);
    expect(page.notices).toHaveLength(1);
  });

  test("the 16th read still counts", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    await settle();
    for (let step = 0; step < 14; step++) await page.wait(STEP_MS);
    await page.shows(A.QUESTION_SCREEN);
    expect(page.notices).toEqual([said("The question is on screen.")]);
  });

  test("a second tap while one runs, on it or another, is ignored without a word", async () => {
    const page = await phone(A.WAITING_SCREEN);
    page.answering.openQuestion();
    page.answering.openQuestion();
    await settle();
    page.answering.openQuestion();
    page.answering.backToMain();
    page.answering.openHelper(ASKER);
    await settle();
    expect(page.sent()).toEqual(["keys: down"]);
    expect(page.notices).toEqual([]);
    await page.shows(A.FOCUSED_SCREEN);
    await page.shows(A.QUESTION_SCREEN);
    expect(page.sent()).toEqual(["keys: down", "keys: enter"]);
    expect(page.notices).toEqual([said("The question is on screen.")]);
  });

  test("an answer still goes while one runs", async () => {
    const page = await phone(A.WAITING_SCREEN, { live: Q.ASK_SCREEN });
    page.answering.openQuestion();
    await settle();
    page.atomic = Q.ASK_SCREEN;
    page.answering.answerWith(2);
    await settle();
    expect(page.sent()).toEqual(["keys: down", "keys: down enter"]);
    expect(page.notices).toEqual([said("Sent Blue")]);
  });

  test("one tapped while an answer is in flight still goes, once the answer has gone", async () => {
    const page = await phone(Q.ASK_SCREEN);
    page.holding = true;
    page.answering.answerWith(2);
    await settle();
    page.atomic = A.WAITING_SCREEN;
    page.answering.openQuestion();
    await settle();
    expect(page.sent()).toEqual(["keys: down enter"]);
    await page.release();
    expect(page.sent()).toEqual(["keys: down enter", "keys: down"]);
    await page.shows(A.QUESTION_SCREEN);
    expect(page.notices).toEqual([said("Sent Blue"), said("The question is on screen.")]);
  });

  test("a fresh tap starts over after one was done, refused, failed, ignored or gave up", async () => {
    const endings: [string, (page: Page) => Promise<void>][] = [
      ["done", (page) => page.shows(A.QUESTION_SCREEN)],
      ["refused", (page) => page.shows(A.SHOWN_FOCUSED_SCREEN)],
      [
        "failed",
        async (page) => {
          page.readFails = busy();
          await page.wait(STEP_MS);
          page.readFails = null;
        },
      ],
      [
        "ignored",
        async (page) => {
          await page.leave();
          await page.wait(STEP_MS);
          await page.open();
        },
      ],
      [
        "gave up",
        async (page) => {
          for (let step = 0; step < 16; step++) await page.wait(STEP_MS);
        },
      ],
    ];
    for (const [ending, end] of endings) {
      const page = await phone(A.WAITING_SCREEN);
      page.answering.openQuestion();
      await settle();
      await end(page);
      expect([ending, page.notices.length]).toEqual([ending, ending === "ignored" ? 0 : 1]);
      page.clear();
      page.atomic = A.WAITING_SCREEN;
      page.answering.openQuestion();
      await settle();
      expect([ending, page.sent()]).toEqual([ending, ["keys: down"]]);
      await page.shows(A.FOCUSED_SCREEN);
      await page.shows(A.QUESTION_SCREEN);
      expect([ending, page.sent(), page.notices]).toEqual([ending, ["keys: down", "keys: enter"], [said("The question is on screen.")]]);
    }
  });
});

type Run = { label: string; tap: (page: Page) => unknown; steps: [screen: string, keys: string][]; done: [screen: string, message: string]; refused: string };

const RUNS: Run[] = [
  {
    label: "Back to main",
    tap: (page) => page.answering.backToMain(),
    steps: [
      [A.SHOWN_WORKING_SCREEN, "keys: down"],
      [A.SHOWN_FOCUSED_SCREEN, "keys: up"],
      [MAIN_FOCUSED_SCREEN, "keys: enter"],
    ],
    done: [A.MAIN_AGAIN_SCREEN, "Main is on screen."],
    refused: A.SHOWN_DRAFT_SCREEN,
  },
  {
    label: "Open the question",
    tap: (page) => page.answering.openQuestion(),
    steps: [
      [A.WAITING_SCREEN, "keys: down"],
      [A.FOCUSED_SCREEN, "keys: enter"],
    ],
    done: [A.QUESTION_SCREEN, "The question is on screen."],
    refused: A.SHOWN_FOCUSED_SCREEN,
  },
  {
    label: "a helper row",
    tap: (page) => page.answering.openHelper(ASKER),
    steps: [
      [A.TASKS_PAUSED_DOWN_SCREEN, "keys: up"],
      [A.TASKS_PAUSED_SCREEN, "keys: enter"],
    ],
    done: [A.PAUSED_SHOWN_SCREEN, "asker is on screen. Send it a message to carry on."],
    refused: A.PAUSED_MAIN_SCREEN,
  },
];

// Where a run is when it is left: its first key on its way, or gone and
// the run waiting, or its next read on its way.
const MOMENTS = ["key in flight", "waiting", "read in flight"] as const;

async function runUntil(moment: (typeof MOMENTS)[number], { tap, steps }: Run) {
  const page = await phone(steps[0][0]);
  page.holding = moment === "key in flight";
  tap(page);
  await settle();
  if (moment === "waiting") await page.wait(100);
  if (moment === "read in flight") {
    page.holdingReads = true;
    await page.wait(STEP_MS);
  }
  expect(page.sent()).toEqual([steps[0][1]]);
  page.holding = false;
  page.holdingReads = false;
  return page;
}

async function unwind(page: Page) {
  await page.release();
  await page.releaseReads();
}

const DEPARTURES: [string, (page: Page) => Promise<void>][] = [
  ["to another agent", (page) => page.open(OTHER)],
  ["to the list", (page) => page.leave()],
  [
    "to the list and back",
    async (page) => {
      await page.leave();
      await page.open();
    },
  ],
  [
    "to another agent and back",
    async (page) => {
      await page.open(OTHER);
      await page.open();
    },
  ],
];

describe("leaving an agent while it is being brought to Atomic's screen", () => {
  for (const run of RUNS) {
    for (const moment of MOMENTS) {
      for (const [where, depart] of DEPARTURES) {
        test(`${run.label}, ${moment}, ${where}: no more keys to anyone, and no word`, async () => {
          const page = await runUntil(moment, run);
          await depart(page);
          page.atomic = page.other = run.steps[1][0];
          await unwind(page);
          await page.wait(STEP_MS);
          page.atomic = page.other = run.done[0];
          await page.wait(STEP_MS * 20);
          expect(page.sent()).toEqual([run.steps[0][1]]);
          expect(page.notices).toEqual([]);
        });
      }

      test(`${run.label}, ${moment}: the same tap works at once on the next agent, and keeps its own guard`, async () => {
        const page = await runUntil(moment, run);
        await page.open(OTHER);
        const sent = [run.steps[0][1]];
        run.tap(page);
        await settle();
        sent.push(`${OTHER} atomic ${run.steps[0][1]}`);
        expect(page.sent()).toEqual(sent);

        await unwind(page);
        await page.wait(50);
        run.tap(page);
        await settle();
        expect(page.sent()).toEqual(sent);

        await page.wait(50);
        for (const [screen, keys] of run.steps.slice(1)) {
          page.other = screen;
          await page.wait(STEP_MS);
          sent.push(`${OTHER} atomic ${keys}`);
          expect(page.sent()).toEqual(sent);
        }
        page.other = run.done[0];
        await page.wait(STEP_MS * 20);
        expect(page.sent()).toEqual(sent);
        expect(page.notices).toEqual([said(run.done[1])]);
      });
    }

    test(`${run.label}: how the abandoned run would have ended is never said`, async () => {
      const endings: [string, (page: Page) => void][] = [
        ["done", (page) => void (page.atomic = run.done[0])],
        ["refused", (page) => void (page.atomic = run.refused)],
        ["read failed", (page) => void (page.readFails = busy())],
      ];
      for (const [where, depart] of DEPARTURES) {
        for (const [ending, end] of endings) {
          const page = await phone(run.steps[0][0]);
          run.tap(page);
          await settle();
          for (const [screen] of run.steps.slice(1)) await page.shows(screen);
          const before = page.sent();
          expect(before).toHaveLength(run.steps.length);
          page.holdingReads = true;
          await page.wait(STEP_MS);
          page.holdingReads = false;
          await depart(page);
          end(page);
          await page.releaseReads();
          expect([where, ending, page.sent(), page.notices]).toEqual([where, ending, before, []]);
        }

        const failed = await runUntil("key in flight", run);
        await depart(failed);
        failed.sendFails = busy();
        await failed.release();
        expect([where, failed.notices]).toEqual([where, []]);

        const last = await phone(run.steps[0][0]);
        run.tap(last);
        await settle();
        for (let step = 0; step < 15; step++) await last.wait(STEP_MS);
        await depart(last);
        await last.wait(STEP_MS);
        expect([where, last.sent(), last.notices]).toEqual([where, [run.steps[0][1]], []]);
      }
    });

    test(`${run.label}: tapped again after coming back, only the new run goes on, once the old key has gone`, async () => {
      const page = await runUntil("key in flight", run);
      await page.open(OTHER);
      await page.open();
      run.tap(page);
      await settle();
      expect(page.sent()).toEqual([run.steps[0][1]]);
      await page.release();
      const sent = [run.steps[0][1], run.steps[0][1]];
      expect(page.sent()).toEqual(sent);
      for (const [screen, keys] of run.steps.slice(1)) {
        await page.shows(screen);
        sent.push(keys);
        expect(page.sent()).toEqual(sent);
      }
      await page.shows(run.done[0]);
      await page.wait(STEP_MS * 20);
      expect(page.sent()).toEqual(sent);
      expect(page.notices).toEqual([said(run.done[1])]);
    });

    test(`${run.label}: fresh lists and a new status for the agent still open don't stop it`, async () => {
      const page = await phone(run.steps[0][0]);
      run.tap(page);
      await settle();
      const sent = [run.steps[0][1]];
      const statuses = ["blocked", "idle", "working"];
      for (const [screen, keys] of [...run.steps.slice(1), [run.done[0], null] as const]) {
        const status = statuses.shift()!;
        page.terminals = [{ ...other }, { ...terminal, status, title: `atomic ${status}` }];
        page.session.visible();
        await settle();
        expect(page.session.snapshot().terminal).toMatchObject({ pane_id: PANE, status });
        await page.shows(screen);
        if (keys) sent.push(keys);
        expect(page.sent()).toEqual(sent);
      }
      expect(page.notices).toEqual([said(run.done[1])]);
    });
  }
});

describe("Show helpers", () => {
  const ON_SCREEN = said("Atomic's /tasks is on screen. Tap the paused helper to open it.");

  test("sends /tasks as a message to Atomic's empty main prompt", async () => {
    const page = await phone(A.PAUSED_MAIN_SCREEN);
    page.answering.showHelpers();
    await settle();
    expect(page.sent()).toEqual(["text: /tasks"]);
    expect(page.notices).toEqual([ON_SCREEN]);
  });

  test("with /tasks already on screen it says so and types nothing", async () => {
    const page = await phone(A.TASKS_PAUSED_SCREEN);
    page.answering.showHelpers();
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([ON_SCREEN]);
  });

  test("refused: it says why and types nothing", async () => {
    const page = await phone(A.PAUSED_SHOWN_SCREEN);
    page.answering.showHelpers();
    await settle();
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([warned("A helper is on Atomic's screen. Tap Back to main first.")]);
  });

  test("an error from the session, reading or sending, is said", async () => {
    for (const fails of ["readFails", "sendFails"] as const) {
      const page = await phone(A.PAUSED_MAIN_SCREEN);
      page[fails] = busy();
      page.answering.showHelpers();
      await settle();
      expect(page.sent()).toEqual(fails === "sendFails" ? ["text: /tasks"] : []);
      expect(page.notices).toEqual([warned("Show helpers stopped. herdr is busy.")]);
    }
  });

  test("ignored without a word with no Terminal open, or while a message is being sent", async () => {
    const away = await phone(A.PAUSED_MAIN_SCREEN);
    await away.leave();
    away.answering.showHelpers();
    await settle();
    expect(away.sent()).toEqual([]);
    expect(away.notices).toEqual([]);

    const sending = await phone(A.PAUSED_MAIN_SCREEN);
    sending.holding = true;
    sending.session.sendText("carry on");
    sending.answering.showHelpers();
    await settle();
    await sending.release();
    expect(sending.sent()).toEqual(["text: carry on"]);
    expect(sending.notices).toEqual([]);
  });
});
