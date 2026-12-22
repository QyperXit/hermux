import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { memoryStorage } from "../web/home.js";
import { terminalHref } from "../web/routes.js";
import { createPressGuard } from "../web/stale-press.js";
import * as A from "./support/atomic-0100";
import { declarations } from "./support/css";
import { FakeSource } from "./support/event-source";
import { fakeClock } from "./support/fake-clock";
import { FakeDocument, FakeElement, FakeEvent, settle, type FakeEventInit } from "./support/fake-dom";
import { FOOTER } from "./support/screens";

type PageEventInit = Omit<FakeEventInit, "pointerId"> & { pointerId?: number | null; pointerType?: string };

class PageEvent extends FakeEvent {
  stopped = false;
  pointerType: string;
  constructor(type: string, { pointerId, pointerType = "touch", ...init }: PageEventInit = {}) {
    super(type, init);
    this.pointerType = pointerType;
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

const globalNames = ["document", "window", "navigator", "location", "history", "localStorage", "EventSource", "fetch", "setInterval", "requestAnimationFrame", "Element", "HTMLElement", "HTMLMetaElement", "CSS"] as const;

// The whole page: web/app.js run on the fake DOM, with a laptop that answers at once.
async function openPage() {
  const saved = globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const doc = new FakeDocument("body");
  const index = await Bun.file(`${import.meta.dir}/../web/index.html`).text();
  doc.root.innerHTML = index.slice(index.indexOf("<main"), index.indexOf("<noscript"));
  const window = fakeWindow();
  const documentEvents = fakeWindow();
  const visualViewport = Object.assign(fakeWindow(), { height: 915, scale: 1 });
  const clock = fakeClock();
  const storage = memoryStorage();
  const did: string[] = [];
  const refusals = new Map<string, string>();
  const statuses: Record<string, string> = {};
  const intervals: (() => void)[] = [];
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
    return {};
  };

  const stubs: Record<(typeof globalNames)[number], unknown> = {
    document: Object.assign(doc, {
      body: doc.root,
      documentElement: new FakeElement("html", doc),
      visibilityState: "visible",
      querySelector: (selector: string) => doc.root.querySelector(selector),
      querySelectorAll: (selector: string) => doc.root.querySelectorAll(selector),
      addEventListener: documentEvents.addEventListener,
      removeEventListener: documentEvents.removeEventListener,
    }),
    window: Object.assign(window, { visualViewport, innerWidth: 412, setTimeout: clock.timers.setTimeout, clearTimeout: clock.timers.clearTimeout, requestAnimationFrame: clock.timers.requestAnimationFrame, matchMedia: () => ({ matches: true }), scrollTo: () => {} }),
    navigator: { clipboard: { writeText: async (text: string) => void did.push(`copied ${text}`) } },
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
    HTMLMetaElement: class {},
    CSS: { escape: (text: string) => text },
  };
  for (const name of globalNames) Object.defineProperty(globalThis, name, { value: stubs[name], configurable: true, writable: true });
  Object.assign(FakeElement.prototype, { getBoundingClientRect: () => ({ bottom: 0 }) });
  await import("../web/app.js");

  const flush = async () => {
    for (let turn = 0; turn < 4; turn++) await settle();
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
  const down = (target: FakeElement, pointerId = 2) => void window.fire("pointerdown", { pointerId, detail: 0 }, target);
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
    clock,
    did,
    refusals,
    find,
    flush,
    go,
    back,
    down,
    lift,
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
      Reflect.deleteProperty(FakeElement.prototype, "getBoundingClientRect");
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

const PRESSED: Record<string, string> = { [terminalHref(START)]: '.key[data-key="enter"]', [HOME]: ".masthead-title", [ALL]: ".identity-folder" };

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
      page.rightClick(page.find(from === HOME ? ".masthead-title" : ".output"));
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
        page.down(page.find(".masthead-title"), 1);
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
    test("when the list is rebuilt under the finger", async () => {
      await page.reset(HOME);
      const row = () => page.find(`a[href="${terminalHref(PATHS)}"]`);
      const pressed = row();
      page.down(pressed);
      await page.refresh({ status: [PATHS, "working"] });
      expect(row()).not.toBe(pressed);
      page.lift(row());
      expect(page.state().hash).toBe(terminalHref(PATHS));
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
