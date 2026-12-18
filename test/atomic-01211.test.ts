import { describe, expect, test } from "bun:test";
import { latestLine } from "../server/latest-line";
import { readScreen } from "../web/screen.js";
import { agentPanel, shownAgent, stepTowards } from "../web/subagents.js";
import * as A from "./support/atomic-01211";

describe("Atomic 0.12.11: a queued helper's own screen", () => {
  test("Atomic's placeholder for its empty chat is never the Latest line", () => {
    expect(latestLine(A.QUEUED_HELPER_SCREEN)).toBeNull();
  });

  test("nor is the placeholder with a reason after it, as Atomic's source draws it (not seen live)", () => {
    const plain = "Transcript unavailable\u001b[0m";
    expect(A.QUEUED_HELPER_SCREEN).toContain(plain);
    expect(latestLine(A.QUEUED_HELPER_SCREEN.replace(plain, "Transcript unavailable · session not started\u001b[0m"))).toBeNull();
  });

  test("an agent's own sentence that starts with those words is still its Latest line", () => {
    const plain = "Transcript unavailable\u001b[0m";
    expect(latestLine(A.QUEUED_HELPER_SCREEN.replace(plain, "Transcript unavailable for the March meeting, so I used the notes.\u001b[0m"))).toBe("Transcript unavailable for the March meeting, so I used the notes.");
  });

  test("the screen reads as that helper's, and Back to main starts with ↓", () => {
    const screen = readScreen(A.QUEUED_HELPER_SCREEN);
    expect(shownAgent(screen)).toMatchObject({ name: "scribe", task: "Run the shell command: sleep 5; echo two" });
    expect(stepTowards(screen, "main")).toEqual({ keys: ["down"], then: { sent: "down" } });
  });

  test("after that ↓ the focused panel is read, so Back to main goes on to main's row and ⏎", () => {
    const screen = readScreen(A.QUEUED_HELPER_PANEL_SCREEN);
    expect(agentPanel(screen)).toEqual({
      focused: true,
      rows: [
        { cursor: false, nested: false, mark: "◯", name: "main", task: null, state: null },
        { cursor: false, nested: false, mark: "◯", name: "scribe", task: "Run the shell command: sleep 100; echo one", state: "13s · ↓ 6.5k tokens" },
        { cursor: false, nested: true, mark: "⧗", name: "shell", task: "sleep 100; echo one", state: "12s" },
        { cursor: true, nested: false, mark: "○", name: "scribe", task: "Run the shell command: sleep 5; echo two", state: "queued" },
      ],
    });
    expect(stepTowards(screen, "main", { sent: "down" })).toEqual({ keys: ["up", "up", "up"], then: { sent: "moves", from: 3 } });
    const [mainRow, cursorMark] = ["  \u001b[0m\u001b[38;5;242m◯\u001b[0m \u001b[0m\u001b[38;5;242mmain   ", "\u001b[38;2;255;102;0m∀ "];
    expect(A.QUEUED_HELPER_PANEL_SCREEN).toContain(mainRow);
    expect(A.QUEUED_HELPER_PANEL_SCREEN).toContain(cursorMark);
    const onMain = A.QUEUED_HELPER_PANEL_SCREEN.replace(mainRow, `∀ ${mainRow.slice(2)}`).replace(cursorMark, "\u001b[38;2;255;102;0m  ");
    expect(stepTowards(readScreen(onMain), "main", { sent: "moves", from: 3 })).toEqual({ keys: ["enter"], then: { sent: "enter" } });
  });

  test("the focused panel's rows are never the Latest line", () => {
    expect(latestLine(A.QUEUED_HELPER_PANEL_SCREEN)).toBeNull();
  });
});
