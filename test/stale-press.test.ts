import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { memoryStorage } from "../web/home.js";
import { terminalHref } from "../web/routes.js";
import { createPressGuard } from "../web/stale-press.js";
import * as A from "./support/atomic-0100";
import { QUEUED_RUNNING_PANEL_SCREEN } from "./support/atomic-0122";
import { declarations } from "./support/css";
import { FakeSource } from "./support/event-source";
import { fakeClock } from "./support/fake-clock";
import { FakeDocument, FakeElement, FakeEvent, type FakeEventInit } from "./support/fake-dom";
import { FOOTER } from "./support/screens";

type PageEventInit = Omit<FakeEventInit, "pointerId"> & { pointerId?: number | null; pointerType?: string; clientY?: number };

class PageEvent extends FakeEvent {
  stopped = false;
  pointerType: string;
  clientY: number;
  constructor(type: string, { pointerId, pointerType = "touch", clientY = 0, ...init }: PageEventInit = {}) {
    super(type, init);
    this.pointerType = pointerType;
    this.clientY = clientY;
    if (pointerId !== undefined) Object.assign(this, { pointerId });
  }
  stopPropagation() {
    this.stopped = true;
  }
}

type PageListener = (event: PageEvent) => void;

// A window: its capture listeners hear an event before the element it is on.
function fakeWindow() {
  const listeners: { type: string; run: PageListener; capture: boolean }[] = [];
  const hear = (event: PageEvent, inCapture: boolean) => {
    for (const { type, run, capture } of [...listeners]) if (type === event.type && capture === inCapture) run(event);
  };
  return {
    addEventListener(type: string, run: PageListener, options?: boolean | { capture?: boolean }) {
      listeners.push({ type, run, capture: typeof options === "boolean" ? options : Boolean(options?.capture) });
    },
    removeEventListener(type: string, run: PageListener) {
      const at = listeners.findIndex((listener) => listener.type === type && listener.run === run);
      if (at >= 0) listeners.splice(at, 1);
    },
    fire(type: string, init?: PageEventInit, target?: FakeElement) {
      const event = new PageEvent(type, init);
      event.target = target ?? null;
      hear(event, true);
      if (event.stopped) return event;
      target?.dispatchEvent(event);
      hear(event, false);
      return event;
    },
  };
}

// Chromium's clicks: a touch or mouse click carries its press's pointerId; a
// key's, a script's or a screen reader's carries -1.
const PRESSLESS: { from: string; init: PageEventInit }[] = [
  { from: "the keyboard", init: { pointerId: -1, detail: 0 } },
  { from: "a screen reader", init: { pointerId: -1, detail: 1 } },
  { from: "a browser that names no pointer", init: { pointerId: null, detail: 1 } },
  { from: "a keyboard that reuses the pointer's id", init: { pointerId: 1, detail: 0 } },
];

// What Chromium sends as a contextmenu. The keyboard's has the mouse's id, and
// only its button tells it from a right-click.
const TOUCH_LONG_PRESS: PageEventInit = { pointerId: 2, pointerType: "touch", button: -1, detail: 0 };
const RIGHT_CLICK: PageEventInit = { pointerId: 1, pointerType: "mouse", button: 2, detail: 0 };
const MENU_KEY: PageEventInit = { pointerId: 1, pointerType: "mouse", button: -1, detail: 0 };

describe("the guard", () => {
  function guarded() {
    const page = fakeWindow();
    const guard = createPressGuard(page as unknown as Window);
    const reaches = (type: string, init: PageEventInit) => {
      const event = page.fire(type, init);
      expect(event.stopped).toBe(event.defaultPrevented);
      return !event.stopped;
    };
    return {
      guard,
      down: (pointerId = 1) => expect(reaches("pointerdown", { pointerId })).toBe(true),
      up: (pointerId = 1) => expect(reaches("pointerup", { pointerId })).toBe(true),
      cancel: (pointerId = 1) => expect(reaches("pointercancel", { pointerId })).toBe(true),
      click: (init: PageEventInit = {}) => reaches("click", { pointerId: 1, detail: 1, ...init }),
      longPress: (pointerId = 1) => reaches("contextmenu", { ...TOUCH_LONG_PRESS, pointerId }),
      contextMenu: (init: PageEventInit) => reaches("contextmenu", init),
    };
  }

  test("a tap that begins and ends on one screen reaches it", () => {
    const { guard, down, up, click } = guarded();
    for (let taps = 0; taps < 3; taps++) {
      down();
      up();
      expect(click()).toBe(true);
      guard.screenChanged();
    }
  });

  test("the click of a press from an earlier screen is swallowed, however many screens ago", () => {
    for (const screens of [1, 2, 5]) {
      const { guard, down, up, click } = guarded();
      down();
      for (let at = 0; at < screens; at++) guard.screenChanged();
      up();
      expect(click()).toBe(false);
    }
  });

  test("a screen that changes between the lift and its click still swallows it", () => {
    const { guard, down, up, click } = guarded();
    down();
    up();
    guard.screenChanged();
    expect(click()).toBe(false);
  });

  test("the first tap on the new screen works, straight after a stale click or a stale press with none, with the same pointer or a new one", () => {
    for (const clicked of [true, false]) {
      for (const pointerId of [1, 2]) {
        const { guard, down, up, click } = guarded();
        down();
        guard.screenChanged();
        up();
        if (clicked) expect(click()).toBe(false);
        down(pointerId);
        up(pointerId);
        expect(click({ pointerId })).toBe(true);
      }
    }
  });

  test("a click with no press is never swallowed: before any press, with a stale finger still down, and after one that clicked, lifted without a click or was cancelled", () => {
    for (const { from, init } of PRESSLESS) {
      const { guard, down, up, cancel, click } = guarded();
      const works = (when: string) => expect({ from, when, reached: click(init) }).toEqual({ from, when, reached: true });
      works("before any press");
      down();
      guard.screenChanged();
      works("with the stale finger down");
      up();
      works("after it lifted");
      expect(click()).toBe(false);
      works("after its click");
      down();
      guard.screenChanged();
      cancel();
      works("after a cancelled press");
    }
  });

  test("a cancelled press leaves nothing behind for a later click with its id", () => {
    const { guard, down, cancel, click } = guarded();
    down();
    guard.screenChanged();
    cancel();
    expect(click()).toBe(true);
  });

  test("a click uses up its press, so a later click with its id counts as one with no press", () => {
    for (const stale of [false, true]) {
      const { guard, down, up, click } = guarded();
      down();
      if (stale) guard.screenChanged();
      up();
      expect(click()).toBe(!stale);
      guard.screenChanged();
      expect(click()).toBe(true);
    }
  });

  test("two fingers: each click answers for its own press, whichever lifts first", () => {
    for (const staleFirst of [true, false]) {
      const { guard, down, up, click } = guarded();
      down(2);
      guard.screenChanged();
      down(3);
      const lift = (pointerId: number) => {
        up(pointerId);
        return click({ pointerId });
      };
      const [first, second] = staleFirst ? [2, 3] : [3, 2];
      expect({ [first]: lift(first), [second]: lift(second) }).toEqual({ 2: false, 3: true });
    }
  });

  test("a genuine tap leaves the stale finger stale, for its click and its long press", () => {
    const { guard, down, up, click, longPress } = guarded();
    down(2);
    guard.screenChanged();
    for (const pointerId of [3, 4]) {
      down(pointerId);
      up(pointerId);
      expect(click({ pointerId })).toBe(true);
    }
    expect(longPress(2)).toBe(false);
    up(2);
    expect(click({ pointerId: 2 })).toBe(false);
  });

  test("a long press opens its menu on the screen it began on and nowhere else; the menu key, with no press, always works", () => {
    const { guard, down, up, click, longPress, contextMenu } = guarded();
    down();
    expect(longPress()).toBe(true);
    up();
    down();
    guard.screenChanged();
    expect(contextMenu(MENU_KEY)).toBe(true);
    expect(longPress()).toBe(false);
    expect(click()).toBe(false);
    down();
    expect(longPress()).toBe(true);
  });

  test("after a right-click, which ends with no click, the menu key works on every later screen", () => {
    const { guard, down, up, contextMenu } = guarded();
    down(1);
    expect(contextMenu(RIGHT_CLICK)).toBe(true);
    up(1);
    for (let screens = 0; screens < 3; screens++) {
      guard.screenChanged();
      expect(contextMenu(MENU_KEY)).toBe(true);
    }
    down(1);
    expect(contextMenu(RIGHT_CLICK)).toBe(true);
  });

  test("a mouse button held across a screen change is dropped, click or context menu, and the menu key pressed meanwhile doesn't free it", () => {
    const { guard, down, up, click, contextMenu } = guarded();
    down(1);
    guard.screenChanged();
    expect(contextMenu(MENU_KEY)).toBe(true);
    expect(contextMenu(RIGHT_CLICK)).toBe(false);
    up(1);
    expect(click()).toBe(false);
  });
});

describe("the guard, when part of a screen that stays open changes places", () => {
  const LINE = 64;
  const TEXT = 112;
  const KEYS = 700;
  // The text runs from TEXT to KEYS, a 64px row for each of `rows`.
  function screen() {
    const page = fakeWindow();
    const clock = { now: 1000 };
    const doc = new FakeDocument();
    doc.root.innerHTML = `<button id="line"></button><button id="key"></button>${[1, 2, 3, 4].map((n) => `<button id="answer${n}"><span></span></button>`).join("")}<p id="words"></p>`;
    const by = (id: string) => doc.root.querySelector(`#${id}`)!;
    let textTop = TEXT;
    const at = (y: number) => (y >= KEYS ? by("key") : y < textTop ? (y >= LINE ? by("line") : null) : (doc.root.querySelector(`#answer${Math.floor((y - textTop) / 64) + 1}`) ?? by("words")));
    const guard = createPressGuard(page as unknown as Window, { now: () => clock.now, at: (_, y) => at(y) as unknown as Element });
    const lands = (y: number, pointerId: number) => {
      const target = at(y);
      return page.fire("click", { pointerId, detail: 1 }, target ?? undefined).stopped ? "nothing" : (target?.id ?? "nothing");
    };
    return {
      clock,
      down: (y: number, pointerId = 1) => void page.fire("pointerdown", { pointerId, clientY: y }, at(y) ?? undefined),
      lift: (y: number, pointerId = 1) => lands(y, pointerId),
      tap(y: number, pointerId = 2) {
        page.fire("pointerdown", { pointerId, clientY: y }, at(y) ?? undefined);
        return lands(y, pointerId);
      },
      // The line goes: the text takes its place, or stays put with more of it to see.
      lineGoes(moves: boolean) {
        if (moves) textTop = LINE;
        guard.partChanged({ top: LINE, bottom: TEXT, textBottom: KEYS, shift: moves ? LINE - TEXT : 0 });
      },
    };
  }

  test("a tap on a key, Send or the message box is never dropped: held through it, or straight after it", () => {
    for (const moves of [true, false]) {
      const { down, lift, tap, lineGoes } = screen();
      down(KEYS + 10);
      lineGoes(moves);
      expect([lift(KEYS + 10), tap(KEYS), tap(KEYS + 90)]).toEqual(["key", "key", "key"]);
    }
  });

  test("a tap on an answer is dropped only where another answer was under the finger, and only for a moment", () => {
    // Answer 1 was at 112 to 176 and is now at 64 to 128, answer 2 at 128 to 192, and so on.
    for (const [y, now] of [[120, "answer1"], [140, "nothing"], [180, "answer2"], [200, "nothing"], [246, "answer3"], [650, "words"]] as const) {
      const { down, lift, tap, lineGoes, clock } = screen();
      down(y);
      lineGoes(true);
      expect([y, lift(y), tap(y)]).toEqual([y, now, now]);
      clock.now += 300;
      expect(tap(y)).not.toBe("nothing");
    }
    const { down, lift, tap, lineGoes } = screen();
    down(200);
    lineGoes(false);
    expect([lift(200), tap(200), tap(400)]).toEqual(["answer2", "answer2", "words"]);
  });

  test("where the line was, a finger meant for it does nothing to what came there", () => {
    const { down, lift, tap, lineGoes, clock } = screen();
    down(90);
    lineGoes(true);
    expect([lift(90), tap(90)]).toEqual(["nothing", "nothing"]);
    clock.now += 300;
    expect(tap(90)).toBe("answer1");
  });
});

const START = "w3:p1";
const PATHS = "w1:p1";
const QUESTION = "w1:p2";
const HELPERS = "w2:p1";
const SHOWN = "w2:p2";
const PDF = "/tmp/a/report.pdf";
const PICTURE = "/tmp/a/chart.png";
const HOME = "#/";
const ALL = "#/all";

const OUTPUTS: Record<string, string> = {
  [START]: `Ready.${FOOTER}`,
  [PATHS]: `The report is ${PDF} and the chart is ${PICTURE} now.${FOOTER}`,
  [QUESTION]: A.MAIN_QUESTION_SCREEN,
  [HELPERS]: A.TASKS_PAUSED_SCREEN,
  [SHOWN]: A.SHOWN_WORKING_SCREEN,
};

const BAR_PX = 64;
const LINE_PX = 48;
const STRIP_PX = 57;
const OUTPUT_BOTTOM = 700;

const globalNames = ["document", "window", "navigator", "location", "history", "localStorage", "EventSource", "fetch", "setInterval", "requestAnimationFrame", "Element", "HTMLElement", "HTMLMetaElement", "CSS", "Notification", "PushManager"] as const;

// The whole page: web/app.js run on the fake DOM, with a laptop that answers at once.
async function openPage() {
  const saved = globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const doc = new FakeDocument("body");
  const index = await Bun.file(`${import.meta.dir}/../web/index.html`).text();
  const metas = [...index.matchAll(/<meta name="(?:theme-color|color-scheme)"[^>]*>/g)].join("");
  doc.root.innerHTML = metas + index.slice(index.indexOf("<main"), index.indexOf("<noscript"));
  const window = fakeWindow();
  const documentEvents = fakeWindow();
  const visualViewport = Object.assign(fakeWindow(), { height: 915, scale: 1 });
  const clock = fakeClock();
  const storage = memoryStorage();
  const did: string[] = [];
  const refusals = new Map<string, string>();
  const statuses: Record<string, string> = {};
  const intervals: (() => void)[] = [];
  const motion = { reduced: true };
  const laptopModel: { now: { id: string; level: string } | null; subagents: unknown[] } = { now: { id: "claude-opus-5-6", level: "medium" }, subagents: [] };
  const under: { element: FakeElement | null } = { element: null };
  const permission = { permission: "default", requestPermission: async () => (permission.permission = "denied") };
  const sources: FakeSource[] = [];

  const entries: { hash: string; state: unknown }[] = [{ hash: terminalHref(START), state: null }];
  const entry = () => entries[entries.length - 1];
  const moveTo = (change: () => void) => {
    const before = entry().hash;
    change();
    if (entry().hash !== before) window.fire("hashchange");
  };
  const go = (hash: string) => moveTo(() => void (entry().hash === hash || entries.push({ hash, state: null })));
  const back = () =>
    moveTo(() => {
      entries.pop();
      window.fire("popstate");
    });

  const terminals = () =>
    Object.keys(OUTPUTS).map((pane_id, at) => {
      const workspace = pane_id.split(":")[0];
      return { pane_id, kind: "atomic", status: statuses[pane_id] ?? "idle", workspace: { id: workspace, label: workspace }, tab: { id: pane_id.replace(":p", ":t"), label: pane_id, number: at }, cwd: `/home/you/${workspace}`, title: "atomic", state_change_seq: 10 + at };
    });
  const answer = (path: string) => {
    if (path.startsWith("api/agents"))
      return { agents: terminals().map(({ kind, status, workspace, title, ...rest }) => ({ ...rest, agent: kind, agent_status: status, workspace_id: workspace.id, terminal_title_stripped: title })) };
    if (path === "api/terminals") return { terminals: terminals() };
    const workspace = /^api\/workspaces\/(.+)\/terminals$/.exec(path)?.[1];
    if (workspace) return { workspace: { id: workspace, label: workspace }, terminals: terminals().filter((terminal) => terminal.workspace.id === workspace) };
    const output = /^api\/terminals\/(.+)\/output$/.exec(path)?.[1];
    if (output) return { text: OUTPUTS[decodeURIComponent(output)] };
    if (path.startsWith("api/files/info")) return { name: "report.pdf", size: 1200, modified: 0, kind: "application/pdf" };
    if (path === "api/uploads") return { path: PICTURE, name: "chart.png", size: 1200 };
    if (path.includes("/history")) return { history: null, reason: "unavailable" };
    if (path.endsWith("/model")) return { shown: null, session: "s", seq: 1, model: laptopModel.now, age: 0, subagents: laptopModel.subagents };
    return {};
  };

  const stubs: Record<(typeof globalNames)[number], unknown> = {
    document: Object.assign(doc, {
      body: doc.root,
      documentElement: new FakeElement("html", doc),
      visibilityState: "visible",
      elementFromPoint: () => under.element,
      querySelector: (selector: string) => doc.root.querySelector(selector),
      querySelectorAll: (selector: string) => doc.root.querySelectorAll(selector),
      addEventListener: documentEvents.addEventListener,
      removeEventListener: documentEvents.removeEventListener,
    }),
    window: Object.assign(window, { visualViewport, innerWidth: 412, setTimeout: clock.timers.setTimeout, clearTimeout: clock.timers.clearTimeout, requestAnimationFrame: clock.timers.requestAnimationFrame, matchMedia: () => ({ matches: motion.reduced }), scrollY: 0, scrollTo: (_: number, top: number) => void Object.assign(window, { scrollY: top }) }),
    navigator: { serviceWorker: { getRegistration: async () => undefined, register: async () => {} }, clipboard: { writeText: async (text: string) => void did.push(`copied ${text}`) } },
    location: {
      search: "",
      get hash() {
        return entry().hash;
      },
    },
    history: {
      get state() {
        return entry().state;
      },
      pushState: (state: unknown) => void entries.push({ hash: entry().hash, state }),
      replaceState: (_: unknown, __: string, hash: string) => void (entry().hash = hash),
      back,
    },
    localStorage: storage,
    EventSource: class {
      constructor(path: string) {
        const source = new FakeSource(path);
        sources.push(source);
        return source;
      }
    },
    fetch: async (path: string, init: RequestInit = {}) => {
      if (init.method === "POST" && !path.endsWith("/watch")) did.push(`${decodeURIComponent(path)} ${init.body}`);
      if (path.startsWith("api/files") || path.startsWith("api/pictures")) did.push(decodeURIComponent(path));
      const refused = refusals.get(decodeURIComponent(path));
      if (refused) return Response.json({ error: { code: "herdr_failed", message: refused } }, { status: 502 });
      return Response.json(answer(path));
    },
    setInterval: (run: () => void) => intervals.push(run),
    requestAnimationFrame: clock.timers.requestAnimationFrame,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLMetaElement: FakeElement,
    CSS: { escape: (text: string) => text },
    Notification: permission,
    PushManager: class {},
  };
  for (const name of globalNames) Object.defineProperty(globalThis, name, { value: stubs[name], configurable: true, writable: true });
  // The only places told here are a list's rows, 48px each, and that of an agent
  // that needs you, the first 400px of the page; and a Terminal's bar, output
  // and list of subagents, the output under the subagent line or the strip.
  Object.assign(FakeElement.prototype, {
    getBoundingClientRect(this: FakeElement) {
      const top = -(window as unknown as Window).scrollY;
      if (this.hasAttribute("data-asks")) return { top, bottom: top + 400 };
      const shown = (selector: string) => doc.root.querySelector(selector)?.shown;
      const outputTop = BAR_PX + (shown(".subagent-line") ? LINE_PX : 0) + (shown(".subagent-strip") ? STRIP_PX : 0);
      if (this.matches(".bar")) return { top: 0, bottom: BAR_PX };
      if (this.matches(".output")) return { top: outputTop, bottom: OUTPUT_BOTTOM };
      if (this.matches(".subagent-list")) return { top: outputTop, bottom: outputTop + this.children.length * 60 };
      const at = this.hasAttribute("data-move") ? doc.root.querySelectorAll("[data-move]").indexOf(this) * 48 : 0;
      return { top: at, bottom: at };
    },
    getAnimations: () => [],
  });
  await import("../web/app.js");

  const flush = async () => {
    // Not settle(): its setTimeout(0) waits a whole millisecond, thousands of times over.
    for (let turn = 0; turn < 4; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const letRunsGiveUp = async () => {
    for (let step = 0; step < 16; step++) {
      clock.advance(150);
      await flush();
    }
  };
  const find = (selector: string) => {
    const found = doc.root.querySelectorAll(selector).find((element) => element.shown);
    if (!found) throw new Error(`Nothing shown matches ${selector}`);
    return found;
  };
  const down = (target: FakeElement, pointerId = 2, clientY = 0) => void window.fire("pointerdown", { pointerId, detail: 0, clientY }, target);
  // A click and what the browser itself does with one nobody prevented.
  const click = (target: FakeElement, init: PageEventInit) => {
    const event = window.fire("click", init, target);
    if (event.defaultPrevented) return;
    const href = target.closest("a[href]")?.getAttribute("href");
    if (href?.startsWith("#")) go(href);
    if (target.closest('[type="submit"]')) window.fire("submit", {}, target.closest("form")!);
  };
  const lift = (target: FakeElement, pointerId = 2) => {
    window.fire("pointerup", { pointerId, detail: 0 }, target);
    click(target, { pointerId, detail: 1 });
  };
  return {
    doc,
    under,
    clock,
    did,
    refusals,
    laptopModel,
    motion,
    permission,
    find,
    flush,
    go,
    back,
    down,
    lift,
    fire: (type: string, init?: PageEventInit) => void window.fire(type, init),
    async becomes(visibilityState: "hidden" | "visible") {
      Object.assign(doc, { visibilityState });
      documentEvents.fire("visibilitychange");
      await flush();
    },
    async pass(ms: number) {
      setSystemTime(new Date(Date.now() + ms));
      clock.advance(ms);
      await flush();
    },
    click,
    longPress: (target: FakeElement, pointerId = 2) => window.fire("contextmenu", { ...TOUCH_LONG_PRESS, pointerId }, target),
    rightClick(target: FakeElement) {
      const mouse = { ...RIGHT_CLICK };
      window.fire("pointerdown", mouse, target);
      window.fire("contextmenu", mouse, target);
      window.fire("pointerup", mouse, target);
    },
    menuKey: (target: FakeElement) => window.fire("contextmenu", MENU_KEY, target),
    cancel: (target: FakeElement, pointerId = 2) => void window.fire("pointercancel", { pointerId, detail: 0 }, target),
    tap(target: FakeElement, pointerId = 2) {
      down(target, pointerId);
      lift(target, pointerId);
    },
    focus(target: FakeElement) {
      target.focus();
      target.dispatch("focus");
    },
    blur(target: FakeElement) {
      doc.activeElement = null;
      target.dispatch("blur");
    },
    resize(height: number, { width = 412, scale = 1 } = {}) {
      Object.assign(window, { innerWidth: width });
      Object.assign(visualViewport, { height: height / scale, scale });
      visualViewport.fire("resize");
    },
    async refresh(change: { status?: [string, string]; output?: [string, string] }) {
      if (change.status) statuses[change.status[0]] = change.status[1];
      if (change.output) OUTPUTS[change.output[0]] = change.output[1];
      for (const run of intervals) run();
      await flush();
    },
    // Everything a tap could have done.
    state: () => ({
      did: [...did],
      hash: entry().hash,
      depth: entries.length,
      layers: ["#switcher-root", "#notify-root", "#file-root", "#picture-root", ".key-menu", ".picker", ".saved", ".clip-menu"].filter((selector) => doc.root.querySelector(selector)?.shown),
      notice: doc.root.querySelector(".notice")?.textContent ?? null,
      theme: storage.getItem("agents.theme"),
      bar: storage.getItem("agents.keys"),
      focus: doc.activeElement?.isConnected ? `${doc.activeElement.localName}#${doc.activeElement.id}.${doc.activeElement.getAttribute("class")}` : null,
    }),
    async reset(hash = terminalHref(START)) {
      window.fire("pointercancel", { pointerId: 1 });
      window.fire("pointercancel", { pointerId: 2 });
      await letRunsGiveUp();
      go(hash === HOME ? ALL : HOME);
      go(hash);
      await flush();
      clock.advance(10_000);
      await flush();
      did.length = 0;
      doc.activeElement = null;
      storage.setItem("agents.theme", "");
      storage.setItem("agents.keys", "");
    },
    restore() {
      for (const name of ["getBoundingClientRect", "getAnimations", "animate"]) Reflect.deleteProperty(FakeElement.prototype, name);
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;
type Target = { name: string; on: string; selector: string; ready?: (page: Page) => void };

const TARGETS: Target[] = [
  { name: "a tap key (Enter)", on: terminalHref(PATHS), selector: '.key[data-key="enter"]' },
  { name: "an answer key", on: terminalHref(QUESTION), selector: '.key-answer[data-key="2"]' },
  { name: "+ on the key row", on: terminalHref(PATHS), selector: ".key-add" },
  { name: "a saved command", on: terminalHref(PATHS), selector: ".saved-item", ready: (page) => page.click(page.find(".slash"), { pointerId: -1, detail: 0 }) },
  { name: "Send", on: terminalHref(PATHS), selector: ".send", ready: (page) => void (page.find("#message").value = "carry on") },
  { name: "/", on: terminalHref(PATHS), selector: ".slash" },
  { name: "attach", on: terminalHref(PATHS), selector: ".attach" },
  { name: "an answer row", on: terminalHref(QUESTION), selector: '[data-answer="2"]' },
  { name: "a helper row", on: terminalHref(HELPERS), selector: "[data-task]" },
  { name: "Back to main", on: terminalHref(SHOWN), selector: ".subagent-strip-back" },
  { name: "a copy key", on: terminalHref(PATHS), selector: ".copy-key" },
  { name: "a view key", on: terminalHref(PATHS), selector: ".view-key" },
  { name: "a file key", on: terminalHref(PATHS), selector: ".file-key" },
  { name: "the terminals button", on: terminalHref(PATHS), selector: ".terminals-key" },
  { name: "the back link", on: terminalHref(PATHS), selector: ".back" },
  { name: "a list row", on: HOME, selector: `a[href="${terminalHref(START)}"]` },
  { name: "the theme button", on: HOME, selector: ".theme-key" },
  { name: "the bell", on: HOME, selector: ".bell-key" },
  { name: "a row on All", on: ALL, selector: `a[href="${terminalHref(START)}"]` },
  { name: "the back link on All", on: ALL, selector: ".back" },
];

const PRESSED: Record<string, string> = { [terminalHref(START)]: '.key[data-key="enter"]', [HOME]: ".list", [ALL]: ".bar-title" };

const waysTo = (screen: string): { way: string; from: string; hops: string[] }[] => [
  { way: "from another Terminal", from: terminalHref(START), hops: [screen] },
  ...(screen === HOME ? [] : [{ way: "from the list", from: HOME, hops: [screen] }]),
  ...(screen === ALL ? [] : [{ way: "from All", from: ALL, hops: [screen] }]),
  { way: "away and back", from: screen, hops: [screen === HOME ? terminalHref(START) : HOME, screen] },
];

let page: Page;
beforeAll(async () => {
  page = await openPage();
});
afterAll(() => page.restore());
beforeEach(() => page.reset());

describe("a press on one screen, lifted on another", () => {
  const travel = async (hops: string[]) => {
    for (const hop of hops) page.go(hop);
    await page.flush();
  };
  const settled = async () => {
    await page.flush();
    page.clock.advance(5000);
    await page.flush();
  };

  // Early and late lifts take turns, so each way has both across the targets.
  TARGETS.forEach(({ name, on, selector, ready }, target) => {
    test(`lifting over ${name} does nothing, whichever screen the press began on; the next tap there works`, async () => {
      for (const [index, { way, from, hops }] of waysTo(on).entries()) {
        const late = (target + index) % 2 === 1;
        await page.reset(from);
        page.down(page.find(PRESSED[from] ?? ".back"));
        page.clock.advance(150);
        await travel(hops);
        ready?.(page);
        const before = page.state();
        page.clock.advance(late ? 900 : 50);
        page.lift(page.find(selector));
        await settled();
        expect({ way, late, ...page.state() }).toEqual({ way, late, ...before });

        page.tap(page.find(selector), 3);
        await settled();
        expect(page.state()).not.toEqual(before);
      }
    });
  });

  test("a key held down when the screen changes does nothing on the next one, by its timer or by its lift", async () => {
    for (const key of ["esc", "ctrl+c"]) {
      await page.reset();
      page.down(page.find(`.key[data-key="${key}"]`));
      page.clock.advance(150);
      await travel([terminalHref(PATHS)]);
      const before = page.state();
      page.clock.advance(900);
      page.lift(page.find('.key[data-key="enter"]'));
      await settled();
      expect({ key, ...page.state() }).toEqual({ key, ...before });
    }
  });

  test("a stale press opens no key menu and copies nothing when it turns into a long press on the new screen", async () => {
    await page.refresh({ output: [HELPERS, `│ ${PDF} │\n${A.TASKS_PAUSED_SCREEN}`] });
    for (const [pane, selector] of [[PATHS, '.key[data-key="enter"]'], [HELPERS, ".path[data-copy]"]]) {
      await page.reset();
      page.down(page.find('.key[data-key="enter"]'));
      page.clock.advance(150);
      await travel([terminalHref(pane)]);
      const before = page.state();
      page.longPress(page.find(selector));
      await settled();
      expect(page.state()).toEqual(before);
      page.down(page.find(selector), 3);
      page.longPress(page.find(selector), 3);
      await settled();
      expect(page.state()).not.toEqual(before);
    }
  });

  test("the keyboard's Menu key opens a key's menu on the new screen, and on later ones, after a right-click on the list or a Terminal", async () => {
    for (const from of [HOME, terminalHref(START)]) {
      await page.reset(from);
      page.rightClick(page.find(from === HOME ? ".list" : ".output"));
      for (const pane of [PATHS, SHOWN]) {
        await travel([terminalHref(pane)]);
        expect(page.state().layers).toEqual([]);
        page.menuKey(page.find('.key[data-key="enter"]'));
        expect({ from, pane, layers: page.state().layers }).toEqual({ from, pane, layers: [".key-menu"] });
      }
    }
  });

  test("a click with no press works at once on the new screen, with the stale finger down, cancelled or lifted without a click", async () => {
    for (const { from, init } of PRESSLESS) {
      for (const end of ["still down", "cancelled", "lifted"]) {
        await page.reset(HOME);
        page.down(page.find(".list"), 1);
        await travel([terminalHref(PATHS)]);
        const enter = page.find('.key[data-key="enter"]');
        if (end === "cancelled") page.cancel(enter, 1);
        page.click(enter, init);
        await settled();
        expect({ from, end, did: page.did }).toEqual({ from, end, did: [`api/terminals/${PATHS}/keys {"keys":["enter"],"kind":"atomic"}`] });
      }
    }
  });

  test("another finger's tap works while the stale one is down, and the stale one still does nothing", async () => {
    page.down(page.find(".back"), 2);
    await travel([terminalHref(PATHS)]);
    page.tap(page.find('.key[data-key="esc"]'), 3);
    await settled();
    const sent = [`api/terminals/${PATHS}/keys {"keys":["esc"],"kind":"atomic"}`];
    expect(page.did).toEqual(sent);
    page.lift(page.find('.key[data-key="enter"]'), 2);
    await settled();
    expect(page.did).toEqual(sent);
  });

  test("switching from the terminals sheet changes the screen too, and the first tap there works", async () => {
    await page.reset(terminalHref(PATHS));
    page.down(page.find(".copy-key"), 2);
    page.click(page.find(".terminals-key"), { pointerId: -1, detail: 0 });
    page.tap(page.find(`[data-pane="${QUESTION}"]`), 3);
    await page.flush();
    expect(page.state().hash).toBe(terminalHref(QUESTION));
    page.lift(page.find('[data-answer="2"]'), 2);
    await settled();
    expect(page.did).toEqual([]);
    page.tap(page.find('[data-answer="2"]'), 4);
    await settled();
    expect(page.did).toHaveLength(1);
  });

  describe("on a screen that stays open, the tap works as before", () => {
    test("when the list has news under the finger: it waits, and the row pressed opens", async () => {
      await page.reset(HOME);
      const row = () => page.find(`a[href="${terminalHref(PATHS)}"]`);
      const pressed = row();
      page.down(pressed);
      await page.refresh({ status: [PATHS, "working"] });
      expect(row()).toBe(pressed);
      page.lift(row());
      expect(page.state().hash).toBe(terminalHref(PATHS));
      await page.refresh({ status: [PATHS, "idle"] });
    });

    test("when the key row is redrawn, the output changes and the status changes under the finger", async () => {
      const enter = () => page.find('.key[data-key="enter"]');
      const pressed = enter();
      page.down(pressed);
      page.click(page.find(".key-add"), { pointerId: -1, detail: 0 });
      page.click(page.find("[data-picker-done]"), { pointerId: -1, detail: 0 });
      await page.refresh({ status: [START, "working"], output: [START, `Ready again.${FOOTER}`] });
      expect(enter()).not.toBe(pressed);
      expect(page.find(".live").textContent).toContain("Ready again.");
      page.lift(enter());
      await settled();
      expect(page.did).toEqual([`api/terminals/${START}/keys {"keys":["enter"],"kind":"atomic"}`]);
    });

    test("when a sheet, dialog, menu or picture opens or closes under the finger, with Back too", async () => {
      const closers: { opener: string; layer: string; close: string }[] = [
        { opener: ".terminals-key", layer: "#switcher-root", close: ".switcher-dim" },
        { opener: ".file-key", layer: "#file-root", close: ".file-close" },
        { opener: ".view-key", layer: "#picture-root", close: ".picture-close" },
        { opener: ".slash", layer: ".saved", close: ".slash" },
        { opener: ".attach", layer: ".clip-menu", close: ".attach" },
      ];
      for (const { opener, layer, close } of closers) {
        await page.reset(terminalHref(PATHS));
        const shown = () => page.state().layers;
        page.down(page.find(".output"), 2);
        page.tap(page.find(opener), 3);
        await page.flush();
        expect(shown()).toEqual([layer]);
        page.lift(page.find(close), 2);
        await page.flush();
        expect(shown()).toEqual([]);

        if (layer !== "#file-root" && layer !== "#picture-root") continue;
        page.tap(page.find(opener), 4);
        page.down(page.find(close), 5);
        page.back();
        await page.flush();
        expect(shown()).toEqual([]);
        page.lift(page.find(opener), 5);
        await page.flush();
        expect(shown()).toEqual([layer]);
      }
    });
  });
});

describe("an open list", () => {
  afterEach(async () => {
    window.scrollTo(0, 0);
    await page.refresh({ status: [PATHS, "idle"] });
    setSystemTime();
  });
  const row = () => page.find(`a[href="${terminalHref(PATHS)}"]`);
  const shows = (word: string) => row().querySelector('[role="img"]')!.getAttribute("aria-label") === word;

  test("keeps every row where it is while it is touched, pressed or scrolled, and a moment after, then shows the news", async () => {
    const holds: { by: string; begin: () => void; end: () => void }[] = [
      { by: "a touch", begin: () => page.fire("touchstart"), end: () => {} },
      { by: "a scroll", begin: () => page.fire("scroll"), end: () => {} },
      { by: "a mouse press", begin: () => page.down(page.find(".list"), 1), end: () => page.lift(page.find(".list"), 1) },
      { by: "a press that turned into a scroll", begin: () => page.down(row()), end: () => page.cancel(row()) },
      { by: "a press that opened a menu", begin: () => page.down(row()), end: () => void page.longPress(row()) },
      { by: "a press lifted off its row, with no click", begin: () => page.down(row()), end: () => page.fire("pointerup", { pointerId: 2 }) },
    ];
    for (const list of [HOME, ALL]) {
      for (const { by, begin, end } of holds) {
        await page.reset(list);
        await page.refresh({ status: [PATHS, "idle"] });
        begin();
        await page.refresh({ status: [PATHS, "working"] });
        await page.pass(1000);
        expect({ list, by, held: shows("Idle") }).toEqual({ list, by, held: true });
        end();
        await page.pass(300);
        await page.pass(1300);
        expect({ list, by, held: !shows("Working") }).toEqual({ list, by, held: false });
      }
    }
  });

  test("a press stops a row that is still gliding, so the row pressed opens; with no click, it glides on", async () => {
    await page.reset(HOME);
    const glides: { playState: string }[] = [];
    const animate = () => {
      const glide = { playState: "running", currentTime: 0, pause: () => void (glide.playState = "paused"), play: () => void (glide.playState = "running") };
      glides.push(glide);
      return glide;
    };
    Object.assign(FakeElement.prototype, { animate });
    page.motion.reduced = false;
    try {
      await page.refresh({ status: [PATHS, "working"] });
      const states = () => [...new Set(glides.map(({ playState }) => playState))];
      expect(states()).toEqual(["running"]);
      page.down(row());
      expect(states()).toEqual(["paused"]);
      page.cancel(row());
      expect(states()).toEqual(["running"]);
      for (const pointerId of [1, 2]) page.down(row(), pointerId);
      page.cancel(row(), 1);
      expect(states()).toEqual(["paused"]);
    } finally {
      page.motion.reduced = true;
    }
    page.lift(row());
    expect(page.state().hash).toBe(terminalHref(PATHS));
  });

  test("stays put for as long as a press is down", async () => {
    await page.reset(HOME);
    page.down(row());
    await page.refresh({ status: [PATHS, "working"] });
    for (let waited = 0; waited < 5; waited++) await page.pass(1500);
    expect(shows("Idle")).toBe(true);
    page.lift(row());
    expect(page.state().hash).toBe(terminalHref(PATHS));
  });

  test("a press whose end never comes holds it only until the page is hidden, shown again or another screen opens, and its lift then opens nothing", async () => {
    const away: { by: string; leave: () => Promise<void> }[] = [
      { by: "hidden", leave: () => page.becomes("hidden") },
      { by: "shown again", leave: () => page.becomes("visible") },
      { by: "another screen", leave: async () => (page.go(terminalHref(START)), page.back(), await page.flush()) },
    ];
    for (const list of [HOME, ALL]) {
      for (const { by, leave } of away) {
        await page.reset(list);
        page.down(row());
        await page.refresh({ status: [PATHS, "working"] });
        expect({ list, by, held: shows("Idle") }).toEqual({ list, by, held: true });
        await leave();
        expect({ list, by, held: !shows("Working") }).toEqual({ list, by, held: false });
        if (by === "hidden") await page.becomes("visible");
        await page.refresh({ status: [PATHS, "idle"] });
        expect({ list, by, held: !shows("Idle") }).toEqual({ list, by, held: false });
        page.lift(row());
        expect({ list, by, hash: page.state().hash }).toEqual({ list, by, hash: list });
        page.tap(row());
        expect(page.state().hash).toBe(terminalHref(PATHS));
      }
    }
  });

  test("the bell's own news waits for the hold too", async () => {
    await page.reset(HOME);
    const bell = () => page.find(".bell-key").getAttribute("aria-label");
    const before = bell();
    page.tap(page.find(".bell-key"));
    page.down(row());
    await page.refresh({ status: [PATHS, "working"] });
    page.click(page.find('[data-action="enable"]'), { pointerId: -1, detail: 0 });
    await page.flush();
    expect(page.find(".notify-line").textContent).toStartWith("Your browser didn't allow");
    expect([bell(), shows("Idle")]).toEqual([before, true]);
    page.cancel(row());
    await page.pass(1300);
    expect([bell() === before, shows("Working")]).toEqual([false, true]);
    page.permission.permission = "default";
    await page.becomes("visible");
    expect(bell()).toBe(before);
  });

  test("is not drawn again by a refresh that changes nothing on it", async () => {
    for (const list of [HOME, ALL]) {
      await page.reset(list);
      const before = row();
      await page.refresh({});
      expect(row()).toBe(before);
      await page.refresh({ status: [PATHS, "working"] });
      expect(row()).not.toBe(before);
      await page.refresh({ status: [PATHS, "idle"] });
    }
  });

  test("the status bar takes the ground of the agent that needs you while it is behind it, whatever the theme, and the page's otherwise", async () => {
    const metas = () => page.doc.root.querySelectorAll('meta[name="theme-color"]');
    const shown = () => metas().map(({ content }) => content);
    const colours = (light: string, dark: string) => metas().map(({ dataset }, i) => dataset[i ? dark : light]!);
    const [body, asking] = [colours("light", "dark"), colours("lightAsking", "darkAsking")];
    await page.reset(HOME);
    for (let taps = 0; taps < 3; taps++) page.tap(page.find(".theme-key"));
    await page.pass(1300);
    expect(shown()).toEqual(body);
    await page.refresh({ status: [PATHS, "blocked"] });
    expect(shown()).toEqual(asking);
    window.scrollTo(0, 500);
    page.fire("scroll");
    expect(shown()).toEqual(body);
    window.scrollTo(0, 0);
    page.fire("scroll");
    expect(shown()).toEqual(asking);
    page.tap(page.find(".theme-key"));
    expect(shown()).toEqual([asking[0], asking[0]]);
    for (let taps = 0; taps < 2; taps++) page.tap(page.find(".theme-key"));
    expect(shown()).toEqual(asking);
    page.go(terminalHref(START));
    expect(shown()).toEqual(body);
    page.go(HOME);
    expect(shown()).toEqual(asking);
  });
});

describe("coming back to a list", () => {
  test("from a Terminal, it is where it was left, with that Terminal's row in focus; opened afresh, a list starts at its top", async () => {
    for (const list of [HOME, ALL]) {
      await page.reset(list);
      const top = () => (window as Window).scrollY;
      window.scrollTo(0, 300);
      page.tap(page.find(`a[href="${terminalHref(PATHS)}"]`));
      await page.flush();
      expect(page.state().hash).toBe(terminalHref(PATHS));
      page.back();
      await page.flush();
      expect({ list, top: top(), focus: page.doc.activeElement?.getAttribute("href") }).toEqual({ list, top: 300, focus: terminalHref(PATHS) });
      if (list === ALL) continue;
      page.go(ALL);
      expect(top()).toBe(0);
    }
  });
});

const KEYS_PATH = `api/terminals/${START}/keys`;
const OUTPUT_PATH = `api/terminals/${START}/output`;
const notice = () => page.doc.root.querySelector(".notice")!;
const pressKey = async (key: string) => {
  page.tap(page.find(`.key[data-key="${key}"]`));
  await page.flush();
};

describe("the note", () => {
  beforeEach(async () => {
    page.refusals.clear();
    await page.refresh({});
  });

  test("floats over the output's bottom edge, outside the controls, beside the Latest button and never under it", async () => {
    await pressKey("esc");
    expect(notice().textContent).toBe("Sent Esc");
    expect(notice().closest(".controls")).toBe(null);
    const foot = notice().parent!;
    expect(foot.children.map((each) => each.getAttribute("class"))).toEqual(["notice", "latest"]);
    expect(foot.parent!.getAttribute("class")).toBe("output-wrap");
    expect(declarations(".output-foot")).toMatchObject({ position: "absolute", display: "flex", "pointer-events": "none" });
    expect(declarations(".output-foot > *")).toMatchObject({ "pointer-events": "auto" });
    expect(declarations(".latest")).toMatchObject({ flex: "none", "margin-left": "auto" });
    expect(declarations(".notice")).toMatchObject({ "min-width": "0", "overflow-wrap": "anywhere", background: "var(--face)" });
  });

  test("an ordinary one goes after a few seconds; a problem stays until the next note or a tap on it", async () => {
    await pressKey("esc");
    expect([notice().textContent, notice().getAttribute("role")]).toEqual(["Sent Esc", "status"]);
    page.clock.advance(3000);
    expect(notice().textContent).toBe("Sent Esc");
    page.clock.advance(3000);
    expect(notice().textContent).toBe("");

    page.refusals.set(KEYS_PATH, "herdr is busy.");
    await pressKey("esc");
    const problem = notice().textContent;
    expect([problem, notice().getAttribute("role")]).toEqual([expect.stringContaining("Esc not sent."), "alert"]);
    page.clock.advance(60_000);
    expect(notice().textContent).toBe(problem);
    page.tap(notice());
    expect(notice().textContent).toBe("");

    await pressKey("esc");
    page.refusals.clear();
    await pressKey("esc");
    expect(notice().textContent).toBe("Sent Esc");
  });

  test("an earlier note's timer never clears a later one, on the same screen or the next", async () => {
    await pressKey("esc");
    page.clock.advance(3000);
    await pressKey("enter");
    page.clock.advance(3000);
    expect(notice().textContent).toBe("Sent Enter");
    page.refusals.set(KEYS_PATH, "herdr is busy.");
    await pressKey("esc");
    const problem = notice().textContent;
    page.clock.advance(60_000);
    expect(notice().textContent).toBe(problem);
    page.refusals.clear();

    await pressKey("esc");
    page.clock.advance(3000);
    page.go(terminalHref(PATHS));
    await page.flush();
    await pressKey("enter");
    page.clock.advance(3000);
    expect(notice().textContent).toBe("Sent Enter");
  });

  test("a failing output says so until a read works; tapped away, it stays away while the same failure lasts", async () => {
    page.refusals.set(OUTPUT_PATH, "herdr is busy.");
    await page.refresh({});
    const stale = () => expect(notice().textContent).toMatch(/^Output not updated\. .* Retrying…$/);
    stale();
    page.clock.advance(60_000);
    stale();
    page.tap(notice());
    await page.refresh({});
    expect(notice().textContent).toBe("");
    page.refusals.clear();
    await page.refresh({});
    page.refusals.set(OUTPUT_PATH, "herdr is busy.");
    await page.refresh({});
    stale();
    page.refusals.clear();
    await page.refresh({});
    expect(notice().textContent).toBe("");
  });
});

describe("the keys while the message box has the focus", () => {
  const FULL = 915;
  const WITH_KEYBOARD = 560;
  const box = () => page.find("#message");
  const keysHidden = () => page.doc.root.querySelector("#app")!.classList.contains("is-composing");
  beforeEach(() => page.resize(FULL));

  test("hide while the on-screen keyboard is open, return when it closes with the focus and text kept, and hide again when it reopens", () => {
    box().value = "half a thought";
    page.focus(box());
    expect(keysHidden()).toBe(false);
    for (let round = 0; round < 2; round++) {
      page.resize(WITH_KEYBOARD);
      expect(keysHidden()).toBe(true);
      page.resize(FULL);
      expect(keysHidden()).toBe(false);
    }
    expect([page.doc.activeElement, box().value]).toEqual([box(), "half a thought"]);
    page.resize(WITH_KEYBOARD);
    page.blur(box());
    expect(keysHidden()).toBe(false);
    box().value = "";
  });

  test("stay when only the browser's own bar shows or the page is pinched", () => {
    page.focus(box());
    page.resize(FULL - 56);
    expect(keysHidden()).toBe(false);
    page.resize(FULL, { scale: 2.5 });
    expect(keysHidden()).toBe(false);
  });

  test("follow the keyboard through a turn of the phone", () => {
    page.focus(box());
    page.resize(WITH_KEYBOARD);
    page.resize(150, { width: 915 });
    expect(keysHidden()).toBe(true);
    page.resize(330, { width: 915 });
    expect(keysHidden()).toBe(false);
    page.resize(150, { width: 915 });
    expect(keysHidden()).toBe(true);
    page.resize(WITH_KEYBOARD);
    expect(keysHidden()).toBe(true);
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });

  test("a page made shorter for good, as by split screen, still counts the keyboard from its new height", () => {
    page.resize(450);
    page.focus(box());
    expect(keysHidden()).toBe(false);
    page.resize(200);
    expect(keysHidden()).toBe(true);
    page.resize(450);
    expect(keysHidden()).toBe(false);
  });

  test("a page made shorter while the box has the focus shows them again at the keyboard's next close, and every one after", () => {
    page.resize(839);
    page.focus(box());
    page.resize(540);
    page.resize(839);
    page.resize(400);
    for (let round = 0; round < 3; round++) {
      page.resize(200);
      expect(keysHidden()).toBe(true);
      page.resize(400);
      expect(keysHidden()).toBe(false);
    }
  });

  test("a page made shorter while the box has the focus shows them once it loses it, and at every keyboard close after it has it again", () => {
    page.resize(839);
    page.focus(box());
    page.resize(400);
    page.blur(box());
    expect(keysHidden()).toBe(false);
    page.focus(box());
    for (let round = 0; round < 2; round++) {
      page.resize(200);
      expect(keysHidden()).toBe(true);
      page.resize(400);
      expect(keysHidden()).toBe(false);
    }
  });

  test("hide again when the box loses and regains the focus with the keyboard still up, and through its suggestion strip after", () => {
    page.focus(box());
    page.resize(WITH_KEYBOARD);
    for (let round = 0; round < 2; round++) {
      page.blur(box());
      expect(keysHidden()).toBe(false);
      page.focus(box());
      expect(keysHidden()).toBe(true);
    }
    for (const height of [WITH_KEYBOARD - 48, WITH_KEYBOARD]) {
      page.resize(height);
      expect(keysHidden()).toBe(true);
    }
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });

  test("stay when the box regains the focus after the keyboard closed without it, at once or in small steps", () => {
    for (const closing of [[FULL], [600, 660, 720, 780, 840, FULL]]) {
      page.focus(box());
      page.resize(WITH_KEYBOARD);
      page.blur(box());
      for (const height of closing) page.resize(height);
      page.focus(box());
      expect(keysHidden()).toBe(false);
      page.resize(WITH_KEYBOARD);
      expect(keysHidden()).toBe(true);
      page.resize(FULL);
      expect(keysHidden()).toBe(false);
      page.blur(box());
    }
  });

  test("hide again when the box regains the focus while the keyboard is still on its way out, until it is gone", () => {
    page.focus(box());
    page.resize(WITH_KEYBOARD);
    page.blur(box());
    page.resize(WITH_KEYBOARD + 60);
    page.focus(box());
    expect(keysHidden()).toBe(true);
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });

  test("stay hidden while the open keyboard grows and shrinks a little, as with its suggestion strip", () => {
    page.focus(box());
    page.resize(WITH_KEYBOARD);
    for (const height of [WITH_KEYBOARD - 48, WITH_KEYBOARD, WITH_KEYBOARD + 48, WITH_KEYBOARD - 48, WITH_KEYBOARD + 48]) {
      page.resize(height);
      expect(keysHidden()).toBe(true);
    }
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });

  test("follow a keyboard that slides in and out in steps", () => {
    page.focus(box());
    for (const height of [860, 780, 680, 600, WITH_KEYBOARD]) page.resize(height);
    expect(keysHidden()).toBe(true);
    for (const height of [600, 680, 780, 860, FULL]) page.resize(height);
    expect(keysHidden()).toBe(false);
  });

  test("return after the keyboard closes on a page opened with it already up", () => {
    page.resize(WITH_KEYBOARD);
    page.focus(box());
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
    page.resize(WITH_KEYBOARD);
    expect(keysHidden()).toBe(true);
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });

  test("return when the keyboard closes after a turn to a much shorter page, or closes in the turn itself", () => {
    page.resize(783);
    page.focus(box());
    page.resize(483);
    page.resize(130, { width: 915 });
    expect(keysHidden()).toBe(true);
    page.resize(280, { width: 915 });
    expect(keysHidden()).toBe(false);
    page.resize(483);
    page.resize(783);
    page.resize(483);
    page.resize(330, { width: 915 });
    expect(keysHidden()).toBe(false);
  });

  test("leaving the screen shows them again on the next one, keyboard open or not", async () => {
    page.focus(box());
    page.resize(WITH_KEYBOARD);
    expect(keysHidden()).toBe(true);
    page.go(terminalHref(PATHS));
    await page.flush();
    expect(keysHidden()).toBe(false);
    page.doc.activeElement = null;
    page.resize(FULL);
    expect(keysHidden()).toBe(false);
  });
});

describe("the subagent line comes and goes", () => {
  const LINKS = `The report is ${PDF} now.${FOOTER}`;
  const AT_WORK = `The report is ${PDF} now.\n${QUEUED_RUNNING_PANEL_SCREEN}`;
  const show = (text: string) => page.refresh({ status: [START, "working"], output: [START, text] });
  const line = () => page.doc.root.querySelector(".subagent-line")!;

  // An output that scrolls as a browser's does, its content `height` px high.
  async function scrolling(height: number, text = LINKS) {
    await page.reset(terminalHref(START));
    await show(text);
    const output = page.find(".output");
    let at = 0;
    const max = () => Math.max(0, height - (output as unknown as HTMLElement).clientHeight);
    Object.defineProperties(output, {
      scrollHeight: { get: () => height },
      clientHeight: { get: () => OUTPUT_BOTTOM - (output as unknown as HTMLElement).getBoundingClientRect().top },
      scrollTop: { get: () => Math.min(at, max()), set: (top: number) => (at = Math.max(0, Math.min(top, max()))) },
    });
    return { output, max };
  }
  const goesBack = () => page.refresh({ status: [START, "idle"], output: [START, `Ready.${FOOTER}`] });

  test("the text stays where it is on the screen: at the bottom at the bottom, scrolled up where it was", async () => {
    const { output, max } = await scrolling(3000);
    output.scrollTop = 500;
    await show(AT_WORK);
    expect([line().shown, output.scrollTop]).toEqual([true, 500 + LINE_PX]);
    await show(LINKS);
    expect([line().shown, output.scrollTop]).toEqual([false, 500]);
    // Less above the bottom than the line is high.
    await show(AT_WORK);
    output.scrollTop = max() - 40;
    const before = output.scrollTop;
    await show(LINKS);
    expect(output.scrollTop).toBe(before - LINE_PX);
    for (const text of [AT_WORK, LINKS]) {
      output.scrollTop = 3000;
      const bottom = output.scrollTop;
      expect(bottom).toBe(max());
      await show(text);
      expect(output.scrollTop).toBe(max());
      expect(max()).not.toBe(bottom);
    }
    await goesBack();
  });

  test("a tap on its way to the line, or held there, does nothing to what is there once it has gone; the next one works, and the keys always do", async () => {
    const file = () => page.find(".file-key");
    const { output } = await scrolling(3000, AT_WORK);
    output.scrollTop = 500;
    page.down(line(), 2, BAR_PX + 20);
    await show(LINKS);
    page.lift(file());
    await page.pass(100);
    page.down(file(), 3, BAR_PX + 20);
    page.lift(file(), 3);
    await page.flush();
    expect(page.did).toEqual([]);
    page.down(page.find('.key[data-key="enter"]'), 3, OUTPUT_BOTTOM + 40);
    page.lift(page.find('.key[data-key="enter"]'), 3);
    await page.flush();
    expect(page.did).toHaveLength(1);
    await page.pass(400);
    page.down(file(), 3, BAR_PX + 20);
    page.lift(file(), 3);
    await page.flush();
    expect(page.state().layers).toEqual(["#file-root"]);
    await goesBack();
  });

  test("a tap on what the text's move brought under the finger does nothing; in a text that stays put, or on what was there before too, it works", async () => {
    for (const [height, before, opens] of [[3000, ".copy-key", true], [200, ".copy-key", false], [200, ".file-key", true]] as const) {
      const { output } = await scrolling(height);
      output.scrollTop = 500;
      await show(AT_WORK);
      page.under.element = page.find(before);
      page.down(page.find(".file-key"), 2, 400);
      page.lift(page.find(".file-key"));
      await page.flush();
      expect([height, before, page.state().layers]).toEqual([height, before, opens ? ["#file-root"] : []]);
      await goesBack();
    }
  });

  test("its list closes with the screen, and a tap where the list was does nothing when it closes by itself", async () => {
    await scrolling(3000, AT_WORK);
    page.tap(line());
    const list = () => page.doc.root.querySelector(".subagent-list")!;
    expect(list().shown).toBe(true);
    page.down(list().children[1], 3, BAR_PX + LINE_PX + 100);
    await show(LINKS);
    expect(list().shown).toBe(false);
    page.lift(page.find(".file-key"), 3);
    await page.flush();
    expect(page.did).toEqual([]);
    await show(AT_WORK);
    await page.pass(1000);
    page.tap(line());
    expect(list().shown).toBe(true);
    page.go(terminalHref(PATHS));
    await page.flush();
    page.go(terminalHref(START));
    await page.flush();
    expect([line().shown, list().shown]).toEqual([true, false]);
    await goesBack();
  });
});

test("on a narrow pane the open list gets its models as soon as the laptop answers, though the screen stays the same, and loses them while the phone is locked", async () => {
  await page.reset(terminalHref(START));
  page.laptopModel.subagents = [{ name: "scribe", task: "Write the notes", model: { id: "claude-haiku-4-5", level: "low" } }];
  const listed = () => page.find(".subagent-list").querySelector(".model-words")?.textContent ?? null;
  await page.refresh({ output: [START, `Ready.${FOOTER}\n\n  ● main\n  ◯ scribe  Write the notes      18s · ↓ 36.5k tokens`] });
  page.tap(page.find(".subagent-line"));
  await page.flush();
  expect(listed()).toBe("Haiku 4.5 · low");
  await page.becomes("hidden");
  expect<(string | boolean | null)[]>([listed(), page.doc.root.querySelector(".subagent-list")!.shown]).toEqual([null, true]);
  await page.becomes("visible");
  await page.flush();
  expect(listed()).toBe("Haiku 4.5 · low");
  page.laptopModel.subagents = [];
  await page.refresh({ output: [START, `Ready.${FOOTER}`] });
});

describe("the top bar", () => {
  test("shows home's shape with the state's word, and the model under it, asked of the laptop only while Atomic hides it", async () => {
    const bar = () => [page.find(".state .mark").className, page.find(".state-word").textContent, page.doc.root.querySelector(".model-words")?.textContent ?? null];
    await page.reset(terminalHref(START));
    expect(bar()).toEqual(["mark mark-idle", "Idle", "Opus 5.5 · high"]);
    const mark = page.find(".state .mark");
    await page.refresh({ output: [START, `More.${FOOTER}`] });
    expect(page.find(".state .mark")).toBe(mark);
    await page.refresh({ status: [START, "working"], output: [START, `More.${FOOTER.replace(/\(anthropic\).*/, "esc to interrupt · ? keys")}`] });
    await page.flush();
    expect(bar()).toEqual(["mark mark-working", "Working", "Opus 5.6 · medium"]);
    await page.refresh({ status: [START, "idle"], output: [START, `Ready.${FOOTER}`] });
    expect(bar()[2]).toBe("Opus 5.5 · high");
  });
});

test("the model shown goes with the screen, and while the phone is locked: what was true may not be when you are back", async () => {
  const HIDDEN = `More.${FOOTER.replace(/\(anthropic\).*/, "esc to interrupt · ? keys")}`;
  const shown = () => page.doc.root.querySelector(".model-words")?.textContent ?? null;
  for (const away of ["home", "locked", "unread"]) {
    page.laptopModel.now = { id: "claude-opus-5-6", level: "medium" };
    await page.reset(terminalHref(START));
    await page.refresh({ status: [START, "working"], output: [START, HIDDEN] });
    await page.flush();
    expect([away, shown()]).toEqual([away, "Opus 5.6 · medium"]);
    page.laptopModel.now = null;
    if (away === "home") {
      page.go(HOME);
      await page.flush();
      page.go(terminalHref(START));
    } else if (away === "locked") {
      await page.becomes("hidden");
      expect(shown()).toBeNull();
      await page.becomes("visible");
    } else {
      page.refusals.set(`api/terminals/${START}/output`, "no answer");
      await page.refresh({});
      expect(shown()).toBeNull();
      page.refusals.clear();
      await page.refresh({});
    }
    await page.flush();
    expect<(string | null)[]>([away, shown()]).toEqual([away, null]);
  }
  await page.refresh({ status: [START, "idle"], output: [START, `Ready.${FOOTER}`] });
});

describe("a picture in a typed answer", () => {
  test("goes after the answer's text, or alone, in one send; its menu stays open across refreshes and / stays hidden", async () => {
    const before = OUTPUTS[QUESTION];
    await page.refresh({ status: [QUESTION, "blocked"], output: [QUESTION, A.TYPE_FOCUSED_SCREEN] });
    page.go(terminalHref(QUESTION));
    await page.flush();
    const field = page.find("#message");
    expect([field.placeholder, page.doc.root.querySelector(".slash")!.shown]).toEqual(["Your answer", false]);
    for (const [typed, sent] of [
      ["Like this one ", `Like this one ${PICTURE}`],
      ["", PICTURE],
    ]) {
      page.tap(page.find(".attach"));
      await page.refresh({ output: [QUESTION, typed ? A.TYPE_TYPED_SCREEN : A.TYPE_FOCUSED_SCREEN] });
      expect(page.state().layers).toEqual([".clip-menu"]);
      const input = page.doc.root.querySelector(".attach-input")!;
      Object.assign(input, { click: () => {}, files: [new File(["x"], "chart.png", { type: "image/png" })] });
      page.tap(page.find(".clip-gallery"));
      input.dispatch("change");
      for (let turn = 0; turn < 5; turn++) await page.flush();
      expect(page.find(".attachment").getAttribute("data-state")).toBe("attached");
      page.did.length = 0;
      field.value = typed;
      page.tap(page.find(".send"));
      page.tap(page.find(".send"));
      await page.flush();
      expect(page.did).toEqual([`api/terminals/${QUESTION}/prompt ${JSON.stringify({ text: sent, kind: "atomic" })}`]);
      expect([field.value, page.doc.root.querySelectorAll(".attachment").length]).toEqual(["", 0]);
    }
    await page.refresh({ status: [QUESTION, "idle"], output: [QUESTION, before] });
  });
});
