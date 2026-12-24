import { describe, expect, test } from "bun:test";
import { readScreen } from "../web/screen.js";
import { createSubagentList, drawSubagentLine, lineHtml, listHtml } from "../web/subagent-line.js";
import { subagentsAtWork } from "../web/subagents.js";
import { asPageElement, fakePage, type FakeElement } from "./support/fake-dom";
import { declarations } from "./support/css";
import * as A from "./support/atomic-0100";
import * as A11 from "./support/atomic-01211";
import * as A12 from "./support/atomic-0122";

const RULE = "─".repeat(120);
const atWork = (footer: string, ...rows: string[]) => ["Working on it.", "", " ∀ Charting… (1m 20s · ↓ 2.9k tokens)", "↑1k • ↓2k • 3.0%/1.0M (auto)", RULE, "❯", RULE, footer, "", "  ● main", ...rows].join("\n");
const OPUS = "anthropic/claude-opus-5-6 high";
const running = (name: string, time = "14s") => `  ◯ ${name}  ${OPUS}  Check the ${name} notes  ${time} · ↓ 9.1k tokens`;

function page() {
  const { root, doc } = fakePage(`${lineHtml()}<div class="output-wrap">${listHtml()}<div class="output" tabindex="0"><button class="copy-key">copy</button></div></div><div class="controls"><form class="composer"><textarea id="message"></textarea></form></div>`);
  const list = createSubagentList({ page: () => asPageElement(root) });
  list.attach();
  const draw = (screen: string | null) => drawSubagentLine(asPageElement(root), screen === null ? null : subagentsAtWork(readScreen(screen)), list);
  const line = root.querySelector(".subagent-line")!;
  const box = root.querySelector(".subagent-list")!;
  const cell = (row: FakeElement, name: string) => {
    const found = row.querySelector(`.subagent-${name}`);
    return found?.shown ? found.textContent : null;
  };
  return {
    doc,
    root,
    list,
    draw,
    line,
    box,
    words: () => (line.shown ? line.querySelector(".subagent-line-words")!.textContent : null),
    mark: () => line.querySelector(".mark")!.getAttribute("class"),
    rows: () => box.querySelectorAll(".subagent-row").map((row) => [row.querySelector(".mark")!.getAttribute("class")!.replace("mark mark-", ""), ...["name", "state", "task"].map((name) => cell(row, name)), row.querySelector(".model-words")?.shown ? row.querySelector(".model-words")!.textContent : null]),
    more: () => (box.querySelector(".subagent-more")?.shown ? box.querySelector(".subagent-more")!.textContent : null),
    open: () => [box.shown, line.getAttribute("aria-expanded")],
    tap: (target: FakeElement) => target.dispatch("click"),
  };
}

describe("the line says what main's subagents are doing", () => {
  test("one that needs you before any at work, then the paused, then the queued; finished ones and shells never count", () => {
    const { draw, words, mark } = page();
    const footer = "esc to interrupt · ? keys";
    const paused = "  ‖ scribe  Write the notes  paused · 18s";
    const queued = "  ○ scribe  Write more notes  queued";
    for (const [screen, says, shape] of [
      [atWork(footer, running("reviewer")), "1 subagent working", "working"],
      [atWork(footer, running("reviewer"), running("tester"), paused, queued), "2 subagents working", "working"],
      [atWork(footer, running("reviewer"), "  ◆ asker  Which roof?  needs input · 9s"), "asker needs you", "blocked"],
      [atWork(footer, "  ◆ tiler  Which tile?  needs input · 4s", "  ◆ asker  Which roof?  needs input · 9s"), "2 subagents need you", "blocked"],
      [atWork(footer, "  ◌ tiler  Lay the tiles  waiting on bash · 1m"), "1 subagent working", "working"],
      [atWork(footer, "  ◯ tiler  Lay the tiles  running · 2 queued"), "1 subagent working", "working"],
      [atWork(footer, queued, paused), "1 subagent paused", "paused"],
      [atWork(footer, queued, queued), "2 subagents queued", "idle"],
      [atWork(footer, "  ● tiler  Lay the tiles  done · 40s", "  ✗ asker  Which roof?  failed · 2s", "  ⧗ shell  sleep 20  4s"), null, ""],
      [atWork(footer), null, ""],
      [A.WAITING_SCREEN, "asker needs you", "blocked"],
      [A.FOCUSED_FOUR_SCREEN, "asker needs you", "blocked"],
      [A.NARROW_WAITING_SCREEN, "asker needs you", "blocked"],
      [A12.PAUSED_QUEUED_PANEL_SCREEN, "1 subagent paused", "paused"],
      [A12.QUEUED_RUNNING_PANEL_SCREEN, "1 subagent working", "working"],
      [A12.ALL_QUEUED_PANEL_SCREEN, "3 subagents queued", "idle"],
      [A.MAIN_AGAIN_SCREEN, null, ""],
      [A.TASKS_SCREEN, null, ""],
    ] as const) {
      draw(screen);
      expect([screen.slice(-300), words(), says === null ? "" : mark()]).toEqual([screen.slice(-300), says, says === null ? "" : `mark mark-${shape}`]);
    }
  });

  test("rows out of view: Atomic's own count settles it, and without one it says no more than is certain", () => {
    const { draw, words, tap, line, more, box } = page();
    const four = ["reviewer", "tester", "tiler", "scribe"].map((name) => running(name));
    draw(atWork("esc to interrupt · ↓ 6 agents · ? keys", ...four, "  +2 more"));
    expect(words()).toBe("At least 4 subagents working");
    tap(line);
    expect(more()).toBe("2 more out of view on the laptop");
    draw(atWork("esc to interrupt · ↓ 5 agents · ? keys", ...four, "  +1 more"));
    expect(more()).toBe("1 more out of view on the laptop");
    draw(atWork("esc to interrupt · ? keys", ...four, "  +2 more"));
    expect([words(), more()]).toEqual(["At least 4 subagents working", "More out of view on the laptop"]);
    // What is out of view is one of the four's own shells.
    draw(atWork("esc to interrupt · ↓ 4 agents · ? keys", ...four, "  +1 more"));
    expect([words(), more()]).toEqual(["4 subagents working", null]);
    draw(atWork("esc to interrupt · ↓ 5 agents · 1 needs input · ? keys", ...four, "  +1 more"));
    expect(words()).toBe("A subagent needs you");
    expect(box.shown).toBe(true);
  });

  test("a row whose state it can't read is not counted as working", () => {
    const { draw, words } = page();
    draw(atWork("esc to interrupt · ? keys", running("tester"), "  ◯ scribe  Write the notes"));
    expect(words()).toBe("At least 1 subagent working");
    draw(atWork("esc to interrupt · ? keys", "  ◯ scribe"));
    expect(words()).toBeNull();
  });

  test("while a subagent is on Atomic's screen there is no line: the strip says it", () => {
    const { draw, words } = page();
    for (const screen of [A.SHOWN_WORKING_SCREEN, A.SHOWN_PAUSED_SCREEN, A.QUESTION_SCREEN, A11.QUEUED_HELPER_SCREEN]) {
      draw(A.WAITING_SCREEN);
      draw(screen);
      expect(words()).toBeNull();
    }
  });
});

describe("its list", () => {
  const SCREEN = atWork("esc to interrupt · ↓ 4 agents · ? keys", running("reviewer", "2h 5m"), "  ◆ asker  anthropic/claude-haiku-5-5 low  Which roof?  needs input · 9s", "  ◌ tiler  Lay the tiles  waiting on bash · 1m", "  ○ scribe  Write the notes  queued");

  test("a tap opens it with each one's shape, name, state, time, task and model, and none of it can be tapped", () => {
    const { draw, tap, line, rows, open, box } = page();
    draw(SCREEN);
    expect(open()).toEqual([false, "false"]);
    tap(line);
    expect(open()).toEqual([true, "true"]);
    expect(rows()).toEqual([
      ["working", "reviewer", "Working · 2h 5m", "Check the reviewer notes", "Opus 5.6 · high"],
      ["blocked", "asker", "Needs you · 9s", "Which roof?", "Haiku 5.5 · low"],
      ["working", "tiler", "Waiting on bash · 1m", "Lay the tiles", null],
      ["idle", "scribe", "Queued", "Write the notes", null],
    ]);
    expect(box.querySelectorAll("button, a, [tabindex]")).toEqual([]);
  });

  test("a refresh changes it in place: it stays open, keeps its rows and how far it is scrolled, and restarts no pulse", () => {
    const { draw, tap, line, box, rows, open } = page();
    draw(SCREEN);
    tap(line);
    const [first] = box.querySelectorAll(".subagent-row");
    const mark = first.querySelector(".mark");
    box.scrollTop = 40;
    draw(SCREEN.replace("2h 5m", "2h 6m"));
    expect([open()[0], rows()[0][2], box.scrollTop]).toEqual([true, "Working · 2h 6m", 40]);
    expect(box.querySelectorAll(".subagent-row")[0]).toBe(first);
    expect(first.querySelector(".mark")).toBe(mark);
    draw(atWork("esc to interrupt · ? keys", running("tester")));
    expect(rows().map((row) => row[1])).toEqual(["tester"]);
  });

  test("a second tap, a tap outside, Escape anywhere on the screen, or nothing left to list closes it; a tap on the list doesn't", () => {
    const { draw, tap, line, box, root, open, list, doc } = page();
    const closes = (how: () => void) => {
      draw(SCREEN);
      tap(line);
      expect(open()).toEqual([true, "true"]);
      how();
      expect(open()).toEqual([false, "false"]);
    };
    closes(() => tap(line));
    closes(() => tap(root.querySelector(".copy-key")!));
    expect(box.getAttribute("tabindex")).toBe("-1");
    for (const from of [".subagent-line", ".subagent-list", ".output", "#message"]) closes(() => root.querySelector(from)!.dispatch("keydown", { key: "Escape" }));
    closes(() => draw(A.MAIN_AGAIN_SCREEN));
    closes(() => draw(A.SHOWN_WORKING_SCREEN));
    closes(() => draw(null));
    closes(() => list.close());
    draw(SCREEN);
    tap(line);
    tap(box.querySelector(".subagent-row")!);
    expect(open()[0]).toBe(true);
    // The focus was on the line, which goes.
    line.focus();
    draw(A.MAIN_AGAIN_SCREEN);
    expect(doc.activeElement).toBe(root.querySelector(".output"));
  });

  test("a long state leaves the name its room and wraps", () => {
    expect(declarations(".subagent-row")["grid-template-columns"]).toEndWith("minmax(0, 1fr) fit-content(60%)");
    expect(declarations(".subagent-state")).toMatchObject({ "overflow-wrap": "anywhere" });
  });

  test("a hostile name, task or model stays text", () => {
    const { draw, tap, line, root } = page();
    draw(atWork("esc to interrupt · ? keys", `  ◆ <img/src=x>  x/<b>m</b> <i>  <img src=x onerror="alert(1)">  needs input · 9s`));
    tap(line);
    expect(root.querySelectorAll("img, b, i")).toEqual([]);
  });
});
