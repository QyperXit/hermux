import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createMotion } from "../web/motion.js";
import { declarations } from "./support/css";
import { FakeDocument, FakeElement, asPageElement } from "./support/fake-dom";

type Played = { row: string; what: "glow" | "glide" | "fade" | "screen"; from: number; animation: { currentTime: number; playState: string; onfinish?: () => void } };

// The fake DOM has no layout and no animations: a row's place is its data-top.
const played: Played[] = [];
const stubs = {
  getBoundingClientRect(this: FakeElement) {
    const top = Number(this.dataset.top ?? 0);
    return { top, bottom: top + 48, left: 0, right: 390, height: 48 };
  },
  animate(this: FakeElement, [first]: Record<string, unknown>[], options: { duration: number; pseudoElement?: string }) {
    expect(options.duration).toBeLessThan(250);
    const animation = {
      currentTime: 0,
      playState: "running",
      pause: () => void Object.assign(animation, { playState: "paused", currentTime: animation.currentTime + 16 }),
      play: () => void (animation.playState = "running"),
    };
    const what = options.pseudoElement ? "glow" : first.transform ? "glide" : first.clipPath ? "screen" : "fade";
    played.push({ row: this.dataset.move ?? "", what, from: Number(/-?\d+/.exec(String(first.transform))?.[0] ?? 0), animation });
    return animation;
  },
  getAnimations: () => [],
};
const cssBefore = Object.getOwnPropertyDescriptor(globalThis, "CSS");
beforeAll(() => {
  Object.assign(FakeElement.prototype, stubs);
  Object.defineProperty(globalThis, "CSS", { value: { escape: (text: string) => text }, configurable: true });
});
afterAll(() => {
  for (const name of Object.keys(stubs)) Reflect.deleteProperty(FakeElement.prototype, name);
  if (cssBefore) Object.defineProperty(globalThis, "CSS", cssBefore);
  else Reflect.deleteProperty(globalThis, "CSS");
});
beforeEach(() => void (played.length = 0));

const row = (name: string, top: number, asks = false) => `<a href="#/${name}" data-move="${name}" data-top="${top}"${asks ? " data-asks" : ""}>${name}</a>`;

function screen(html: string, { reduced = false } = {}) {
  const doc = new FakeDocument("body");
  doc.root.innerHTML = `<main id="app">${html}</main>`;
  const app = doc.root.children[0];
  let clock = 0;
  const motion = createMotion({ page: asPageElement(app), view: { matchMedia: () => ({ matches: reduced }) as MediaQueryList, innerWidth: 390, innerHeight: 844, scrollY: 0 }, now: () => clock });
  const list = (next: string) => {
    motion.redraw(() => void (app.innerHTML = next));
    motion.drawn();
  };
  motion.drawn();
  return {
    app,
    list,
    motion,
    later: (ms: number) => void (clock += ms),
    go: (opening: boolean, href: string, next: string) => motion.change({ opening, href, draw: () => void (app.innerHTML = next) }),
    over: () => doc.root.querySelector(".leaving"),
    moves: () => played.splice(0).map(({ row: name, what, from }) => (what === "glide" ? `${name} glides ${from}` : `${name} ${what}s`)),
  };
}

describe("a redrawn list", () => {
  test("only a row with a new place glides, from where it was; a new row fades in; one that stayed is still", () => {
    const { list, moves } = screen(row("a", 0) + row("b", 48) + row("c", 96));
    list(row("a", 0) + row("c", 48) + row("b", 96) + row("d", 144));
    expect(moves()).toEqual(["c glides 48", "b glides -48", "d fades"]);
    list(row("a", 0) + row("c", 48) + row("b", 96) + row("d", 144).replace(">d<", ">d, renamed<"));
    expect(moves()).toEqual([]);
  });

  test("an agent that needs you glows once, carried on by a redraw, and again only when it needs you again", () => {
    const { list, moves, later, motion } = screen(row("a", 0, true));
    expect(moves()).toEqual(["a glows"]);
    later(100);
    list(row("a", 0, true));
    expect(played.map(({ what, animation }) => [what, animation.currentTime])).toEqual([["glow", 100]]);
    moves();
    later(300);
    motion.keepGlows(["a"]);
    list(row("a", 0, true));
    expect(moves()).toEqual([]);
    motion.keepGlows([]);
    list(row("a", 0, true));
    expect(moves()).toEqual(["a glows"]);
  });
});

test("a press stops the rows where they are, to the pixel, and they go on once it ends; one that had arrived stays", () => {
  const { list, motion } = screen(row("a", 0) + row("b", 48) + row("c", 96));
  list(row("c", 0) + row("a", 48) + row("b", 96));
  const [moving, , arrived] = played.map(({ animation }) => animation);
  moving.currentTime = 40;
  Object.assign(arrived, { currentTime: 240, playState: "finished" });
  motion.freeze();
  expect([moving.playState, moving.currentTime, arrived.playState]).toEqual(["paused", 40, "finished"]);
  motion.unfreeze();
  expect([moving.playState, moving.currentTime, arrived.playState]).toEqual(["running", 40, "finished"]);
});

describe("another screen", () => {
  const KEY = '<div class="keys"><button class="key">Ctrl C</button></div>';

  test("is open for taps at once, with the one being left drawn over it until it is done, out of reach of taps and screen readers", () => {
    const { app, go, over, moves } = screen(row("a", 0));
    for (const [opening, next] of [[true, KEY], [false, row("a", 48)]] as const) {
      go(opening, "#/a", next);
      expect(app.querySelector(opening ? ".key" : "a")!.isConnected).toBe(true);
      expect(over()!.textContent).toBe(opening ? "a" : "Ctrl C");
      expect([asPageElement(over()!).inert, over()!.getAttribute("aria-hidden"), declarations(".leaving")["pointer-events"]]).toEqual([true, "true", "none"]);
      played.at(-1)!.animation.onfinish!();
      expect(over()).toBeNull();
    }
    expect(moves()).toEqual([" screens", " screens"]);
  });

  test("a key held on the screen being left is out of the page at once, so it can't go on to send", () => {
    const { app, go, over } = screen(KEY);
    const key = app.querySelector(".key")!;
    go(false, "#/a", row("a", 48));
    expect(over()).not.toBeNull();
    expect(key.isConnected).toBe(false);
  });

  test("a second change ends the first", () => {
    const { app, go } = screen(row("a", 0));
    go(true, "#/a", KEY);
    go(false, "#/a", row("a", 0));
    expect(app.parent!.querySelectorAll(".leaving").map((each) => each.textContent)).toEqual(["Ctrl C"]);
  });

  test("with no row for it, or one off the screen, it is just there: a notification, a shared link", () => {
    for (const list of [row("b", 0), row("a", 900), row("a", -48)]) {
      const { go, over, moves, app } = screen(list);
      go(true, "#/a", KEY);
      expect(app.querySelector(".key")).not.toBeNull();
      go(false, "#/a", list);
      expect<unknown>([over(), moves(), app.children.length]).toEqual([null, [], 1]);
    }
  });
});

test("under reduced motion everything is drawn and nothing moves", () => {
  const { list, go, over, moves, app } = screen(row("a", 0, true) + row("b", 48), { reduced: true });
  list(row("b", 0, true) + row("a", 48, true) + row("c", 96));
  go(true, "#/a", "<p>opened</p>");
  expect<unknown>([over(), app.textContent]).toEqual([null, "opened"]);
  go(false, "#/a", row("a", 0, true));
  expect<unknown>([over(), moves()]).toEqual([null, []]);
  expect(declarations(".mark-working .icon").animation).toBe("none");
});
