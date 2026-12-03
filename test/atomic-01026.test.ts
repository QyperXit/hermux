import { describe, expect, test } from "bun:test";
import { latestLine, readLook } from "../server/latest-line";
import { answerKeys } from "../web/agent-question.js";
import { errorMessage } from "../web/api.js";
import { createAttachment } from "../web/attach.js";
import { composerHtml } from "../web/composer.js";
import { drawTerminalControls } from "../web/controls.js";
import { memoryStorage } from "../web/home.js";
import { createKeyBar } from "../web/key-bar.js";
import { attachPausedCard } from "../web/paused-card.js";
import { attachQuestionCard } from "../web/question-card.js";
import { readerParts } from "../web/reader.js";
import { readScreen } from "../web/screen.js";
import { stripHtml } from "../web/subagent-strip.js";
import { mayHidePaused, pausedHelpers, promptCovered, promptState, stepToTask, taskRows, waitingSubagent } from "../web/subagents.js";
import * as A from "./support/atomic-01026";
import * as A10 from "./support/atomic-01010";
import * as A100 from "./support/atomic-0100";
import * as Q from "./support/atomic-0990-question";
import { declarations } from "./support/css";
import { asPageElement, fakePage } from "./support/fake-dom";
import { fakeClock } from "./support/key-bar";

const questionOf = (text: string) => readScreen(text).question;
const optionsOf = (text: string) => questionOf(text)?.options.map(({ number, label, description }) => `${number} ${label}${description ? ` | ${description}` : ""}`);

describe("a paused helper after `atomic -c` on Atomic 0.10.26", () => {
  test("main's chrome starts at the usage line, with no turn line: main is at rest, so the store may confirm the paused helper", () => {
    const screen = readScreen(A.RESTARTED_PAUSED_SCREEN);
    expect(promptState(screen)).toBe("empty");
    expect(mayHidePaused(screen)).toBe(true);
    expect(readLook(A.RESTARTED_PAUSED_SCREEN)).toMatchObject({ waiting: false, paused: null, unlisted: true });
  });

  test("its /tasks counts the paused helper as the only one working: Paused, and its row is a key", () => {
    const screen = readScreen(A.RESTARTED_TASKS_SCREEN);
    expect(taskRows(screen)!.map((row) => `${row.cursor ? "∀" : " "} ${row.mark} ${row.name} · ${row.state}`)).toEqual(["∀ ‖ scribe · paused · 0s"]);
    expect(pausedHelpers(screen)).toEqual({ names: ["scribe"] });
    expect(readLook(A.RESTARTED_TASKS_SCREEN).paused).toEqual({ names: ["scribe"] });
    expect(stepToTask(screen, { name: "scribe", row: 0 })).toEqual({ keys: ["enter"], then: { sent: "enter" } });
    expect(readerParts(A.RESTARTED_TASKS_SCREEN).join("")).toContain('<button class="task-open is-cursor" type="button" data-task="0" data-task-name="scribe">');
  });

  test("every other guard holds: a busy footer, no prompt on screen, a waiting helper or a question keep it Working", () => {
    const busy = A.RESTARTED_PAUSED_SCREEN.replace("anthropic/claude-haiku-5-5  medium", "esc to interrupt · anthropic/claude-haiku-5-5  medium");
    expect(mayHidePaused(readScreen(busy))).toBe(false);
    expect(mayHidePaused(readScreen(A.USAGE_SCREEN))).toBe(false);
    expect(mayHidePaused(readScreen(A.HELPER_CARD_SCREEN))).toBe(false);
    expect(mayHidePaused(readScreen(A.HEADING_NO_CLOCK_SCREEN))).toBe(false);
  });
});

describe("a panel in the prompt box's place on Atomic 0.10.26", () => {
  test("/usage, /model, /settings and /resume cover the prompt", () => {
    for (const screen of [A.USAGE_SCREEN, A.MODEL_SCREEN, A.SETTINGS_SCREEN, A.RESUME_SCREEN]) {
      expect(promptState(readScreen(screen))).toBeNull();
      expect(promptCovered(readScreen(screen))).toBe(true);
    }
  });

  test("the Latest line stays the agent's words, not the panel", () => {
    expect(latestLine(A.USAGE_SCREEN)).toBe("The scribe finished, but it returned only 3 numbered paragraphs, not 60, and it is far short of 6000 words. I haven't re-run it.");
  });

  test("nowhere else: the prompt on screen (with Atomic's completions under it), a question, /tasks, a helper, an older Atomic", () => {
    const screens = [
      A.USAGE_CLOSED_SCREEN,
      A.COMMAND_TYPED_SCREEN,
      A.RESTARTED_PAUSED_SCREEN,
      A.RESTARTED_TASKS_SCREEN,
      A.HELPER_CARD_SCREEN,
      A.HEADING_NO_CLOCK_SCREEN,
      A.PREVIEW_NOTES_SCREEN,
      A10.TRUST_SCREEN,
      A10.TYPE_OPEN_SCREEN,
      A10.HELPER_QUESTION_SCREEN,
      A10.TASKS_PAUSED_SCREEN,
      A10.PAUSED_MAIN_SCREEN,
      A100.QUESTION_SCREEN,
      A100.TASKS_SCREEN,
      A100.PAUSED_SHOWN_SCREEN,
      Q.ASK_SCREEN,
      Q.TRUST_SCREEN,
    ];
    for (const [i, screen] of screens.entries()) expect([i, promptCovered(readScreen(screen))]).toEqual([i, false]);
    expect(promptState(readScreen(A.COMMAND_TYPED_SCREEN))).toBe("draft");
  });
});

function controlsScreen() {
  const { root } = fakePage(`${stripHtml()}<div class="output" tabindex="0"></div><div class="controls">${composerHtml()}<p class="notice"></p></div>`);
  const page = asPageElement(root);
  const keyBar = createKeyBar({ storage: memoryStorage(), timers: fakeClock().timers });
  keyBar.attach(page, { sendKey: () => {}, sendText: () => {}, announce: () => {} });
  const attachment = createAttachment({
    client: { isSample: false, uploadImage: async () => ({ path: "", name: "", size: 0 }) } as unknown as Parameters<typeof createAttachment>[0]["client"],
    previews: { create: () => "blob:x", revoke: () => {} },
    prepare: async (file) => ({ blob: file, name: file.name }),
  });
  attachment.attach(page);
  attachQuestionCard(page, async () => {});
  attachPausedCard(page, async () => {});
  const terminal = (status: string, kind = "atomic") => ({ pane_id: "w8:p1", kind, status, cwd: "/home/you/pier", title: null, tab: { id: "w8:t1", label: "pier", number: 1 }, workspace: { id: "w8", label: "pier" } });
  const draw = (status: string, screen: string, kind?: string) => drawTerminalControls(page, { terminal: terminal(status, kind), sending: false, screen: readScreen(screen) }, { keyBar, attachment });
  const shown = (selector: string) => root.querySelector(selector)!.shown;
  return { root, draw, shown };
}

describe("no prompt on screen: the message box hides and says why", () => {
  const LINE = "Atomic's prompt isn't on screen: a panel is open in its place, and a message would go into it. Esc on the key row closes the panel.";

  test("with /usage open the box, / and the clip hide, and a quiet line names Esc", () => {
    const { root, draw, shown } = controlsScreen();
    draw("done", A.USAGE_SCREEN);
    expect([shown(".composer"), shown(".prompt-note"), shown(".blocked-note")]).toEqual([false, true, false]);
    expect(root.querySelector(".prompt-note")!.textContent).toBe(LINE);
    for (const screen of [A.MODEL_SCREEN, A.SETTINGS_SCREEN, A.RESUME_SCREEN]) {
      draw("done", screen);
      expect([shown(".composer"), shown(".prompt-note")]).toEqual([false, true]);
    }
    draw("done", A.USAGE_CLOSED_SCREEN);
    expect([shown(".composer"), shown(".prompt-note")]).toEqual([true, false]);
  });

  test("the line is 13/20 Legend Grey", () => {
    expect(declarations(".prompt-note")).toMatchObject({ "font-size": "var(--text-s)", "line-height": "var(--leading-output)", color: "var(--ink-soft)" });
  });

  test("nowhere else: the prompt on screen, a draft with completions, a shell, a question's typing field", () => {
    const { draw, shown } = controlsScreen();
    for (const screen of [A.USAGE_CLOSED_SCREEN, A.COMMAND_TYPED_SCREEN, A.RESTARTED_PAUSED_SCREEN, A10.PAUSED_MAIN_SCREEN]) {
      draw("done", screen);
      expect([shown(".composer"), shown(".prompt-note")]).toEqual([true, false]);
    }
    draw("idle", A.USAGE_SCREEN, "shell");
    expect([shown(".composer"), shown(".prompt-note")]).toEqual([true, false]);
    draw("blocked", A10.TYPE_OPEN_SCREEN);
    expect([shown(".composer"), shown(".prompt-note"), shown(".attach")]).toEqual([true, false, false]);
    draw("blocked", A10.QUESTION_SCREEN);
    expect([shown(".composer"), shown(".prompt-note"), shown(".blocked-note")]).toEqual([false, false, true]);
  });

  test("the server's refusal is explained in the same words", () => {
    expect(errorMessage("prompt_not_on_screen", "")).toBe("Atomic's prompt isn't on screen, so nothing was sent. Esc on the key row closes the panel in its place.");
  });
});

describe("small readings on Atomic 0.10.26", () => {
  test("a helper's question has no \"(ctrl+o to expand)\"", () => {
    expect(waitingSubagent(readScreen(A.HELPER_CARD_SCREEN))?.question).toBe("Which colour should the gate be?");
    expect(latestLine(A.HELPER_CARD_SCREEN)).toBe("asker needs you: Which colour should the gate be?");
  });

  test("the loading row is Atomic's turn line, never the Latest line", () => {
    for (const screen of [A.LOADING_SCREEN, A.LOADING_SHORT_SCREEN]) {
      const { rows, chromeStart } = readScreen(screen);
      expect(rows[chromeStart].text.trim()).toMatch(/^∀ (?:Loading|Forking) session/);
      expect(latestLine(screen)).not.toMatch(/session/);
    }
  });

  test("a wrapped start-up warning in a narrow pane is banner, not the Latest line", () => {
    expect(latestLine(A.NARROW_WARNING_SCREEN)).toBeNull();
  });

  test("a \"Notes:\" row beside a preview is never part of an answer", () => {
    expect(optionsOf(A.PREVIEW_NOTES_SCREEN)).toEqual(["1 Fixed | Does not open.", "2 Hinged | Opens outward.", "3 Sliding | Slides sideways.", "4 Chat about this"]);
    expect(optionsOf(A.PREVIEW_NOTE_TYPED_SCREEN)).toEqual(["1 Fixed | Does not open.", "2 Hinged | Opens outward.", "3 Sliding | Slides sideways.", "4 Chat about this"]);
    expect(questionOf(A.PREVIEW_NOTE_TYPED_SCREEN)!.after).toEqual(["Notes: north wall"]);
    expect(answerKeys(questionOf(A.PREVIEW_NOTE_TYPED_SCREEN), 3)).toEqual(["down", "enter"]);
  });

  test("a question's heading with no clock yet is its heading", () => {
    const screen = readScreen(A.HEADING_NO_CLOCK_SCREEN);
    expect(screen.rows[screen.question!.heading!].text.trim()).toBe("∀ Questions · Size · Roof · Extras");
    expect(screen.prose.map((paragraph) => paragraph.runs.map((run) => run.text).join("").trim())).not.toContain("∀ Questions · Size · Roof · Extras");
  });
});
