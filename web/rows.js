import { describe } from "./home.js";
import { escapeHtml, icon } from "./html.js";
import { terminalHref } from "./routes.js";
import { lineErrorText, markHtml, tellApart, terminalOfAgent } from "./terminals.js";

/**
 * @typedef {import("./types.js").Agent} Agent
 * @typedef {import("./home.js").Home} Home
 * @typedef {import("./projects.js").Project} Project
 * @typedef {import("./projects.js").ProjectTerminal} ProjectTerminal
 */

/** @param {unknown} sinceMs */
export function duration(sinceMs) {
  if (typeof sinceMs !== "number" || !sinceMs) return "";
  const minutes = Math.floor((Date.now() - sinceMs) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
// A stop that ends no sentence: a list's "1." or "a.", an initial, "e.g.", "vs.".
const NOT_AN_END = /(?:^\W*\w{1,2}|(?:^|[\s,(])(?:\w|vs|etc|approx|Dr|Mr|Mrs|Ms))\.\s*$/;

// Emphasis round whole words; `code` first, so that nothing in it counts. An
// underscore pair needs a space or a mark inside, as __init__ is a name.
const EMPHASIS = /`[^`]*`|(?<=^|[\s("'“‘«[])(?:(\*{1,3})(?=[^\s*])([^*]*)(?<=[^\s*])\1|(_{1,3})(?=[^\s_])([^_]*[\s.!?][^_]*)(?<=[^\s_])\3)(?=$|[\s.,;:!?)\]"'”’»])/g;
const ENCLOSED = /"[^"]*"|“[^“”]*”|«[^«»]*»|`[^`]*`|\((?:[^()]|\([^()]*\))*\)|\[[^[\]]*\]|(?<!\w)(?:'[^']*'|‘[^‘’]*(?:’\w[^‘’]*)*’)(?!\w)/g;
// A quote's or bracket's own marks, all but the full stop it closes with.
const ENCLOSED_MARK = /[?？]|[.!](?=..)/g;
// What can follow the mark that ends a sentence, up to the next space.
const AFTER_END = /[.!?)\]}"'”’»*_`]/;

/** @param {string} marks */
const hide = (marks) => ",".repeat(marks.length);

/**
 * `word` with only the marks at its end: one inside is part of an address, a
 * file name or a version.
 * @param {string} word
 */
function endMarks(word) {
  let end = word.length;
  while (end > 0 && AFTER_END.test(word[end - 1])) end--;
  return word.slice(0, end).replace(/[.!?]/g, hide) + word.slice(end);
}

/**
 * The first sentence of `text` that asks something, else its first sentence.
 * @param {string} text
 */
export function askingSentence(text) {
  const words = text.trim().replace(EMPHASIS, (all, _, starred, __, scored) => starred ?? scored ?? all);
  const plain = words
    .replace(ENCLOSED, (part) => part.replace(ENCLOSED_MARK, hide))
    // "Proceed?(y/n)" is one sentence, its choices and all.
    .replace(/(?<=[?？])\([^()]*\)/g, (choices) => ")".repeat(choices.length))
    .replace(/\S+/g, endMarks);
  let start = 0;
  let first = "";
  for (const { segment, index } of sentences.segment(plain)) {
    const end = index + segment.length;
    if (NOT_AN_END.test(segment) && end < plain.length) continue;
    if (/[?？]/.test(plain.slice(start, end))) return words.slice(start, end).trim();
    first ||= words.slice(start, end).trim();
    start = end;
  }
  return first;
}

/**
 * What an agent that needs you asks, as home shows it.
 * @param {Agent} agent
 */
const askOf = (agent) => askingSentence(agent.question ?? "") || agent.latest_line || lineErrorText(agent) || "Needs you";

const BIG_MAX = 45;
const BIG_WORD_MAX = 11;
const MIDDLE_MAX = 110;
const MIDDLE_WORD_MAX = 17;

/**
 * How large the top question is set: the longer it or its longest word, the smaller.
 * @param {string} ask
 */
function askSize(ask) {
  const word = Math.max(...ask.split(/\s+/).map((each) => each.length));
  if (ask.length <= BIG_MAX && word <= BIG_WORD_MAX) return "big";
  return ask.length <= MIDDLE_MAX && word <= MIDDLE_WORD_MAX ? "middle" : "small";
}

/**
 * @param {string} name
 * @param {string} tag what tells it apart, if anything needs to
 */
const nameHtml = (name, tag) => `<span class="name"><span class="name-folder">${escapeHtml(name)}</span>${tag ? ` <small class="name-tag">${escapeHtml(tag)}</small>` : ""}</span>`;

/**
 * Each agent's name as home shows it: its folder, with a session or tab name
 * only where another agent listed has the same folder.
 * @param {Agent[]} agents
 * @returns {Map<Agent, string>}
 */
function nameHtmls(agents) {
  const folders = agents.map((agent) => describe(agent).folder);
  /** @type {Map<Agent, string>} */
  const names = new Map();
  for (const folder of new Set(folders)) {
    const alike = agents.filter((_, i) => folders[i] === folder);
    const tags = alike.length > 1 ? tellApart(alike.map(terminalOfAgent)) : [];
    alike.forEach((agent, i) => names.set(agent, nameHtml(folder, tags[i])));
  }
  return names;
}

// `data-move` names what a row is about, so motion.js finds it again after a redraw.
/** @param {Agent} agent @param {string} className */
const linkTo = (agent, className) => `<a class="${className}" href="${terminalHref(agent.pane_id)}" data-move="${escapeHtml(agent.pane_id)}"`;

/** @param {Home} home */
export function homeBodyHtml({ blocked, finished, paused, working, unclear, idle }) {
  const names = nameHtmls([...blocked, ...finished, ...paused, ...working, ...unclear, ...idle]);
  const [first, ...others] = blocked;
  /** @type {[string, Agent[]][]} */
  const rest = [["done", finished], ["paused", paused], ["working", working], ["unknown", unclear], ["idle", idle]];
  const rows = rest.flatMap(([state, agents]) => agents.map((agent) => `${linkTo(agent, `row row-${state}`)}>${markHtml(state)} ${names.get(agent)}</a>`));
  const top = first
    ? `<h2 class="visually-hidden">Needs you</h2>
    ${linkTo(first, "hero")} data-asks>
      <span class="hero-name">${markHtml("blocked")} ${names.get(first)}</span>
      <span class="hero-ask" data-size="${askSize(askOf(first))}">${escapeHtml(askOf(first))}</span>
      <span class="hero-go">${icon("i-right")}</span>
    </a>`
    : `<p class="calm" data-move="calm">Nothing needs you</p>`;
  return `
    ${top}
    ${others.map((agent) => `${linkTo(agent, "asking")} data-asks>${markHtml("blocked")} ${names.get(agent)}<span class="asking-text">${escapeHtml(askOf(agent))}</span></a>`).join("")}
    ${rows.length ? `<h2 class="visually-hidden">Other agents</h2><div class="rows">${rows.join("")}</div>` : ""}`;
}

/** @param {ProjectTerminal} terminal */
const projectTerminalHtml = ({ terminal, state, label, place }) =>
  `<a class="project-terminal" href="${terminalHref(terminal.pane_id)}">${markHtml(state)} ${nameHtml(label, place)}</a>`;

/** @param {Project} project */
export function projectHtml({ folder, name, terminals }) {
  const [only, ...more] = terminals;
  const body = more.length
    ? `<h2 class="project-name">${escapeHtml(name)}</h2><div class="project-terminals" role="group" aria-label="${escapeHtml(name)}">${terminals.map(projectTerminalHtml).join("")}</div>`
    : `<h2><a class="project-only" href="${terminalHref(only.terminal.pane_id)}">${markHtml(only.state)} <span class="name">${escapeHtml(name)}</span></a></h2>`;
  return `<li class="project" data-move="${escapeHtml(folder)}">${body}</li>`;
}
