import { describe, expect, test } from "bun:test";
import { createAgentModel, drawAgentModel, modelHtml } from "../web/agent-model.js";
import { readScreen } from "../web/screen.js";
import { atRest, footerModel, panelModel, subagentsAtWork, turnClock } from "../web/subagents.js";
import { createHistory, openSessionStore, type AgentModel } from "../server/history";
import type { Herdr } from "../server/herdr";
import { asPageElement, fakePage, settle as flush } from "./support/fake-dom";
import { fakeClock } from "./support/fake-clock";
import { CWD, addEntries, addSession, bumpLastSeq, makeStore, type Entry, type Session } from "./support/session-store";
import * as A from "./support/atomic-0100";
import * as A10 from "./support/atomic-01010";
import * as A11 from "./support/atomic-01211";
import * as A12 from "./support/atomic-0122";

const RULE = "─".repeat(40);
const USAGE = "↑1k • ↓2k • 3.0%/1.0M (auto)";
const screenWith = (footer: string, { words = "Done.", rule = RULE, below = [] as string[] } = {}) => [words, "", ` ∀ Charted for 4s · ↓ 300 tokens`, USAGE, rule, "❯", RULE, footer, ...below].join("\n");
const WORKING = "esc to interrupt · ? keys";
const REST = "anthropic/claude-opus-5-6  medium • ~/x · ? keys";
const OPUS = { id: "anthropic/claude-opus-5-6", level: "medium" };

describe("the model a screen shows", () => {
  const modelOf = (screen: string) => footerModel(readScreen(screen)) ?? panelModel(readScreen(screen));

  test("comes from Atomic's footer in each of its forms, and never from one that hides or cuts it", () => {
    for (const [footer, model] of [
      ["anthropic/claude-opus-5-6  medium • ~/projects/garden (main) · ? keys", OPUS],
      ["anthropic/claude-opus-5-6  medium • ~/projects/p... · /tasks to see subagents · ? keys", OPUS],
      ["claude-opus-5-6  medium • ~/projects/garden · ? keys", { id: "claude-opus-5-6", level: "medium" }],
      ["(anthropic) claude-opus-5-6 high • ~/projects/garden", { id: "claude-opus-5-6", level: "high" }],
      ["local/tiny-model • /srv/garden · ? keys", { id: "local/tiny-model", level: null }],
      [WORKING, null],
      ["anthropic/claude-op... · ↓ 2 agents · 1 needs input · ? keys", null],
      ["anthropic/claude-opus-5-6  med... · /tasks to see subagents · ? keys", null],
      ["no-model • ~/projects/garden · ? keys", null],
    ] as const) expect([footer, modelOf(screenWith(footer))]).toEqual([footer, model]);
    expect(modelOf("The footer read anthropic/claude-opus-5-6  medium • ~/projects/garden")).toBeNull();
  });

  test("a subagent on screen has its own, from Atomic's panel while its footer hides it", () => {
    expect(modelOf(A.SHOWN_WORKING_SCREEN)).toEqual({ id: "anthropic/claude-haiku-5-5", level: "high" });
    expect(modelOf(A11.QUEUED_HELPER_SCREEN)).toBeNull();
    expect(modelOf(A12.QUEUED_RUNNING_PANEL_SCREEN)).toEqual({ id: "anthropic/claude-haiku-5-5", level: "medium" });
  });

  test("two subagents with the name on screen but different models: neither's", () => {
    const shown = (second: string) =>
      screenWith("esc to pause · ↓ 2 agents · ? keys", {
        rule: `${"─".repeat(8)} scribe · Write the notes ─`,
        below: ["", "  ◯ main", "  ● scribe  anthropic/claude-opus-5-6 high  Write the notes  4s", `  ◯ scribe  ${second}  Check the notes  9s`],
      });
    expect(modelOf(shown("anthropic/claude-haiku-5-5 low"))).toBeNull();
    expect(modelOf(shown("anthropic/claude-opus-5-6 high"))).toEqual({ id: "anthropic/claude-opus-5-6", level: "high" });
  });
});

test("a turn is over once Atomic's own rows say so, not while it works or asks you something", () => {
  const working = screenWith(WORKING).replace("Charted for 4s · ↓ 300 tokens", "Charting… (4s · ↓ 300 tokens)");
  for (const [name, screen, rests] of [
    ["at rest", screenWith("anthropic/claude-opus-5-6  medium • ~/x · ? keys"), true],
    ["at rest, its footer cut", screenWith("anthropic/claude-op... · ↓ 2 agents · 1 needs input · ? keys"), true],
    ["at rest, no turn or usage line drawn", ["Done.", "", RULE, "❯", RULE, REST].join("\n"), true],
    ["working", working, false],
    ["working, no room for esc", working.replace(WORKING, "↓ 2 agents · ? keys"), false],
    ["its turn line not drawn yet", working.replace(/ ∀ .*\n/, ""), false],
    ["a question", A10.QUESTION_SCREEN, false],
    ["a typed answer", A10.TYPE_OPEN_SCREEN, false],
    ["a subagent working", A.SHOWN_WORKING_SCREEN, false],
    ["a subagent paused", A.SHOWN_PAUSED_SCREEN, true],
  ] as const) expect([name, atRest(readScreen(screen))]).toEqual([name, rests]);
});

test("the turn's own clock is read in each of its forms", () => {
  for (const [turn, seconds] of [
    ["Charting… (25s)", 25],
    ["Charting… (1m 3s · ↑ 55 tokens)", 63],
    ["Charting… (2h 5m · ↓ 2.9k tokens)", 7500],
    ["Charting…", null],
    ["Charted for 4s · ↓ 300 tokens", null],
  ] as const) expect([turn, turnClock(readScreen(screenWith(WORKING).replace("Charted for 4s · ↓ 300 tokens", turn)))]).toEqual([turn, seconds && seconds * 1000]);
});

describe("a model in words", () => {
  const { root } = fakePage(`<p class="agent-model"></p>`);
  const words = (id: string, level: string | null = "medium") => {
    drawAgentModel(asPageElement(root), { id, level });
    const [seen, heard] = root.querySelector(".agent-model")!.children;
    expect(seen.getAttribute("aria-hidden")).toBe("true");
    return [seen.textContent, heard.textContent];
  };

  test("a Claude name is short; any other is Atomic's own without its provider; a screen reader hears what each part is", () => {
    for (const [id, name] of [
      ["anthropic/claude-opus-5-6", "Opus 5.6"],
      ["claude-fable-5", "Fable 5"],
      ["openrouter/anthropic/claude-sonnet-5-6", "Sonnet 5.6"],
      ["anthropic/claude-opus-4-5-20251101", "claude-opus-4-5-20251101"],
      ["openai/gpt-5.6-codex", "gpt-5.6-codex"],
      ["claude-opus-20251101", "claude-opus-20251101"],
    ]) expect([id, words(id)]).toEqual([id, [`${name} · medium`, `Model ${name}, thinking medium`]]);
    expect(words("local/tiny-model", null)).toEqual(["tiny-model", "Model tiny-model"]);
  });

  test("a hostile name stays text, and with no model the line is gone", () => {
    expect(modelHtml({ id: "x/<img src=x>", level: "<b>" })).not.toMatch(/<img|<b>/);
    drawAgentModel(asPageElement(root), null);
    expect(root.querySelector(".agent-model")!.shown).toBe(false);
  });
});

const HELPER = { rule: `${"─".repeat(8)} scribe · Write the notes ─` };

describe("the open agent's model", () => {
  type Asked = { pane: string; query: { kept?: string; seq?: number | null }; answer: (answer: AgentModel) => void; fail: () => void };
  function opened({ kind = "atomic" } = {}) {
    const clock = fakeClock();
    const asked: Asked[] = [];
    let draws = 0;
    const client = { readModel: (pane: string, query = {}) => new Promise<AgentModel>((resolve, reject) => asked.push({ pane, query, answer: resolve, fail: () => reject(new Error("no answer")) })) };
    const agentModel = createAgentModel({ client, timers: clock.timers, onChange: () => draws++ });
    agentModel.open("w1:p1", kind);
    let screen: ReturnType<typeof readScreen> | null = null;
    const live = (text: string, watching = true) => agentModel.live((screen = readScreen(text)), watching);
    const answer = async (over: Partial<AgentModel> = {}) => {
      asked[asked.length - 1].answer({ shown: null, session: null, seq: null, model: null, age: null, ...over });
      await flush();
    };
    return { agentModel, clock, asked, live, again: (watching = true) => agentModel.live(screen, watching), answer, draws: () => draws, screen: () => screen!, now: () => agentModel.current() };
  }
  const HIGH = { id: "claude-opus-5-6", level: "high" };
  const SAVED = { session: "s1", seq: 7, model: HIGH };

  test("a screen that shows it is enough: the laptop is asked nothing, however often it refreshes", () => {
    const { live, asked, now, clock } = opened();
    for (let turn = 0; turn < 20; turn++) {
      live(screenWith(REST, { words: `Row ${turn}` }));
      clock.advance(2000);
    }
    expect([now(), asked.length]).toEqual([OPUS, 0]);
  });

  test("while the footer hides it the laptop is asked at once, then no more than every 10 s, with the session it matched, and a change shows", async () => {
    const { live, asked, now, clock, answer, draws } = opened();
    live(screenWith(WORKING));
    expect(asked.map(({ query }) => query)).toEqual([{}]);
    await answer(SAVED);
    expect([now(), draws()]).toEqual([HIGH, 1]);
    for (let second = 0; second < 9; second++) {
      live(screenWith(WORKING, { words: `Row ${second}` }));
      clock.advance(1000);
    }
    expect(asked).toHaveLength(1);
    clock.advance(1000);
    expect(asked[1].query).toEqual({ kept: "s1" });
    await answer({ ...SAVED, model: { ...HIGH, level: "low" } });
    expect(now()).toEqual({ ...HIGH, level: "low" });
  });

  test("nothing more is asked while the screen is the same or the page is hidden, even after a failed ask or an answer about another agent", async () => {
    for (const how of ["fails", "another agent", "matched"]) {
      const { agentModel, live, again, asked, clock, answer } = opened();
      live(screenWith(WORKING));
      if (how === "fails") asked[0].fail();
      else await answer(how === "matched" ? SAVED : { ...SAVED, shown: "scribe · Write the notes" });
      await flush();
      for (const watching of [true, false, false, true]) {
        again(watching);
        clock.advance(600_000);
      }
      expect([how, asked.length]).toEqual([how, 1]);
      live(screenWith(WORKING, { words: "More." }));
      expect([how, asked.length]).toEqual([how, 2]);
      live(screenWith(WORKING, { words: "And more." }));
      agentModel.lost();
      clock.advance(600_000);
      await flush();
      expect([how, asked.length]).toEqual([how, 2]);
    }
  });

  test("what the footer showed just before the turn stands: over no match, two, and a session that says otherwise but hasn't changed since", async () => {
    for (const [name, over] of [["no session", {}], ["an older entry", { ...SAVED, age: 60_000 }], ["an undated one", SAVED]] as const) {
      const { live, now, clock, answer } = opened();
      live(screenWith(REST));
      clock.advance(30_000);
      live(screenWith(WORKING));
      expect(now()).toEqual(OPUS);
      await answer(over);
      expect([name, now()]).toEqual([name, OPUS]);
    }
  });

  test("a level changed in the session since the footer was read replaces it, and what the laptop says holds from then on", async () => {
    const { live, now, clock, answer, asked } = opened();
    live(screenWith(REST));
    live(screenWith(WORKING));
    await answer({ ...SAVED, model: OPUS, age: 60_000 });
    clock.advance(10_000);
    live(screenWith(WORKING, { words: "More." }));
    expect(asked[1].query).toEqual({ kept: "s1" });
    await answer({ ...SAVED, age: 3000 });
    expect(now()).toEqual(HIGH);
    clock.advance(10_000);
    live(screenWith(WORKING, { words: "Still more." }));
    await answer({});
    expect(now()).toBeNull();
  });

  test("the session matched is for its own turn: a rest ends it, a question doesn't", async () => {
    const { live, clock, answer, asked } = opened();
    live(screenWith(WORKING));
    await answer(SAVED);
    clock.advance(10_000);
    live(A10.QUESTION_SCREEN);
    expect(asked[1].query).toEqual({ kept: "s1" });
    await answer(SAVED);
    clock.advance(10_000);
    live(screenWith(WORKING));
    expect(asked[2].query).toEqual({ kept: "s1" });
    await answer(SAVED);
    live(screenWith(REST));
    live(screenWith(WORKING));
    expect(asked[3].query).toEqual({});
  });

  test("at rest with the footer cut, a session matched is not asked with again: /new may have come since", async () => {
    const { live, clock, now, answer, asked } = opened();
    const cut = "anthropic/claude-op... · /tasks to see subagents · ? keys";
    live(screenWith(cut));
    await answer(SAVED);
    expect(now()).toEqual(HIGH);
    clock.advance(10_000);
    live(screenWith(cut, { words: "✓ New session started" }));
    expect(asked[1].query).toEqual({});
    await answer({});
    expect(now()).toBeNull();
  });

  test("a break in the watching drops all but the session, which the laptop then checks by herdr's count", async () => {
    const { agentModel, live, again, clock, now, answer, asked } = opened();
    live(screenWith(REST));
    live(screenWith(WORKING));
    await answer({ ...SAVED, model: OPUS });
    agentModel.lost();
    expect(now()).toBeNull();
    clock.advance(600_000);
    expect(asked).toHaveLength(1);
    again();
    expect(asked[1].query).toEqual({ kept: "s1", seq: 7 });
    await answer({ ...SAVED, model: OPUS });
    expect(now()).toEqual(OPUS);
    clock.advance(10_000);
    live(screenWith(WORKING, { words: "More." }));
    expect(asked[2].query).toEqual({ kept: "s1" });
    await answer({ ...SAVED, seq: null });
    agentModel.lost();
    again();
    expect(asked[3].query).toEqual({});
    await answer({});
    expect(now()).toBeNull();
  });

  test("while changes can go unseen, the session matched counts only by herdr's count", async () => {
    const { live, clock, answer, asked } = opened();
    live(screenWith(WORKING));
    await answer(SAVED);
    clock.advance(10_000);
    live(screenWith(WORKING, { words: "More." }), false);
    expect(asked[1].query).toEqual({ kept: "s1", seq: 7 });
  });

  test("a footer read when changes could go unseen, or before a break, says nothing about the next turn", () => {
    for (const how of ["unwatched", "a break"]) {
      const { agentModel, live, again, now } = opened();
      live(screenWith(REST), how !== "unwatched");
      expect(now()).toEqual(OPUS);
      if (how === "a break") agentModel.lost();
      live(screenWith(WORKING));
      expect([how, now()]).toEqual([how, null]);
      // Read again with the page watching, the same screen counts.
      live(screenWith(REST), false);
      again();
      live(screenWith(WORKING));
      expect([how, now()]).toEqual([how, OPUS]);
    }
  });

  test("a subagent coming on screen never shows main's, nor a late answer about main; nor main the subagent's", async () => {
    const { live, asked, now, answer } = opened();
    live(screenWith(REST));
    live(screenWith(WORKING));
    live(screenWith("esc to pause · ? keys", HELPER));
    expect(now()).toBeNull();
    await answer(SAVED);
    expect(now()).toBeNull();
    expect(asked[1].query).toEqual({});
    const own = { id: "claude-haiku-5-5", level: "low" };
    await answer({ shown: "scribe · Write the notes", session: "h1", seq: 7, model: own });
    expect(now()).toEqual(own);
    live(screenWith(WORKING));
    expect([now(), asked[2].query]).toEqual([null, {}]);
  });

  describe("back on main after a subagent, with nothing to match", () => {
    const HAIKU = { id: "claude-haiku-5-5", level: "low" };
    const SCRIBE = { shown: "scribe · Write the notes", session: "h1", seq: 7, model: HAIKU };
    const main = (seconds: number | null, words = "● Bash(ls)") => screenWith(WORKING, { words }).replace("Charted for 4s · ↓ 300 tokens", seconds === null ? "Charting…" : `Charting… (${seconds}s · ↓ 300 tokens)`);
    const busy = "esc to pause · ? keys";
    const visit = screenWith(busy, HELPER).replace("Charted for 4s", "Writing… (9s)").replace(" · ↓ 300 tokens", "");
    // Main read at rest, then 30 s into a turn whose session the laptop matched.
    async function atWork() {
      const page = opened();
      page.live(screenWith(REST));
      page.live(main(0));
      await page.answer({ ...SAVED, model: OPUS });
      page.clock.advance(30_000);
      page.live(main(30, "● Read(a.ts)"));
      await page.answer({ ...SAVED, model: OPUS });
      return page;
    }

    test("its model is up again, and a change of level made meanwhile shows: after a question answered there, and after one that only works", async () => {
      for (const [how, screen] of [["asks", A10.HELPER_QUESTION_SCREEN], ["works", visit]] as const) {
        const { live, clock, now, answer, asked } = await atWork();
        live(screen);
        await answer();
        expect([how, now()]).not.toEqual([how, OPUS]);
        clock.advance(20_000);
        live(main(50));
        expect([how, now(), asked[asked.length - 1].query]).toEqual([how, OPUS, { kept: "s1" }]);
        await answer({ ...SAVED, age: 5000 });
        expect([how, now()]).toEqual([how, HIGH]);
      }
    });

    test("after two subagents in a row it is still main's, and neither's shows as another's", async () => {
      const { live, clock, now, answer, asked } = await atWork();
      live(visit);
      await answer(SCRIBE);
      expect(now()).toEqual(HAIKU);
      clock.advance(10_000);
      live(visit.replace("scribe · Write the notes", "tester · Run the tests"));
      expect([now(), asked[asked.length - 1].query]).toEqual([null, {}]);
      clock.advance(10_000);
      live(main(50));
      expect(now()).toEqual(OPUS);
    });

    test("nothing once its turn may have ended there: another began since, it is at rest, or the page wasn't watching", async () => {
      for (const how of ["another turn", "at rest", "phone locked", "not all seen"]) {
        const { agentModel, live, clock, now, asked } = await atWork();
        live(visit, how !== "not all seen");
        if (how === "phone locked") agentModel.lost();
        clock.advance(20_000);
        if (how === "at rest") live(screenWith("anthropic/claude-op... · /tasks to see subagents · ? keys"));
        live(main(how === "another turn" || how === "at rest" ? 5 : 50));
        expect([how, now(), asked[asked.length - 1].query]).toEqual([how, null, {}]);
      }
    });

    test("it waits for the turn's clock when main shows none yet", async () => {
      const { live, clock, now } = await atWork();
      live(visit);
      clock.advance(20_000);
      live(main(null));
      expect(now()).toBeNull();
      live(visit);
      live(main(50));
      expect(now()).toEqual(OPUS);
    });

    test("a page opened on a subagent never gives main that one's model", async () => {
      const { live, clock, now, answer } = opened();
      live(visit);
      await answer(SCRIBE);
      clock.advance(10_000);
      live(visit.replace("scribe · Write the notes", "tester · Run the tests"));
      live(main(50));
      expect(now()).toBeNull();
    });

    test("Atomic's list of agents, open over a subagent on the way back, shows no one's model and is not main", async () => {
      const { live, clock, now, answer } = await atWork();
      live(visit);
      await answer(SCRIBE);
      clock.advance(20_000);
      live(A.SHOWN_FOCUSED_SCREEN);
      expect(now()).toBeNull();
      live(visit);
      expect(now()).toEqual(HAIKU);
      live(A.SHOWN_FOCUSED_SCREEN);
      live(main(50));
      expect(now()).toEqual(OPUS);
    });
  });

  describe("the subagents main's screen lists without their models", () => {
    const row = (time: string, task = "Write the notes", state = "") => `  ◯ scribe  ${task}  ${state}${time} · ↓ 9.1k tokens`;
    const list = (footer: string, ...rows: string[]) => screenWith(footer, { below: ["", "  ● main", ...rows] });
    const HAIKU = { id: "claude-haiku-5-5", level: "low" };
    const saying = (model: typeof HAIKU | null, task = "Write the notes") => ({ subagents: [{ name: "scribe", task, model }] });
    function listing() {
      const page = opened();
      const shows = () => subagentsAtWork(page.screen())!.helpers.map(page.agentModel.ofHelper);
      return { ...page, shows };
    }

    test("the laptop is asked though main's own is on screen, at once, then every 10 s while the screen changes, and not once none is listed", async () => {
      const { live, asked, clock, answer, shows, now, draws } = listing();
      live(list(REST, row("4s")));
      expect([asked.length, shows()]).toEqual([1, [null]]);
      await answer({ ...SAVED, ...saying(HAIKU) });
      expect([shows(), now(), draws()]).toEqual([[HAIKU], OPUS, 1]);
      for (let second = 5; second < 14; second++) {
        live(list(REST, row(`${second}s`)));
        clock.advance(1000);
      }
      expect([asked.length, shows()]).toEqual([1, [HAIKU]]);
      clock.advance(1000);
      expect(asked).toHaveLength(2);
      await answer(saying(OPUS));
      expect(shows()).toEqual([OPUS]);
      live(list(REST, row("1m 3s")));
      live(screenWith(REST));
      clock.advance(60_000);
      expect(asked).toHaveLength(2);
    });

    test("one the screen shows is the screen's, and is not asked about", () => {
      const { live, asked, shows } = listing();
      live(list(REST, "  ◯ scribe  anthropic/claude-opus-5-6 medium  Write the notes  4s"));
      expect([asked.length, shows()]).toEqual([0, [OPUS]]);
    });

    test("it goes when the laptop is no longer sure, or was asked before the server was restarted", async () => {
      for (const later of [saying(null), { subagents: [] }, {}]) {
        const { live, clock, answer, shows } = listing();
        live(list(REST, row("4s")));
        await answer(saying(HAIKU));
        clock.advance(10_000);
        live(list(REST, row("14s")));
        await answer(later);
        expect(shows()).toEqual([null]);
      }
    });

    test("another of the same name and task never gets the earlier one's, known or still on its way", async () => {
      for (const [how, after] of [
        ["took its place", [row("2s")]],
        ["finished", ["  ● scribe  Write the notes  done · 1m", row("0s")]],
        ["at work beside it", [row("1m 5s"), row("1m 5s")]],
        ["queued beside it", [row("1m 5s"), "  ○ scribe  Write the notes  queued"]],
        ["after a look at main alone", null],
      ] as const) {
        for (const late of [false, true]) {
          const { live, answer, shows } = listing();
          live(list(REST, row("1m 4s")));
          if (!late) await answer(saying(HAIKU));
          if (!after) live(screenWith(REST));
          live(list(REST, ...(after ?? [row("1m 9s")])));
          if (late) await answer(saying(HAIKU));
          expect([how, late, shows().filter(Boolean)]).toEqual([how, late, []]);
        }
      }
    });

    test("one that goes, or comes under another name, leaves the others' as they are; one that comes under theirs may be any of them until the laptop says", async () => {
      const { live, answer, shows } = listing();
      live(list(REST, row("1m 4s"), row("9s", "Check the notes")));
      await answer(saying(HAIKU));
      live(list(REST, "  ◯ tester  Read the notes  0s", row("1m 5s"), "  ● scribe  Check the notes  done · 10s"));
      expect(shows()).toEqual([null, HAIKU]);
      live(list(REST, "  ◯ tester  Read the notes  1s", row("0s", "Read the notes"), row("1m 6s")));
      expect(shows()).toEqual([null, null, null]);
    });

    test("one more of a name coming into view leaves that name without models until the laptop says: it can be one started since", async () => {
      const { live, answer, shows, clock } = listing();
      const both = { subagents: [{ name: "scribe", task: "Write the notes", model: HAIKU }, { name: "scribe", task: "Check the notes", model: OPUS }] };
      live(list(REST, row("1m 4s"), "  +1 more"));
      await answer(both);
      expect(shows()).toEqual([HAIKU]);
      live(list(REST, row("1m 5s"), row("1m 9s", "Check the notes")));
      expect(shows()).toEqual([null, null]);
      clock.advance(10_000);
      await answer(both);
      expect(shows()).toEqual([HAIKU, OPUS]);
    });

    test("a long task cut anew as its time takes more room, or not at all, keeps its model; two that then look alike have none", async () => {
      const { live, answer, shows } = listing();
      const [chart, export_] = ["Check the weekly chart against the export", "Check the weekly export against the chart"];
      live(list(REST, row("9s", "Check the weekly chart ag…"), row("9s", "Check the weekly export a…")));
      await answer({ subagents: [{ name: "scribe", task: chart, model: HAIKU }, { name: "scribe", task: export_, model: OPUS }] });
      for (const [one, other] of [["Check the weekly chart...", "Check the weekly export..."], [chart, export_]]) {
        live(list(REST, row("10s", one), row("10s", other)));
        expect(shows()).toEqual([HAIKU, OPUS]);
      }
      live(list(REST, row("1m", "Check the wee..."), row("1m", "Check the wee...")));
      expect(shows()).toEqual([null, null]);
    });

    test("a look at a subagent, another agent, or a break in the watching drops them, and a late answer about them", async () => {
      for (const how of ["a subagent", "another agent", "a break"]) {
        for (const late of [false, true]) {
          const { agentModel, live, again, answer, shows, asked } = listing();
          live(list(REST, row("4s")));
          const [first] = asked;
          if (!late) await answer(saying(HAIKU));
          if (how === "a subagent") live(screenWith("esc to pause · ? keys", HELPER));
          else if (how === "a break") agentModel.lost();
          else agentModel.leave();
          if (how === "another agent") agentModel.open("w1:p2", "atomic");
          if (how === "a break") again();
          else live(list(REST, row("9s")));
          if (late) first.answer({ shown: null, session: null, seq: null, model: null, age: null, ...saying(HAIKU) });
          await flush();
          expect([how, late, shows()]).toEqual([how, late, [null]]);
        }
      }
    });
  });

  test("a later subagent with the same name and task never gets the earlier one's model", async () => {
    const shown = "scribe · Write the notes";
    const own = { shown, session: "h1", seq: 7, model: { id: "claude-haiku-5-5", level: "low" } };
    const busy = "esc to pause · ? keys";
    for (const [how, between, rows] of [
      ["after a look at main", WORKING, []],
      ["after it finished", null, []],
      ["both at work", null, ["", "  ◯ main", "  ● scribe  Write the notes  4s", "  ◯ scribe  Write the notes  9s"]],
    ] as const) {
      const { live, asked, clock, answer } = opened();
      live(screenWith(busy, { ...HELPER, below: [...rows] }));
      await answer(own);
      if (between) live(screenWith(between));
      if (how === "after it finished") live(screenWith("no-model • ~/x · ? keys", HELPER));
      clock.advance(10_000);
      live(screenWith(busy, { ...HELPER, words: "● Read(notes.md)", below: [...rows] }));
      expect([how, asked[asked.length - 1].query]).toEqual([how, {}]);
    }
  });

  test("an answer that comes once the screen shows it again is dropped", async () => {
    const { live, now, answer } = opened();
    live(screenWith(WORKING));
    live(screenWith(REST));
    await answer({ ...SAVED, model: { id: "claude-haiku-5-5", level: "low" } });
    expect(now()).toEqual(OPUS);
  });

  test("a screen read before the laptop said whose it is counts once it has", async () => {
    const { agentModel, live, asked, now } = opened();
    agentModel.leave();
    live(screenWith(WORKING));
    expect(asked).toEqual([]);
    agentModel.open("w1:p2", "atomic");
    expect(asked.map(({ pane }) => pane)).toEqual(["w1:p2"]);
    agentModel.open("w1:p2", "atomic");
    expect(asked).toHaveLength(1);
    agentModel.leave();
    live(screenWith(REST));
    agentModel.open("w1:p3", "atomic");
    expect(now()).toEqual(OPUS);
  });

  test("a Shell or another kind of agent is never asked about; leaving drops the model, the timer and a late answer", async () => {
    for (const kind of ["shell", "claude"]) {
      const { live, asked, now } = opened({ kind });
      live(screenWith(WORKING));
      live(screenWith(REST));
      expect([kind, asked.length, now()]).toEqual([kind, 0, null]);
    }
    const { agentModel, live, asked, now, clock, answer } = opened();
    live(screenWith(WORKING));
    agentModel.leave();
    await answer(SAVED);
    live(screenWith(WORKING));
    clock.advance(60_000);
    expect([now(), asked.length]).toEqual([null, 1]);
    agentModel.open("w1:p2", "atomic");
    expect([asked[1].pane, asked[1].query]).toEqual(["w1:p2", {}]);
  });
});

// The page and the laptop's real reading of a made-up store, over what a person does on the laptop.
describe("the model shown is right for this turn, or not shown", () => {
  const model = (modelId: string): Entry => ({ type: "model_change", provider: "anthropic", modelId });
  const level = (thinkingLevel: string, timestamp?: string): Entry => ({ type: "thinking_level_change", thinkingLevel, ...(timestamp && { timestamp }) });
  const said = (text: string): Entry => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });
  const WORDS = "The weekly chart now groups by session start.";
  const FIRST: Session = { id: "first", entries: [model("claude-opus-5-6"), level("medium"), said(WORDS)] };
  const SECOND = [model("claude-sonnet-5-6"), level("low")];
  const SONNET = { id: "anthropic/claude-sonnet-5-6", level: "low" };
  const working = (words: string) => screenWith(WORKING, { words }).replace("Charted for 4s", "Charting… (4s)").replace("(4s) · ↓ 300 tokens", "(4s · ↓ 300 tokens)");
  const TOOLS = "● Bash(ls)\n   ⎿  many rows";

  function laptop(sessions: Session[], options: Parameters<typeof makeStore>[1] = {}) {
    const store = makeStore(sessions, options);
    const pane = { text: "", agent: { agent: "atomic", pane_id: "w1:p1", agent_status: "working", cwd: CWD, state_change_seq: 5 } };
    const herdr = { get: async () => pane.agent, read: async () => pane.text } as unknown as Herdr;
    const history = createHistory({ herdr, openStore: () => openSessionStore(store) });
    const clock = fakeClock();
    const page = createAgentModel({ client: { readModel: (id, query) => history.model(id, { kept: query?.kept, seq: query?.seq ?? undefined }) }, timers: clock.timers, onChange: () => {} });
    page.open("w1:p1", "atomic");
    return {
      store,
      pane,
      page,
      async shows(text: string) {
        clock.advance(10_000);
        pane.text = text;
        page.live(readScreen(text), true);
        await flush();
        await flush();
        return page.current();
      },
    };
  }

  test("/new and another model while the phone was locked: nothing of the session before, whatever is still on screen", async () => {
    const { store, pane, page, shows } = laptop([FIRST]);
    expect(await shows(working(WORDS))).toEqual({ id: "claude-opus-5-6", level: "medium" });
    page.lost();
    addSession(store, { id: "second", entries: SECOND });
    pane.agent.state_change_seq = 8;
    for (const words of ["✓ New session started\n\n ● Bash(ls)", TOOLS, "● Read(a.ts)"]) expect(await shows(working(words))).toBeNull();
  });

  test("the phone locked and unlocked in one silent turn: the model is back", async () => {
    const { page, shows } = laptop([FIRST]);
    await shows(working(WORDS));
    page.lost();
    expect(await shows(working(TOOLS))).toEqual({ id: "claude-opus-5-6", level: "medium" });
  });

  test("another session opened between turns, by /new or /resume, with no words of it to match: what the footer showed for it", async () => {
    for (const at of ["✓ New session started", "Resumed session\n\n ok."]) {
      const { store, shows } = laptop([FIRST]);
      await shows(working(WORDS));
      await shows(screenWith(REST, { words: WORDS }));
      addSession(store, { id: "second", entries: [...SECOND, said("ok.")] });
      await shows(screenWith("anthropic/claude-sonnet-5-6  low • ~/x · ? keys", { words: at }));
      for (const words of ["❯ a long prompt that fills the screen", TOOLS]) expect([at, await shows(working(words))]).toEqual([at, SONNET]);
    }
  });

  test("a fork given its own model, its parent's words still on screen: its own, or nothing to a page that hasn't seen its footer", async () => {
    const parent: Session = { id: "parent", entries: [model("claude-opus-5-6"), level("high"), said("ok"), said(WORDS)] };
    const fork: Session = { id: "fork", firstSeq: 5, entries: SECOND };
    const forked = () => laptop([parent, fork], { segments: [{ session: "fork", source: "parent", from: 1, to: 4, base: 0 }] });
    expect(await forked().shows(working(WORDS))).toBeNull();
    const { shows } = forked();
    await shows(screenWith("anthropic/claude-sonnet-5-6  low • ~/x · ? keys", { words: WORDS }));
    expect(await shows(working(WORDS))).toEqual(SONNET);
  });

  test("a subagent listed on a narrow pane has its own, and one started later in its place under its name never has the old one", async () => {
    const helper = (childId: string, state = "running"): Entry => ({ type: "custom", customType: "subagent-child", data: { childId, owner: { sessionId: "first" }, agent: "scribe", title: "Write the notes", state, childSessionId: childId, launchModel: "anthropic/any" } });
    const { store, pane, page, shows } = laptop([{ ...FIRST, entries: [...FIRST.entries, helper("h1")] }, { id: "h1", internal: 1, entries: [model("claude-haiku-5-5"), level("low")] }]);
    const listed = async (time: string) => {
      const text = screenWith(REST, { words: WORDS, below: ["", "  ● main", `  ◯ scribe  Write the notes  ${time} · ↓ 9.1k tokens`] });
      await shows(text);
      return subagentsAtWork(readScreen(pane.text))!.helpers.map(page.ofHelper);
    };
    expect(await listed("4s")).toEqual([{ id: "claude-haiku-5-5", level: "low" }]);
    addEntries(store, "first", 5, [helper("h1", "terminal"), helper("h2")]);
    bumpLastSeq(store, "first", 6);
    expect(await listed("1s")).toEqual([null]);
    addSession(store, { id: "h2", internal: 1, entries: SECOND });
    expect(await listed("11s")).toEqual([{ id: "claude-sonnet-5-6", level: "low" }]);
  });

  test("a level changed in the middle of a long silent turn shows", async () => {
    const { store, shows } = laptop([FIRST]);
    await shows(screenWith(REST, { words: WORDS }));
    expect(await shows(working(WORDS))).toEqual(OPUS);
    expect(await shows(working(TOOLS))).toEqual(OPUS);
    addEntries(store, "first", 4, [level("high", new Date(Date.now()).toISOString())]);
    bumpLastSeq(store, "first", 4);
    expect(await shows(working("● Read(a.ts)"))).toEqual({ id: "claude-opus-5-6", level: "high" });
  });
});
