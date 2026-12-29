import { createHttpClient, createPushClient } from "./api.js";
import { homeLists, memoryStorage, recordOpened } from "./home.js";
import { find, findAll, fitField, need } from "./dom.js";
import { createAgentModel } from "./agent-model.js";
import { createAnswering } from "./answering.js";
import { createAttachment } from "./attach.js";
import { composerHtml } from "./composer.js";
import { drawTerminalControls } from "./controls.js";
import { createKeyBar } from "./key-bar.js";
import { escapeHtml, icon } from "./html.js";
import { createFileSheet } from "./file-sheet.js";
import { bindCopy, bindFile, bindView } from "./links.js";
import { bellHtml, createNotifications, looksLikeBrave } from "./notifications.js";
import { createNotifyPanel } from "./notify-panel.js";
import { createMotion } from "./motion.js";
import { createPictureViewer } from "./picture-viewer.js";
import { attachPausedCard } from "./paused-card.js";
import { attachQuestionCard } from "./question-card.js";
import { createSubagentList, drawMark, drawSubagentLine, lineHtml, listHtml } from "./subagent-line.js";
import { attachSubagentStrip, stripHtml } from "./subagent-strip.js";
import { drawLive } from "./live-render.js";
import { readLive, shellParts } from "./reader.js";
import { parseRoute, terminalHref } from "./routes.js";
import { duration } from "./rows.js";
import { allScreenHtml, homeScreenHtml } from "./screens.js";
import {
  STATE_WORDS,
  describeTerminal,
  hasSwitcher,
  isShell,
  sendTarget,
  showTerminalName,
  terminalsLabel,
} from "./terminals.js";
import { createEarlier } from "./earlier.js";
import { createSavedTables } from "./saved-tables.js";
import { isAtBottom } from "./scroll.js";
import { createSession } from "./session.js";
import { createSheet } from "./sheet.js";
import { createPressGuard } from "./stale-press.js";
import { THEME_KEY, applyTheme, nextTheme, storedTheme, themeLabel } from "./theme.js";

/**
 * @typedef {import("./types.js").RequestError} RequestError
 * @typedef {import("./session.js").Route} Route
 * @typedef {import("./session.js").Snapshot} Snapshot
 * @typedef {import("./pipe-table.js").PipeTable} PipeTable
 * @typedef {import("./screen.js").Screen} Screen
 */

const demo = new URLSearchParams(location.search).has("demo");
const client = demo ? (await import("./sample-data.js")).createSampleClient() : createHttpClient();
// Opened completions per pane. The demo keeps its own in memory, because the
// sample data uses real pane IDs and must not touch the real ones.
const openedStore = demo ? memoryStorage() : localStorage;

const TOUCH_SETTLE_MS = 1200;
const LIFT_TO_CLICK_MS = 300;
const NOTE_MS = 5000;
const KEYBOARD_MIN_PX = 120;

const app = need(document, "#app");

const session = createSession({
  client,
  openStream: (path) => new EventSource(path),
  timers: { setInterval: (run, ms) => setInterval(run, ms), setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: (id) => window.clearTimeout(id) },
  opened: openedStore,
  onUnwatched: () => agentModel.lost(),
});

let quietUntil = 0;
let deferredRender = 0;
/** @type {Map<number, number>} the presses on the open list, by pointerId; once one lifts, the timer that ends it if no click comes */
const listPresses = new Map();
let noteTimer = 0;
let pageWidth = 0;
let restingHeight = 0;
let keyboardOpen = false;

const sheet = createSheet({
  app,
  root: find(document, "#switcher-root"),
  hrefOf: terminalHref,
  onSwap: swapTo,
});

const earlier = createEarlier({ client });

const savedTables = createSavedTables({
  client,
  timers: { setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: (id) => window.clearTimeout(id) },
  onFound: () => renderOutput(session.snapshot()),
});

const agentModel = createAgentModel({
  client,
  timers: { setTimeout: (run, ms) => window.setTimeout(run, ms), clearTimeout: (id) => window.clearTimeout(id), now: () => Date.now() },
  onChange: () => drawModel(),
});

const subagents = createSubagentList({ page: () => app });

const answering = createAnswering({
  session,
  liveScreen: () => liveScreen,
  notify,
  timers: { setTimeout: (run, ms) => window.setTimeout(run, ms) },
});

const notifications = createNotifications({
  browser: { serviceWorker: navigator.serviceWorker, notification: globalThis.Notification, pushManager: "PushManager" in globalThis, isBrave: () => looksLikeBrave(navigator) },
  api: demo ? null : createPushClient(),
  demo,
});

const notifyPanel = createNotifyPanel({ page: app, root: find(document, "#notify-root"), keys: document, notifications });

const keyBar = createKeyBar({ storage: localStorage });

const presses = createPressGuard(window, { at: (x, y) => document.elementFromPoint(x, y) });

/** @param {string} text */
const writeClipboard = async (text) => navigator.clipboard.writeText(text);

const attachment = createAttachment({ client });

const pictures = createPictureViewer({
  page: app,
  root: find(document, "#picture-root"),
  client,
  browser: { history, events: window, keys: document },
  copy: writeClipboard,
});

const fileSheet = createFileSheet({
  page: app,
  root: find(document, "#file-root"),
  client,
  browser: { history, events: window, keys: document },
  copy: writeClipboard,
});

/** @param {Date} [date] */
function clockTime(date = new Date()) {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const dockKeysHtml = () => {
  const theme = storedTheme(localStorage);
  return `${bellHtml(notifications.view(), notifyPanel.isOpen())}<button class="theme-key" type="button" aria-label="${themeLabel(theme)}">${icon(`i-theme-${theme}`)}</button>`;
};

/** @type {import("./theme.js").ThemeDocument} */
const themeDocument = {
  documentElement: document.documentElement,
  querySelectorAll: (selector) => [...document.querySelectorAll(selector)].filter((meta) => meta instanceof HTMLMetaElement),
  querySelector: (selector) => {
    const meta = document.querySelector(selector);
    return meta instanceof HTMLMetaElement ? meta : null;
  },
};

const motion = createMotion({ page: app, view: window });

/** Whether an agent that needs you is behind the status bar, which takes its ground. */
let askingOnTop = false;

function drawStatusBar() {
  const asking = findAll(app, "[data-asks]").some((row) => {
    const { top, bottom } = row.getBoundingClientRect();
    return top <= 0 && bottom > 0;
  });
  if (asking === askingOnTop) return;
  askingOnTop = asking;
  applyTheme(themeDocument, storedTheme(localStorage), askingOnTop);
}

/** @param {HTMLElement} button */
function switchTheme(button) {
  const theme = nextTheme(storedTheme(localStorage));
  localStorage.setItem(THEME_KEY, theme);
  applyTheme(themeDocument, theme, askingOnTop);
  button.setAttribute("aria-label", themeLabel(theme));
  need(button, "use").setAttribute("href", `#i-theme-${theme}`);
}

/** The HTML the open list was drawn from: a refresh that changes nothing redraws nothing. */
let drawnList = "";

function renderList() {
  const view = session.snapshot();
  const screen = view.route.name;
  const html = screen === "all" ? allScreenHtml({ view, opened: openedStore }) : homeScreenHtml({ view, home: homeLists(view.agents, openedStore), keys: dockKeysHtml() });
  const redrawn = app.dataset.screen === screen;
  if (redrawn && html === drawnList) return;
  drawnList = html;
  const draw = () => {
    const focused = app.contains(document.activeElement) ? document.activeElement : null;
    const href = focused?.getAttribute("href");
    const selector = href ? `[href="${CSS.escape(href)}"]` : focused?.classList.contains("theme-key") ? ".theme-key" : focused?.classList.contains("bell-key") ? ".bell-key" : null;
    app.dataset.screen = screen;
    app.innerHTML = html;
    if (selector) find(app, selector)?.focus({ preventScroll: true });
    drawStatusBar();
  };
  if (redrawn) motion.redraw(draw);
  else draw();
  motion.drawn();
}

/** @type {WeakMap<HTMLElement, { text: string, shell: boolean, saved: PipeTable[] }>} */
const drawnLive = new WeakMap();

/** @type {Screen | null} The open Agent's Live screen as last read. */
let liveScreen = null;

function renderTerminalScreen() {
  app.dataset.screen = "agent";
  app.innerHTML = `
    <header class="bar">
      <a class="back" href="#/" aria-label="Back to agents">${icon("i-back")}</a>
      <div class="identity">
        <h1 class="identity-folder"></h1>
        <p class="identity-meta">
          <span class="identity-name"></span>
          <button class="terminals-key" type="button" aria-haspopup="dialog" aria-controls="terminal-switcher" aria-expanded="false" hidden><span class="terminals-count"></span>${icon("i-chevron-down")}</button>
        </p>
      </div>
      <div class="bar-side">
        <p class="state"><span class="state-mark" aria-hidden="true"></span><span class="state-word"></span></p>
        <p class="agent-model" hidden></p>
      </div>
    </header>${lineHtml()}${stripHtml()}
    <div class="output-wrap">
      ${listHtml()}
      <div class="output" role="log" aria-label="Recent output" tabindex="0">
        <div class="history" role="group" aria-label="Earlier messages" hidden>
          <p class="history-note" aria-live="polite"></p>
          <div class="history-items"></div>
          <p class="history-gap" hidden>Some messages may be missing here.</p>
          <p class="history-join"><span>Live screen</span></p>
        </div>
        <div class="live"></div>
      </div>
      <div class="output-foot">
        <p class="notice" role="status" aria-live="polite"></p>
        <button class="latest" type="button" hidden>${icon("i-latest")}Latest</button>
      </div>
    </div>
    <div class="controls">
      ${composerHtml()}
    </div>`;
  bindTerminalScreen();
}

/** @param {Snapshot} view */
function updateTerminalScreen(view) {
  if (app.dataset.screen !== "agent") return;
  const { terminal } = view;
  if (!terminal) {
    const header = view.missing;
    if (!header) return;
    if (header.error) {
      need(app, ".identity-name").textContent = header.error;
      return;
    }
    sheet.close({ restoreFocus: false });
    earlier.leave();
    savedTables.leave();
    agentModel.leave();
    drawSubagentLine(app, null, subagents);
    need(app, ".identity-folder").textContent = "Terminal gone";
    need(app, ".identity-name").textContent = `Pane ${view.route.paneId} is no longer there.`;
    need(app, ".terminals-key").hidden = true;
    need(app, ".controls").hidden = true;
    need(app, ".notice").hidden = true;
    need(app, ".bar-side").hidden = true;
    return;
  }
  need(app, ".controls").hidden = false;
  need(app, ".notice").hidden = false;
  need(app, ".bar-side").hidden = false;
  const shell = isShell(terminal);
  if (!shell) recordOpened(openedStore, terminal);
  const [output, region, note, items, gap, join] = [".output", ".history", ".history-note", ".history-items", ".history-gap", ".history-join"].map((selector) => need(app, selector));
  earlier.open(terminal.pane_id, shell ? "shell" : "agent", { output, region, note, items, gap, join });
  savedTables.open(terminal.pane_id, shell ? "shell" : "agent");
  agentModel.open(terminal.pane_id, terminal.kind);
  const { folder } = describeTerminal(terminal);
  const status = terminal.status;
  const siblings = view.workspace?.terminals ?? [];
  const switcher = hasSwitcher(siblings);
  app.dataset.kind = shell ? "shell" : "agent";
  if (status) app.dataset.agentStatus = status;
  else delete app.dataset.agentStatus;
  need(app, ".identity-folder").textContent = folder;
  showTerminalName(need(app, ".identity-name"), terminal);
  const key = need(app, ".terminals-key");
  key.hidden = !switcher;
  if (switcher) {
    need(app, ".terminals-count").textContent = terminalsLabel(siblings.length);
    key.setAttribute("aria-label", `${terminalsLabel(siblings.length)}. Switch terminal`);
  }
  drawMark(need(app, ".state-mark"), shell ? "shell" : status && Object.hasOwn(STATE_WORDS, status) ? status : "unknown");
  const word = shell ? "Shell" : `${(status && STATE_WORDS[status]) ?? status}${terminal.since && status !== "idle" ? ` · ${duration(terminal.since)}` : ""}`;
  need(app, ".state-word").textContent = word;
  drawControls(view);
}

function drawModel() {
  if (app.dataset.screen === "agent") drawControls(session.snapshot());
}

// The subagent line and the strip come and go over the output, which gives
// them the room: the text stays where it is on the screen. What changes places
// takes no tap that was on its way to what was there.
/** @param {Snapshot} view */
function drawControls({ terminal, sending }) {
  if (!terminal) return;
  const output = need(app, ".output");
  const place = () => {
    const { top, bottom } = output.getBoundingClientRect();
    const list = need(app, ".subagent-list");
    const over = [".subagent-line", ".subagent-strip"].find((selector) => !need(app, selector).hidden);
    return { top, bottom, over, listBottom: list.hidden ? top : list.getBoundingClientRect().bottom };
  };
  const before = place();
  const { scrollTop } = output;
  drawTerminalControls(app, { terminal, sending, screen: liveScreen, model: agentModel.current(), ofHelper: agentModel.ofHelper }, { keyBar, attachment, subagents });
  const after = place();
  const moved = after.top - before.top;
  if (moved) output.scrollTop = scrollTop + moved;
  if (!moved && before.over === after.over && after.listBottom >= before.listBottom) return;
  presses.partChanged({
    top: before.over === after.over ? Math.min(before.listBottom, after.listBottom) : need(app, ".bar").getBoundingClientRect().bottom,
    bottom: Math.max(before.listBottom, after.listBottom),
    textBottom: after.bottom,
    shift: Math.round(moved - (output.scrollTop - scrollTop)),
  });
}

/** @param {Snapshot} view */
function renderOutput(view) {
  const { output: { text, error }, terminal } = view;
  const output = find(app, ".output");
  const live = find(app, ".live");
  if (!output || !live) return;
  const atBottom = isAtBottom(output);
  if (text === null) {
    liveScreen = null;
    drawLive(live, error ? [`<p class="output-empty">${escapeHtml(error)}</p>`, `<a class="link-key" href="#/">${icon("i-back")}Back to agents</a>`] : [`<p class="output-empty">Reading output…</p>`]);
    agentModel.live(null, false);
    drawControls(view);
    return;
  }
  const shell = isShell(terminal ?? { kind: "" });
  const saved = savedTables.tables();
  const before = drawnLive.get(live);
  const textChanged = !before || before.text !== text || before.shell !== shell;
  if (!textChanged && before.saved === saved) return;
  drawnLive.set(live, { text, shell, saved });
  if (shell) {
    drawLive(live, shellParts(text));
    liveScreen = null;
  } else {
    const { parts, anchors, read, screen } = readLive(text, saved);
    drawLive(live, parts);
    savedTables.live(text, anchors, read);
    liveScreen = screen;
  }
  agentModel.live(liveScreen, view.watching);
  drawControls(view);
  if (atBottom || !output.dataset.seen) {
    output.scrollTop = output.scrollHeight;
    output.dataset.seen = "1";
  } else if (textChanged) {
    need(app, ".latest").hidden = false;
  }
  if (textChanged) earlier.live(text);
}

/**
 * @param {string} message
 * @param {{ error?: boolean }} [options]
 */
function notify(message, { error = false } = {}) {
  const notice = find(app, ".notice");
  if (!notice) return;
  window.clearTimeout(noteTimer);
  if (!error) noteTimer = window.setTimeout(() => (notice.textContent = ""), NOTE_MS);
  delete notice.dataset.stale;
  notice.textContent = message;
  notice.classList.toggle("is-error", error);
  notice.setAttribute("role", error ? "alert" : "status");
}

/** @param {string} text */
async function sendPrompt(text) {
  const sent = await session.sendText(text);
  if (sent.status === "ignored") return false;
  if (sent.error) {
    notify(`Not sent. ${sent.error.message} Your message is still in the box.`, { error: true });
    return false;
  }
  notify(`Sent to ${sendTarget(sent.terminal)} at ${clockTime()}`);
  return true;
}

function bindTerminalScreen() {
  const output = need(app, ".output");
  const latest = need(app, ".latest");
  const notice = need(app, ".notice");
  /** @type {HTMLFormElement} */
  const form = need(app, ".composer");
  /** @type {HTMLTextAreaElement} */
  const textarea = need(form, "textarea");

  output.addEventListener("scroll", () => {
    if (isAtBottom(output)) latest.hidden = true;
  });
  bindCopy(output, { writeText: writeClipboard, announce: notify });
  bindView(output, pictures.open);
  bindFile(output, fileSheet.open);
  output.addEventListener("click", (event) => {
    const answer = event.target instanceof Element ? event.target.closest("[data-answer]") : null;
    if (answer instanceof HTMLElement) answering.answerWith(Number(answer.dataset.answer));
    const task = event.target instanceof Element ? event.target.closest("[data-task]") : null;
    if (task instanceof HTMLElement) answering.openHelper({ name: task.dataset.taskName ?? "", row: Number(task.dataset.task) });
  });
  latest.addEventListener("click", () => {
    output.scrollTo({ top: output.scrollHeight, behavior: "smooth" });
    latest.hidden = true;
  });
  notice.addEventListener("click", () => (notice.textContent = ""));

  need(app, ".terminals-key").addEventListener("click", () => {
    const { workspace, route } = session.snapshot();
    sheet.open(workspace, route.paneId);
  });

  keyBar.attach(app, { sendKey: answering.sendKey, sendText: sendPrompt, announce: notify });
  attachment.attach(app);
  attachQuestionCard(app, answering.openQuestion);
  attachPausedCard(app, answering.showHelpers);
  attachSubagentStrip(app, answering.backToMain);
  subagents.attach();

  const fit = () => fitField(textarea);
  textarea.addEventListener("input", fit);
  textarea.addEventListener("focus", drawComposing);
  textarea.addEventListener("blur", () => app.classList.remove("is-composing"));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { sent, refused } = await attachment.send(textarea.value, sendPrompt);
    if (refused) notify(refused, { error: true });
    if (sent) {
      textarea.value = "";
      fit();
    }
  });
}

function drawComposing() {
  app.classList.toggle("is-composing", keyboardOpen && document.activeElement?.id === "message");
}

function readKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const height = viewport.height * viewport.scale;
  const following = keyboardOpen || document.activeElement?.id === "message";
  const turned = window.innerWidth !== pageWidth;
  const jumped = Math.abs(height - restingHeight) > KEYBOARD_MIN_PX;
  if (turned) keyboardOpen &&= pageWidth - height > KEYBOARD_MIN_PX;
  else if (jumped && following) keyboardOpen = height < restingHeight;
  if (turned || !following) restingHeight = height;
  else restingHeight = keyboardOpen ? Math.min(restingHeight, height) : Math.max(restingHeight, height);
  pageWidth = window.innerWidth;
  drawComposing();
}

/** @param {string} paneId */
function swapTo(paneId) {
  history.replaceState(null, "", terminalHref(paneId));
  onRouteChange();
  (find(app, ".terminals-key:not([hidden])") ?? find(app, ".output"))?.focus();
}

function renderListSoon() {
  const wait = listPresses.size ? TOUCH_SETTLE_MS : quietUntil - Date.now();
  if (wait <= 0) {
    renderList();
    return;
  }
  window.clearTimeout(deferredRender);
  deferredRender = window.setTimeout(renderListSoon, wait);
}

function render() {
  const view = session.snapshot();
  if (view.route.name === "agent") {
    updateTerminalScreen(view);
    sheet.render(view.workspace, view.route.paneId);
  } else {
    renderListSoon();
  }
}

/** @param {Snapshot} view */
function noteStaleOutput({ output }) {
  const notice = find(app, ".notice");
  if (!notice) return;
  const stale = output.error !== null && output.text !== null;
  if (stale && !notice.dataset.stale) {
    notify(`Output not updated. ${output.error} Retrying…`, { error: true });
    notice.dataset.stale = "1";
  } else if (!stale && notice.dataset.stale) {
    notify("");
  }
}

session.subscribe((change) => {
  const view = session.snapshot();
  if (change === "screen") {
    motion.keepGlows(view.agents.flatMap((agent) => (agent.agent_status === "blocked" ? agent.pane_id : [])));
    render();
    return;
  }
  renderOutput(view);
  // Read again, though it reads the same: what the model line knows holds again.
  if (view.output.text !== null && !view.output.error) agentModel.live(liveScreen, view.watching);
  noteStaleOutput(view);
});

const DEPTH = { home: 0, all: 1, agent: 2 };

/** @param {Route} route */
const hrefOf = (route) => (route.name === "agent" ? terminalHref(route.paneId) : route.name === "all" ? "#/all" : "#/");

/** @type {Route | null} */
let shownRoute = null;
/** How far down each list was when it was left, for coming back to it. */
const listTops = { home: 0, all: 0 };

function onRouteChange() {
  presses.screenChanged();
  endListPresses();
  window.clearTimeout(deferredRender);
  sheet.close({ restoreFocus: false });
  notifyPanel.close({ restoreFocus: false });
  pictures.close({ restoreFocus: false, popHistory: false });
  fileSheet.close({ restoreFocus: false, popHistory: false });
  earlier.leave();
  savedTables.leave();
  agentModel.leave();
  const from = shownRoute;
  const to = parseRoute(location.hash);
  shownRoute = to;
  if (from && from.name !== "agent") listTops[from.name] = window.scrollY;
  session.open(to);
  liveScreen = null;
  const steps = from ? DEPTH[to.name] - DEPTH[from.name] : 0;
  if (!from || !steps) {
    drawScreen(0);
    return;
  }
  const opening = steps > 0;
  const href = hrefOf(opening ? to : from);
  motion.change({ opening, href, draw: () => drawScreen(opening || to.name === "agent" ? 0 : listTops[to.name]) });
  if (!opening) find(app, `[href="${CSS.escape(href)}"]`)?.focus({ preventScroll: true });
}

/** @param {number} top how far down a list opens */
function drawScreen(top) {
  const view = session.snapshot();
  delete app.dataset.agentStatus;
  delete app.dataset.kind;
  app.classList.remove("is-composing", "is-editing-keys", "is-editing-commands");
  if (view.route.name === "agent") {
    renderTerminalScreen();
    updateTerminalScreen(view);
    renderOutput(view);
  } else {
    quietUntil = 0;
    renderList();
    window.scrollTo(0, top);
  }
  drawStatusBar();
}

const holdStill = () => {
  if (session.snapshot().route.name !== "agent") quietUntil = Date.now() + TOUCH_SETTLE_MS;
};
window.addEventListener("touchstart", holdStill, { passive: true });
window.addEventListener("touchmove", holdStill, { passive: true });
window.addEventListener("scroll", holdStill, { passive: true });
window.addEventListener("scroll", drawStatusBar, { passive: true });

// While a press on a list is down nothing on it moves, so it opens the row it
// began on. It ends with its click, or when there will be none: it scrolled,
// opened a menu, or was dragged off its row.
/** @param {PointerEvent} event */
const endListPress = ({ pointerId }) => {
  if (!listPresses.has(pointerId)) return;
  window.clearTimeout(listPresses.get(pointerId));
  listPresses.delete(pointerId);
  if (!listPresses.size) motion.unfreeze();
};
// The browser may never say how a press ended once the page was hidden or
// another screen opened.
function endListPresses() {
  for (const timer of listPresses.values()) window.clearTimeout(timer);
  listPresses.clear();
  motion.unfreeze();
}
window.addEventListener(
  "pointerdown",
  (event) => {
    if (session.snapshot().route.name === "agent" || event.button !== 0) return;
    window.clearTimeout(listPresses.get(event.pointerId));
    listPresses.set(event.pointerId, 0);
    motion.freeze();
    holdStill();
  },
  true,
);
window.addEventListener(
  "pointerup",
  (event) => {
    if (listPresses.has(event.pointerId)) listPresses.set(event.pointerId, window.setTimeout(() => endListPress(event), LIFT_TO_CLICK_MS));
  },
  true,
);
for (const end of /** @type {const} */ (["click", "contextmenu", "pointercancel"])) window.addEventListener(end, endListPress, true);

app.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const theme = target?.closest(".theme-key");
  if (theme instanceof HTMLElement) switchTheme(theme);
  const bell = target?.closest(".bell-key");
  if (bell instanceof HTMLElement) notifyPanel.open(bell);
});

notifications.subscribe(() => {
  if (session.snapshot().route.name !== "agent") renderListSoon();
});

window.visualViewport?.addEventListener("resize", readKeyboard);
window.addEventListener("hashchange", onRouteChange);
document.addEventListener("visibilitychange", () => {
  if (session.snapshot().route.name !== "agent") {
    presses.screenChanged();
    endListPresses();
    quietUntil = 0;
    renderListSoon();
  }
  if (document.visibilityState === "visible") {
    session.visible();
    notifications.refresh();
  } else session.hidden();
});

readKeyboard();
onRouteChange();
session.start(document.visibilityState === "visible");
notifications.refresh();

navigator.serviceWorker?.register("sw.js", { type: "module" }).catch(() => {});
