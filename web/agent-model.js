import { need } from "./dom.js";
import { escapeHtml } from "./html.js";
import { agentOnScreen, atRest, footerModel, hasName, hidesWho, panelModel, savedModel, shownRows, subagentsAtWork, turnClock } from "./subagents.js";

/**
 * @typedef {import("./types.js").AgentModel} AgentModel
 * @typedef {import("./types.js").Client} Client
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./subagents.js").Model} Model
 * @typedef {import("./subagents.js").Helper} Helper
 * @typedef {{ model: Model, at: number }} FooterReading
 * @typedef {{ id: string, seq: number | null, sameTurn: boolean }} MatchedSession
 * @typedef {import("./subagents.js").SavedHelper} SavedHelper
 * @typedef {{ count: number, ran: number }} Rows how many rows have a subagent's name, and the seconds the newest has run
 * @typedef {{ rows: Helper[], saved: (SavedHelper & Rows)[] }} Listing
 * @typedef {{ model: Model | null, footer: FooterReading | null, session: MatchedSession | null, at: number }} LeftMain
 */

// Atomic's footer hides the model while the agent works. The laptop then reads
// it from the agent's saved session, at most this often and only while the
// screen changes, so a change made meanwhile still shows.
const ASK_EVERY_MS = 10_000;
// How long a change can take to reach the footer the page reads.
const READ_LAG_MS = 1000;

const CLAUDE = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/;

/** @param {string} id as Atomic has it, with or without its provider */
function modelName(id) {
  const name = id.slice(id.lastIndexOf("/") + 1);
  const claude = CLAUDE.exec(name);
  if (!claude) return name;
  const [, family, major, minor] = claude;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}

const UNIT_SECONDS = { s: 1, m: 60, h: 3600 };
/** @param {string | null} time as Atomic has it: "14s", "2h 5m" */
const secondsOf = (time) => [...(time ?? "").matchAll(/(\d+)([smh])/g)].reduce((sum, [, count, unit]) => sum + Number(count) * UNIT_SECONDS[/** @type {"s" | "m" | "h"} */ (unit)], 0);

/**
 * @param {SavedHelper} helper
 * @param {Helper[]} rows
 * @returns {Rows}
 */
function rowsOf(helper, rows) {
  const its = rows.filter((row) => hasName(row, helper));
  return { count: its.length, ran: Math.min(...its.map((row) => secondsOf(row.time))) };
}

/**
 * More rows, or one that has run for less time than before: one of them may
 * be a later subagent's, which never gets the model of an earlier one of its name.
 * @param {Rows} now
 * @param {Rows} before
 */
const mayBeAnother = (now, before) => now.count > before.count || now.ran < before.ran;

/** @param {Model} model */
export function modelHtml({ id, level }) {
  const name = escapeHtml(modelName(id));
  const thinking = level ? escapeHtml(level) : "";
  return (
    `<span class="model-words" aria-hidden="true"><span class="model-name">${name}</span>${thinking ? `<span class="model-level"> · ${thinking}</span>` : ""}</span>` +
    `<span class="visually-hidden">Model ${name}${thinking ? `, thinking ${thinking}` : ""}</span>`
  );
}

/**
 * @param {HTMLElement} screen the Terminal screen
 * @param {Model | null} model
 */
export function drawAgentModel(screen, model) {
  const line = need(screen, ".agent-model");
  line.hidden = !model;
  line.innerHTML = model ? modelHtml(model) : "";
}

/**
 * The model of the agent on the open Terminal's screen: main's, or a
 * subagent's while that is shown. It is right for this turn, or null. Best
 * first, it is what the screen shows; what the footer showed just before this
 * turn, unless the session changed it since; what the laptop reads from the
 * session the screen matches, or matched earlier in this turn. What is known
 * of main waits while a subagent is shown. It also holds the models of the
 * subagents main's screen lists without one, which the laptop reads too.
 * @param {{
 *   client: Pick<Client, "readModel">,
 *   timers: { setTimeout: (run: () => void, ms: number) => number, clearTimeout: (id: number) => void, now: () => number },
 *   onChange: () => void,
 * }} options `onChange`: it changed other than by the screen
 */
export function createAgentModel({ client, timers, onChange }) {
  /** @type {string | null} */
  let paneId = null;
  /** @type {Screen | null} */
  let screen = null;
  /** @type {Model | null} */
  let model = null;
  /** @type {string | null} which agent is on screen, null for main */
  let shown = null;
  let resting = true;
  let onScreen = false;
  /** @type {FooterReading | null} what the footer showed when last seen, for the turn after it */
  let footer = null;
  /** @type {MatchedSession | null} the session matched in this turn; `sameTurn`: the page has seen every screen since */
  let session = null;
  /** @type {LeftMain | null} main's, while a subagent is shown, and when main was last seen at work */
  let main = null;
  /** @type {Listing | null} the subagents main's screen lists without their model, since they were last out of sight, and what the laptop said of them */
  let listing = null;
  let lookedAt = 0;
  /** Every change from the screen last read on will be seen. */
  let watching = false;
  let askedAt = -Infinity;
  let asking = false;
  /** The screen changed since the laptop was last asked. */
  let unasked = false;
  /** @type {number | null} */
  let timer = null;
  let opening = 0;

  function cancelTimer() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function askWhenDue() {
    if (!unasked || asking || timer !== null) return;
    const wait = askedAt + ASK_EVERY_MS - timers.now();
    if (wait <= 0) ask();
    else timer = timers.setTimeout(ask, wait);
  }

  async function ask() {
    timer = null;
    if (!paneId) return;
    const asked = { opening, shown, resting, listing, rows: listing?.rows ?? [] };
    askedAt = timers.now();
    asking = true;
    unasked = false;
    const query = !session ? {} : session.sameTurn ? { kept: session.id } : { kept: session.id, seq: session.seq };
    const answer = await client.readModel(paneId, query).catch(() => null);
    if (asked.opening !== opening) return;
    asking = false;
    if (answer && !onScreen && answer.shown === shown && asked.shown === shown && asked.resting === resting) take(answer);
    if (answer && listing && asked.listing === listing) takeListed(answer, listing, asked.rows);
    askWhenDue();
  }

  /** @param {AgentModel} answer */
  function take({ session: id, seq, model: found, age }) {
    // Two subagents with one name can change places unseen.
    session = id !== null && !resting && screen && shownRows(screen).length < 2 ? { id, seq, sameTurn: watching } : null;
    if (footer && !(found && age !== null && timers.now() - age > footer.at - READ_LAG_MS)) return;
    footer = null;
    const before = model;
    model = found;
    if (before?.id !== model?.id || before?.level !== model?.level) onChange();
  }

  /**
   * @param {AgentModel} answer
   * @param {Listing} to
   * @param {Helper[]} asked the rows when it was asked for
   */
  function takeListed({ subagents = [] }, to, asked) {
    const drawn = () => JSON.stringify(to.rows.map((row) => savedModel(row, to.rows, to.saved)));
    const before = drawn();
    to.saved = subagents.map((helper) => {
      const now = rowsOf(helper, to.rows);
      return { ...helper, ...now, model: mayBeAnother(now, rowsOf(helper, asked)) ? null : helper.model };
    });
    if (drawn() !== before) onChange();
  }

  /** @param {Screen} screen */
  function lookAtList(screen) {
    const rows = (subagentsAtWork(screen)?.helpers ?? []).filter((helper) => !helper.model);
    if (!rows.length) {
      listing = null;
      return;
    }
    listing ??= { rows, saved: [] };
    listing.rows = rows;
    for (const helper of listing.saved) {
      const now = rowsOf(helper, rows);
      if (mayBeAnother(now, helper)) helper.model = null;
      Object.assign(helper, now);
    }
  }

  /** A turn may have ended unseen: what the footer showed is no proof of the next one, the session only while herdr's count is the same. */
  function unwatched() {
    watching = false;
    footer = null;
    session = session && session.seq !== null ? { ...session, sameTurn: false } : null;
    main = null;
  }

  /** Nothing known so far holds for what is on screen now. */
  function forget() {
    model = null;
    footer = null;
    session = null;
    askedAt = -Infinity;
    cancelTimer();
  }

  /**
   * What was known of main holds again if the turn it is in began before it was
   * last seen: another could have begun, and the model changed, unseen.
   * @param {LeftMain} left
   * @param {number | null} ran how long the turn has run, null until the screen says
   */
  function backToMain(left, ran) {
    if (ran === null) return;
    if (timers.now() - ran < left.at) ({ model, footer, session } = left);
    main = null;
  }

  /** @param {boolean} changed */
  function look(changed) {
    if (!paneId || !screen) return;
    lookAtList(screen);
    if (hidesWho(screen)) return;
    const now = agentOnScreen(screen);
    if (now !== shown) {
      if (shown === null && !resting && watching) main ??= { model, footer, session, at: lookedAt };
      forget();
    }
    shown = now;
    const rests = atRest(screen);
    if (rests !== resting) {
      model = footer?.model ?? null;
      session = null;
      askedAt = -Infinity;
      cancelTimer();
    }
    resting = rests;
    if (main && shown === null) backToMain(main, turnClock(screen));
    lookedAt = timers.now();
    const read = footerModel(screen);
    if (rests) footer = read && watching ? { model: read, at: timers.now() } : null;
    const drawn = read ?? panelModel(screen);
    onScreen = drawn !== null;
    if (drawn) model = drawn;
    unasked = (!onScreen || listing !== null) && (unasked || changed);
    if (unasked) askWhenDue();
    else if (onScreen) cancelTimer();
  }

  function leave() {
    forget();
    opening++;
    paneId = null;
    screen = null;
    shown = null;
    main = null;
    listing = null;
    resting = true;
    onScreen = false;
    watching = false;
    asking = false;
    unasked = false;
  }

  return {
    /**
     * This Terminal's screen is open; may be repeated while it stays open.
     * @param {string} pane
     * @param {string} kind only an Atomic agent has a model here
     */
    open(pane, kind) {
      if (paneId !== null && (kind !== "atomic" || pane !== paneId)) leave();
      if (kind !== "atomic" || paneId === pane) return;
      paneId = pane;
      look(true);
    },

    /**
     * @param {Screen | null} read the Live screen as just read, which may be before it is known whose it is
     * @param {boolean} seesAll whether every change to it from now on will be seen
     */
    live(read, seesAll) {
      const changed = read !== screen;
      if (!changed && watching && seesAll) return;
      if (!seesAll) unwatched();
      screen = read;
      watching = seesAll;
      look(changed);
    },

    /** The Live screen can have changed unseen, by the time it is read again. */
    lost() {
      if (!paneId) return;
      opening++;
      asking = false;
      unwatched();
      askedAt = -Infinity;
      cancelTimer();
      unasked = true;
      const known = model !== null || listing?.saved.some((helper) => helper.model);
      listing = null;
      if (!known) return;
      model = null;
      onChange();
    },

    current: () => (screen && hidesWho(screen) ? null : model),
    /** @param {Helper} helper as main's screen lists it */
    ofHelper: (helper) => helper.model ?? (listing && savedModel(helper, listing.rows, listing.saved)),
    leave,
  };
}
