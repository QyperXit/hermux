import { MAX_ANCHOR_CHARS, MAX_ANCHORS } from "./pipe-table.js";

/**
 * @typedef {import("./types.js").Client} Client
 * @typedef {import("./pipe-table.js").PipeTable} PipeTable
 * @typedef {{ setTimeout: (run: () => void, ms: number) => number, clearTimeout: (id: number) => void }} Timeouts
 */

// Atomic saves a message when it ends, so the store is asked once the screen stays still this long.
const SETTLE_MS = 1500;
const MAX_TABLES = 20;
/** @type {PipeTable[]} */
const NONE = [];

/** @param {PipeTable} table */
const tableKey = (table) => JSON.stringify(table);

/**
 * @param {{ client: Pick<Client, "readSavedTables">, timers: Timeouts, onFound: () => void }} options
 */
export function createSavedTables({ client, timers, onFound }) {
  /** @type {string | null} */
  let paneId = null;
  /** @type {{ text: string, anchors: string[], read: PipeTable[] } | null} */
  let shown = null;
  let found = NONE;
  /** @type {Map<string, string>} */
  let askedOn = new Map();
  let askedBefore = false;
  let asking = false;
  let opening = 0;
  /** @type {number | null} */
  let timer = null;

  const unasked = () =>
    shown ? [...new Set(shown.anchors)].filter((anchor) => anchor.length <= MAX_ANCHOR_CHARS && askedOn.get(anchor) !== shown?.text) : [];

  function cancelSettle() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  function schedule() {
    cancelSettle();
    if (!paneId || !unasked().length) return;
    if (askedBefore) timer = timers.setTimeout(ask, SETTLE_MS);
    else ask();
  }

  async function ask() {
    timer = null;
    if (asking) {
      schedule();
      return;
    }
    const pane = paneId;
    const asked = opening;
    const text = shown?.text;
    const anchors = unasked()
      .sort((a, b) => Number(askedOn.has(a)) - Number(askedOn.has(b)))
      .slice(0, MAX_ANCHORS);
    if (!pane || text === undefined || !anchors.length) return;
    askedBefore = true;
    asking = true;
    /** @type {PipeTable[]} */
    let answer;
    try {
      answer = (await client.readSavedTables(pane, anchors)).tables;
    } catch {
      answer = [];
    } finally {
      if (asked === opening) asking = false;
    }
    if (asked !== opening) return;
    const known = new Set(found.map(tableKey));
    const answered = new Set(answer.map(tableKey));
    for (const anchor of anchors) askedOn.set(anchor, text);
    if (answer.every((table) => known.has(tableKey(table)))) return;
    const reading = new Set(shown?.read.map(tableKey));
    found = [...answer, ...found.filter((table) => !answered.has(tableKey(table)))].filter(
      (table, index) => index < MAX_TABLES || reading.has(tableKey(table)),
    );
    onFound();
  }

  function leave() {
    cancelSettle();
    opening++;
    paneId = null;
    shown = null;
    found = NONE;
    askedOn = new Map();
    askedBefore = false;
    asking = false;
  }

  return {
    /**
     * @param {string} pane
     * @param {"agent" | "shell"} kind
     */
    open(pane, kind) {
      if (kind === "shell" || (paneId !== null && pane !== paneId)) leave();
      if (kind === "shell" || paneId === pane) return;
      paneId = pane;
      schedule();
    },

    /**
     * @param {string} text the Live screen
     * @param {string[]} anchors anchors of drawn tables no saved table reads yet
     * @param {PipeTable[]} [read] the saved tables the drawn tables are read from
     */
    live(text, anchors, read = []) {
      shown = { text, anchors, read };
      schedule();
    },

    /** The saved tables found so far, newest first; a new array when more are found. */
    tables: () => found,
    leave,
  };
}
