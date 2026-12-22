import { describe, expect, test } from "bun:test";
import { controlsScreen } from "./support/controls";
import * as A from "./support/atomic-0100";
import * as A10 from "./support/atomic-01010";
import * as A26 from "./support/atomic-01026";

describe("the controls beside the subagent card", () => {
  test("the saved commands and the attach menu stay open across redraws while the card leaves the message box shown", () => {
    const { draw, shown, click } = controlsScreen();
    draw("blocked", A.WAITING_SCREEN);
    expect([shown(".question-card"), shown(".composer")]).toEqual([true, true]);
    click(".slash");
    expect(shown(".saved")).toBe(true);
    for (let redraw = 0; redraw < 3; redraw++) draw("blocked", A.WAITING_SCREEN);
    expect(shown(".saved")).toBe(true);
    click(".attach");
    expect(shown(".clip-menu")).toBe(true);
    for (let redraw = 0; redraw < 3; redraw++) draw("blocked", A.WAITING_SCREEN);
    expect(shown(".clip-menu")).toBe(true);
  });

  const ownMenuState = (root: ReturnType<typeof controlsScreen>["root"]) => ({
    saved: [!root.querySelector(".saved")!.hidden, root.querySelector(".slash")!.getAttribute("aria-expanded")],
    clip: [!root.querySelector(".clip-menu")!.hidden, root.querySelector(".attach")!.getAttribute("aria-expanded")],
  });

  test("they close when the message box hides (a question on screen, or a block with no card) and stay closed when it is back", () => {
    for (const [status, screen] of [
      ["working", A.QUESTION_SCREEN],
      ["blocked", A.MAIN_AGAIN_SCREEN],
    ]) {
      const { draw, click, root } = controlsScreen();
      draw("blocked", A.WAITING_SCREEN);
      click(".slash");
      expect(ownMenuState(root).saved).toEqual([true, "true"]);
      draw(status, screen);
      expect(ownMenuState(root).saved).toEqual([false, "false"]);
      draw("blocked", A.WAITING_SCREEN);
      expect(ownMenuState(root).saved).toEqual([false, "false"]);
      click(".attach");
      expect(ownMenuState(root).clip).toEqual([true, "true"]);
      draw(status, screen);
      expect(ownMenuState(root).clip).toEqual([false, "false"]);
      draw("blocked", A.WAITING_SCREEN);
      expect(ownMenuState(root).clip).toEqual([false, "false"]);
    }
  });

  test("/ hides and its popover closes when a question's typing field opens, so a saved command can't go as the answer", () => {
    for (const typing of [A.TYPE_FOCUSED_SCREEN, A.TYPE_TYPED_SCREEN]) {
      const { draw, click, root, shown } = controlsScreen();
      draw("working", A.MAIN_AGAIN_SCREEN);
      click(".slash");
      expect(ownMenuState(root).saved).toEqual([true, "true"]);
      draw("working", typing);
      expect([shown(".composer"), shown(".slash"), shown(".attach")]).toEqual([true, false, true]);
      expect(ownMenuState(root).saved).toEqual([false, "false"]);
    }
  });

  test("the attach menu opens over a typed answer, stays open across redraws, and closes with the field or under a panel", () => {
    for (const [status, closing] of [
      ["working", A.QUESTION_SCREEN],
      ["blocked", A.MAIN_AGAIN_SCREEN],
      ["idle", A26.USAGE_SCREEN],
    ]) {
      const { draw, click, root, shown } = controlsScreen();
      draw("working", A.TYPE_FOCUSED_SCREEN);
      click(".attach");
      expect(ownMenuState(root).clip).toEqual([true, "true"]);
      for (const typing of [A.TYPE_FOCUSED_SCREEN, A.TYPE_TYPED_SCREEN, A.TYPE_FOCUSED_SCREEN]) draw("working", typing);
      expect(ownMenuState(root).clip).toEqual([true, "true"]);
      draw(status, closing);
      expect([shown(".composer"), shown(".attach"), shown(".slash")]).toEqual([false, false, false]);
      expect(ownMenuState(root).clip).toEqual([false, "false"]);
      draw("working", A.TYPE_FOCUSED_SCREEN);
      expect(ownMenuState(root).clip).toEqual([false, "false"]);
    }
  });

  test("the strip, the card and the box's label follow the screen", () => {
    const { draw, shown, root } = controlsScreen();
    draw("blocked", A.QUESTION_SCREEN);
    expect([shown(".subagent-strip"), shown(".question-card"), shown(".composer")]).toEqual([true, false, false]);
    draw("done", A.NARROW_DONE_SCREEN);
    expect(root.querySelector("#message")!.getAttribute("placeholder")).toBe("Message @asker");
    draw("done", A.MAIN_AGAIN_SCREEN);
    expect(shown(".subagent-strip")).toBe(false);
    expect(root.querySelector("#message")!.getAttribute("placeholder")).toBe("Message garden");
  });
});

describe("the message box on Atomic 0.10.10, its cursor ∀", () => {
  test("shows as \"Your answer\" while a question's typing or chat field is open, and hides on any other question", () => {
    for (const [status, screen] of [
      ["blocked", A10.TYPE_OPEN_SCREEN],
      ["blocked", A10.TYPE_PASTED_SCREEN],
      ["blocked", A10.CHAT_OPEN_SCREEN],
      ["blocked", A10.CHAT_PASTED_SCREEN],
      ["working", A10.HELPER_CHAT_OPEN_SCREEN],
    ]) {
      const { draw, shown, root } = controlsScreen();
      draw(status, screen);
      expect([shown(".composer"), root.querySelector("#message")!.getAttribute("placeholder")]).toEqual([true, "Your answer"]);
    }
    for (const [status, screen] of [
      ["blocked", A10.QUESTION_SCREEN],
      ["blocked", A10.DESCRIBED_QUESTION_SCREEN],
      ["blocked", A10.TRUST_SCREEN],
      ["working", A10.HELPER_QUESTION_SCREEN],
    ]) {
      const { draw, shown } = controlsScreen();
      draw(status, screen);
      expect(shown(".composer")).toBe(false);
    }
  });

  test("after \"Chat about this\" is sent empty (herdr done) it is the ordinary message box", () => {
    const { draw, shown, root } = controlsScreen();
    draw("done", A10.CHAT_SENT_EMPTY_SCREEN);
    expect([shown(".composer"), root.querySelector("#message")!.getAttribute("placeholder")]).toEqual([true, "Message garden"]);
  });
});
