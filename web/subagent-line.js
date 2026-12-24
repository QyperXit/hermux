import { modelHtml } from "./agent-model.js";
import { find, findAll, need } from "./dom.js";
import { icon } from "./html.js";
import { createPopover } from "./popover.js";
import { markHtml } from "./terminals.js";

/**
 * @typedef {import("./subagents.js").AtWork} AtWork
 * @typedef {import("./subagents.js").Helper} Helper
 * @typedef {import("./subagents.js").HelperState} HelperState
 * @typedef {ReturnType<typeof createSubagentList>} SubagentList
 */

export const lineHtml = () => `
    <button class="subagent-line" type="button" aria-expanded="false" aria-controls="subagent-list" hidden><span class="state-mark" aria-hidden="true"></span><span class="subagent-line-words"></span>${icon("i-chevron-down")}</button>`;

// Focusable, so that Esc still closes it after a tap on it.
export const listHtml = () => `<ul class="subagent-list" id="subagent-list" tabindex="-1" role="list" aria-label="Subagents" hidden></ul>`;

const ROW = `<li class="subagent-row"><span class="state-mark" aria-hidden="true"></span><span class="subagent-name"></span><span class="subagent-state"></span><span class="subagent-task"></span><span class="subagent-model"></span></li>`;

/** @param {{ page: () => HTMLElement }} options `page`: the Terminal screen it is on */
export const createSubagentList = ({ page }) =>
  createPopover({
    page,
    buttonSelector: ".subagent-line",
    popoverSelector: ".subagent-list",
    first: () => need(page(), ".subagent-line"),
    escapeFrom: ".bar, .subagent-line, .output-wrap, .controls",
  });

/**
 * Draws home's mark for `state`, unless it is there already: a new one would
 * start its pulse again.
 * @param {HTMLElement} slot
 * @param {string} state
 */
export function drawMark(slot, state) {
  if (slot.dataset.state === state) return;
  slot.dataset.state = state;
  slot.innerHTML = markHtml(state);
}

// Home has no mark for a subagent that hasn't started: it rests, as an idle one does.
/** @param {HelperState} state */
const markOf = (state) => (state === "queued" ? "idle" : state);

/**
 * @param {HTMLElement} element
 * @param {string} text
 */
function drawText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/** @param {number} count */
const subagents = (count) => `${count} subagent${count === 1 ? "" : "s"}`;

/**
 * @param {AtWork} atWork
 * @returns {{ state: HelperState, words: string } | null}
 */
function lineOf({ helpers, asking, unseen }) {
  const asker = helpers.find((helper) => helper.state === "blocked");
  if (asking === 1) return { state: "blocked", words: `${asker?.name ?? "A subagent"} needs you` };
  if (asking) return { state: "blocked", words: `${subagents(asking)} need you` };
  for (const state of /** @type {const} */ (["working", "paused", "queued"])) {
    const count = helpers.filter((helper) => helper.state === state).length;
    if (count) return { state, words: `${unseen === 0 ? "" : "At least "}${subagents(count)} ${state}` };
  }
  return null;
}

/**
 * @param {HTMLElement} row
 * @param {Helper} helper
 */
function drawRow(row, { name, task, state, doing, time, model }) {
  drawMark(need(row, ".state-mark"), markOf(state));
  drawText(need(row, ".subagent-name"), name);
  drawText(need(row, ".subagent-state"), time ? `${doing} · ${time}` : doing);
  drawText(need(row, ".subagent-task"), task ?? "");
  const shown = need(row, ".subagent-model");
  shown.hidden = !model;
  shown.innerHTML = model ? modelHtml(model) : "";
}

/**
 * @param {HTMLElement} list
 * @param {AtWork} atWork
 */
function drawList(list, { helpers, unseen }) {
  find(list, ".subagent-more")?.remove();
  const rows = findAll(list, ".subagent-row");
  for (const row of rows.slice(helpers.length)) row.remove();
  for (let missing = helpers.length - rows.length; missing > 0; missing--) list.insertAdjacentHTML("beforeend", ROW);
  findAll(list, ".subagent-row").forEach((row, i) => drawRow(row, helpers[i]));
  if (unseen !== 0) list.insertAdjacentHTML("beforeend", `<li class="subagent-more">${unseen ? `${unseen} more` : "More"} out of view on the laptop</li>`);
}

/**
 * @param {HTMLElement} screen the Terminal screen, its line and list drawn
 * @param {AtWork | null} atWork
 * @param {SubagentList} list
 */
export function drawSubagentLine(screen, atWork, list) {
  const line = need(screen, ".subagent-line");
  const says = atWork && lineOf(atWork);
  if (!atWork || !says) {
    if (line.hidden) return;
    list.close({ focus: false });
    if (line.ownerDocument.activeElement === line) need(screen, ".output").focus({ preventScroll: true });
    line.hidden = true;
    return;
  }
  line.hidden = false;
  drawMark(need(line, ".state-mark"), markOf(says.state));
  drawText(need(line, ".subagent-line-words"), says.words);
  drawList(need(screen, ".subagent-list"), atWork);
}
