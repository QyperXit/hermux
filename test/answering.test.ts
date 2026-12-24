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
import { QUESTION_SCREEN } from "./support/atomic-01010";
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
    timers: { ...clock.timers, setInterval: () => 0 },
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
  test("sends the keys to that option and says so, whether Atomic draws its cursor as ❯ or ∀", async () => {
    const cases: [string, string, string][] = [
      [Q.ASK_SCREEN, "keys: down enter", "Sent Blue"],
      [QUESTION_SCREEN, "keys: down enter", "Sent Pitched"],
    ];
    for (const [screen, keys, notice] of cases) {
      const page = await phone(screen);
      page.answering.answerWith(2);
      await settle();
      expect(page.sent()).toEqual([keys]);
      expect(page.notices).toEqual([said(notice)]);
    }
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
          page.atomic = A.FOCUSED_SCREEN;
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
      const sent = [run.steps[0][1]];
      expect(page.sent()).toEqual(sent);
      await page.wait(STEP_MS * 3);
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

const RETURNS = DEPARTURES.filter(([where]) => where.endsWith("and back"));
const [BACK_TO_MAIN, OPEN_QUESTION, HELPER_ROW] = RUNS;
const NOT_FINISHED = expect.stringContaining("didn't finish. Check the screen and try again.");

// Runs it up to its step `last`, whose key is gone, or still on its way.
async function runTo(last: number, { tap, steps }: Run, { inFlight = false } = {}) {
  const page = await phone(steps[0][0]);
  page.holding = inFlight && last === 0;
  tap(page);
  await settle();
  for (let step = 1; step <= last; step++) {
    page.holding = inFlight && step === last;
    await page.shows(steps[step][0]);
  }
  expect(page.sent()).toEqual(steps.slice(0, last + 1).map(([, keys]) => keys));
  page.holding = false;
  return page;
}

async function finish(page: Page, run: Run, from: number) {
  const sent = page.sent();
  for (const [screen, keys] of run.steps.slice(from)) {
    await page.shows(screen);
    sent.push(keys);
    expect(page.sent()).toEqual(sent);
  }
  await page.shows(run.done[0]);
  await page.wait(STEP_MS * 20);
  expect(page.sent()).toEqual(sent);
  expect(page.notices).toEqual([said(run.done[1])]);
}

describe("tapping again after leaving an agent and coming back", () => {
  for (const run of RUNS) {
    run.steps.forEach(([, keys], last) => {
      for (const [where, goAndReturn] of RETURNS) {
        for (const inFlight of [false, true]) {
          test(`${run.label}, step ${last + 1} (${keys}) ${inFlight ? "on its way" : "gone"}, ${where}: not sent again, and the new run finishes once the screen shows it took`, async () => {
            const page = await runTo(last, run, { inFlight });
            await goAndReturn(page);
            run.tap(page);
            await settle();
            await page.release();
            await page.wait(STEP_MS * 3);
            expect(page.sent()).toHaveLength(last + 1);
            expect(page.notices).toEqual([]);
            await finish(page, run, last + 1);
          });
        }
      }

      test(`${run.label}, step ${last + 1} (${keys}): on a screen that never changes it sends nothing and says so; the next tap starts fresh`, async () => {
        const page = await runTo(last, run);
        await page.leave();
        await page.wait(STEP_MS * 100);
        await page.open();
        page.clear();
        run.tap(page);
        await settle();
        for (let step = 0; step < 15; step++) await page.wait(STEP_MS);
        await page.wait(STEP_MS - 1);
        expect(page.notices).toEqual([]);
        await page.wait(1);
        expect(page.sent()).toEqual([]);
        expect(page.notices).toEqual([{ message: NOT_FINISHED, error: true }]);
        page.clear();
        run.tap(page);
        await settle();
        expect(page.sent()).toEqual([keys]);
        await finish(page, run, last + 1);
      });

      test(`${run.label}, step ${last + 1} (${keys}) refused after leaving: not taken as sent`, async () => {
        const page = await runTo(last, run, { inFlight: true });
        await page.leave();
        await page.open();
        page.sendFails = busy();
        await page.release();
        page.sendFails = null;
        page.clear();
        run.tap(page);
        await settle();
        expect(page.sent()).toEqual([keys]);
        await finish(page, run, last + 1);
      });

      test(`${run.label}, step ${last + 1} (${keys}): a read that fails, in the left run or the new one, doesn't forget it`, async () => {
        const page = await runTo(last, run);
        page.holdingReads = true;
        await page.wait(STEP_MS);
        await page.leave();
        page.readFails = busy();
        await page.releaseReads();
        await page.open();
        page.clear();
        run.tap(page);
        await settle();
        expect(page.notices).toEqual([{ message: expect.stringContaining("stopped. herdr is busy."), error: true }]);
        page.readFails = null;
        page.clear();
        run.tap(page);
        await settle();
        expect(page.sent()).toEqual([]);
        await finish(page, run, last + 1);
      });
    });

    test(`${run.label}: left and tapped again more than once, its key still goes once`, async () => {
      const page = await runTo(0, run);
      for (let time = 0; time < 3; time++) {
        await page.leave();
        await page.open();
        run.tap(page);
        await settle();
        await page.wait(STEP_MS);
      }
      expect(page.sent()).toEqual([run.steps[0][1]]);
      await finish(page, run, 1);
    });

    test(`${run.label}: a refused key still on its way when it is tapped again goes once more`, async () => {
      const page = await runTo(0, run, { inFlight: true });
      await page.leave();
      await page.open();
      run.tap(page);
      page.holdingReads = true;
      page.sendFails = busy();
      await page.release();
      page.sendFails = null;
      await page.releaseReads();
      expect(page.sent()).toEqual([run.steps[0][1], run.steps[0][1]]);
      await finish(page, run, 1);
    });

    test(`${run.label}: a run that finished, by its own keys or not, leaves nothing to a later tap`, async () => {
      const page = await runTo(run.steps.length - 1, run);
      await page.leave();
      await page.open();
      run.tap(page);
      await settle();
      await page.shows(run.done[0]);
      expect(page.notices).toEqual([said(run.done[1])]);
      for (let time = 0; time < 2; time++) {
        page.clear();
        await page.leave();
        page.atomic = run.steps[0][0];
        await page.open();
        run.tap(page);
        await settle();
        expect(page.sent()).toEqual([run.steps[0][1]]);
        await finish(page, run, 1);
      }
    });

    test(`${run.label}: a key waiting in one agent doesn't hold back another, and is still remembered after`, async () => {
      const page = await runTo(0, run);
      page.other = run.steps[0][0];
      await page.open(OTHER);
      run.tap(page);
      await settle();
      const sent = [run.steps[0][1], `${OTHER} atomic ${run.steps[0][1]}`];
      expect(page.sent()).toEqual(sent);
      await page.open();
      run.tap(page);
      await settle();
      await page.wait(STEP_MS);
      expect(page.sent()).toEqual(sent);
      await finish(page, run, 1);
    });
  }

  test("another of these taps waits for the old key too, then goes its own way", async () => {
    const cases: [string, Run, number, Run, string, string | null][] = [
      ["↓ for the question, then Back to main", OPEN_QUESTION, 0, BACK_TO_MAIN, A.FOCUSED_SCREEN, "keys: up"],
      ["⏎ for the question, then Back to main", OPEN_QUESTION, 1, BACK_TO_MAIN, A.QUESTION_SCREEN, null],
      ["⏎ for main, then Open the question", BACK_TO_MAIN, 2, OPEN_QUESTION, A.MAIN_AGAIN_SCREEN, null],
      ["⏎ for a helper, then Back to main", HELPER_ROW, 1, BACK_TO_MAIN, A.PAUSED_SHOWN_SCREEN, "keys: down"],
      ["↑ for a helper, then Back to main", HELPER_ROW, 0, BACK_TO_MAIN, A.PAUSED_MAIN_SCREEN, null],
    ];
    for (const [name, first, last, second, took, keys] of cases) {
      const page = await runTo(last, first);
      await page.leave();
      await page.open();
      page.clear();
      second.tap(page);
      await settle();
      await page.wait(STEP_MS * 3);
      expect([name, page.sent(), page.notices]).toEqual([name, [], []]);
      await page.shows(took);
      expect([name, page.sent()]).toEqual([name, keys ? [keys] : []]);
      expect([name, page.notices.length]).toEqual([name, keys ? 0 : 1]);
    }
  });

  test("another helper's row is counted from where the old arrows left the cursor", async () => {
    const scribed = (screen: string) => replaced(replaced(screen, "   ◌ worker", "   ‖ scribe"), "waiting on bash", "paused");
    const down = scribed(TASKS_DOWN_SCREEN);
    const page = await phone(scribed(plainText(A.TASKS_SCREEN)));
    page.answering.openHelper({ name: "scribe", row: 2 });
    await settle();
    expect(page.sent()).toEqual(["keys: down down"]);
    await page.leave();
    await page.open();
    page.answering.openHelper({ name: "worker", row: 1 });
    await settle();
    await page.shows(down);
    expect(page.sent()).toEqual(["keys: down down"]);
    await page.shows(replaced(replaced(down, " ❯ ‖ worker", "   ‖ worker"), "   ‖ scribe", " ❯ ‖ scribe"));
    expect(page.sent()).toEqual(["keys: down down", "keys: up"]);
    await page.shows(down);
    expect(page.sent()).toEqual(["keys: down down", "keys: up", "keys: enter"]);
    expect(page.notices).toEqual([]);
  });

  test("a helper of the same name on another row isn't taken for the one tapped", async () => {
    const page = await phone(replaced(plainText(A.TASKS_PAUSED_SCREEN), "   ● worker", "   ‖ asker"));
    page.answering.openHelper(ASKER);
    await settle();
    await page.leave();
    await page.open();
    page.answering.openHelper({ name: "asker", row: 1 });
    await settle();
    await page.shows(A.PAUSED_SHOWN_SCREEN);
    expect(page.sent()).toEqual(["keys: enter"]);
    expect(page.notices).toEqual([warned("Atomic's /tasks list isn't on screen. Tap Show helpers first.")]);
  });

  test("once the phone has shown the old key took, what is pressed next doesn't hold back a tap", async () => {
    const cases: [string, Run, number, string, string, Run, string][] = [
      ["Esc out of the list", OPEN_QUESTION, 0, A.FOCUSED_SCREEN, A.WAITING_SCREEN, OPEN_QUESTION, "keys: down"],
      ["the question answered", OPEN_QUESTION, 1, A.QUESTION_SCREEN, A.SHOWN_WORKING_SCREEN, BACK_TO_MAIN, "keys: down"],
      ["the list opened again", BACK_TO_MAIN, 2, A.MAIN_AGAIN_SCREEN, A.FOCUSED_SCREEN, OPEN_QUESTION, "keys: enter"],
      ["back down the list", BACK_TO_MAIN, 1, MAIN_FOCUSED_SCREEN, A.SHOWN_FOCUSED_SCREEN, BACK_TO_MAIN, "keys: up"],
    ];
    for (const [name, first, last, took, then, second, keys] of cases) {
      const page = await runTo(last, first);
      await page.leave();
      page.atomic = took;
      await page.open();
      page.answering.sendKey("esc", "Esc");
      page.atomic = then;
      await settle();
      page.clear();
      second.tap(page);
      await settle();
      expect([name, page.sent()]).toEqual([name, [keys]]);
    }
  });

  test("the phone drawing the helper's screen before the new run reads it doesn't lose that it is there", async () => {
    const page = await runTo(1, HELPER_ROW);
    await page.leave();
    await page.open();
    HELPER_ROW.tap(page);
    await settle();
    page.atomic = HELPER_ROW.done[0];
    page.session.visible();
    await settle();
    expect(page.session.snapshot().output.text).toBe(HELPER_ROW.done[0]);
    await page.wait(STEP_MS);
    expect(page.sent()).toHaveLength(2);
    expect(page.notices).toEqual([said(HELPER_ROW.done[1])]);
  });

  test("with the list closed since the arrows went, the same tap starts over", async () => {
    const page = await runTo(1, BACK_TO_MAIN);
    await page.leave();
    page.atomic = A.SHOWN_WORKING_SCREEN;
    await page.open();
    page.clear();
    page.answering.backToMain();
    await settle();
    expect(page.sent()).toEqual(["keys: down"]);
    await finish(page, BACK_TO_MAIN, 1);
  });

  test("a key pressed by hand on the old screen doesn't make the old one go again", async () => {
    const page = await runTo(1, OPEN_QUESTION);
    await page.leave();
    await page.open();
    page.answering.sendKey("tab", "Tab");
    await settle();
    page.clear();
    page.answering.openQuestion();
    await settle();
    await page.wait(STEP_MS * 3);
    expect(page.sent()).toEqual([]);
    await page.shows(A.QUESTION_SCREEN);
    expect(page.sent()).toEqual([]);
    expect(page.notices).toEqual([said("The question is on screen.")]);
  });

  test("an answer still goes at once while an old step key hasn't shown", async () => {
    const page = await runTo(1, OPEN_QUESTION);
    await page.leave();
    await page.open();
    page.clear();
    page.atomic = page.live = Q.ASK_SCREEN;
    page.answering.answerWith(2);
    await settle();
    expect(page.sent()).toEqual(["keys: down enter"]);
    expect(page.notices).toEqual([said("Sent Blue")]);
  });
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
