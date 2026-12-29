import { CURSOR_MARK, isCursorMark, movesTo } from "./agent-question.js";
import { AGENT_RULE, FOOTER, PROMPT, RUN_LIST_MORE, focusedRuns, isRule, isUsage } from "./screen.js";
import { matchKey } from "./wrap.js";

/**
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ id: string, level: string | null }} Model as Atomic has it: "anthropic/claude-opus-5-6", "medium"
 * @typedef {{ cursor: boolean, nested: boolean, mark: string, name: string, model?: Model, task: string | null, state: string | null }} PanelRow
 * @typedef {{ focused: boolean, rows: PanelRow[] }} AgentPanel
 * @typedef {{ name: string, task: string | null, state: string | null }} ShownAgent
 * @typedef {{ name: string | null, task: string | null, question: string | null }} Waiting
 * @typedef {{ names: string[] }} Paused
 * @typedef {{ cursor: boolean, mark: string, name: string, task: string | null, state: string | null, at: number }} TaskRow
 * @typedef {"blocked" | "working" | "paused" | "queued"} HelperState
 * @typedef {{ name: string, task: string | null, state: HelperState, doing: string, time: string | null, model: Model | null }} Helper `doing`: its state in words
 * @typedef {{ name: string, task: string | null, model: Model | null, relaunched?: boolean }} SavedHelper `relaunched`: unless it is surely in its first run; as Atomic's saved session has it: its first task, whole, and a model once it is certain
 * @typedef {{ helpers: Helper[], asking: number, unseen: number | null }} AtWork `unseen`: how many more Atomic has that its panel doesn't show, null when it doesn't say how many
 */

// Atomic 0.10's agent panel: one row per agent, "  ● main" first, then
// "  ◆ asker  ‹model›  ‹its task›  needs input · 12s" (no model column on a
// narrow pane), a subagent's shells indented under it ("    ⧗ shell  sleep 200
// 10s"); "∀ " before the selected row while the panel is focused. ◆ waits
// for an answer, ◯ runs (main's ◯ while a subagent is shown), ● is the one on
// screen or done, ‖ paused, ◌ waiting on a call, ✗ failed.
const PANEL_ROW = /^(∀ | {2})( {2})?([^\s\w]) (\S+)(?: {2,}(\S.*?))?\s*$/u;
// Its model column, "anthropic/claude-opus-5-6 high".
const PANEL_MODEL = /^(\S+\/\S+)(?: (\S+))?$/;
const WAITS = "◆";
// Atomic's footer at rest, "anthropic/claude-opus-5-6  high • ~/folder" or
// "(anthropic) claude-opus-5-6 high • ~/folder"; the "•" is gone when a narrow
// pane cuts the model or level short.
const FOOTER_MODEL = /^(?:\(\S+\) )?(\S+)(?: +(\S+))? •/;
const NO_MODEL = "no-model";
// The footer counts subagents waiting: "esc to pause · ↓ 2 agents · 1 needs input
// · ? keys" (0.9.90's count of runs had no "↓ N agents").
const NEEDS_INPUT = / · ↓ \d+ agents? · (\d+) needs input\b/;
// /tasks, drawn on its ▔ edge in the prompt box's place: " Tasks  1 needs
// input · 1 working · …" on top, a waiting row " ❯ ◆ asker  …" with the cursor.
const TASKS_TITLE = /^ Tasks {2}\S/;
const TASKS_WAITING = new RegExp(String.raw`^ (?:${CURSOR_MARK}| ) ◆ (\S+)`);
// A subagent's call in the main chat while it waits: " ! Agent(asker · ‹task›)"
// (since 0.10.3 "◆ Agent(") over "   ⎿  Needs input · ‹its question›" (since
// 0.10.20 with " (ctrl+o to expand)" after it).
const AGENT_CALL = /^ [!◆] Agent\((\S+) · /;
const NEEDS_INPUT_ROW = /^ {3}⎿ {2}Needs input · (\S.*?)(?: \(ctrl\+o to expand\))?\s*$/;
const LIST_CLOSED = "Atomic's list of agents changed while moving to that agent. Check the screen and try again.";
const DRAFT = "Atomic's prompt has a draft in it, so the arrow keys won't reach its list of agents. Send or clear it first.";
// The prompt with nothing typed: empty, or a placeholder naming the subagent on screen.
const EMPTY_PROMPT = /^\s*❯\s*(?:(?:Message|Answer) @\S+…|Message @\S+ to wake it…|Paused · send to continue|Stopped · send to resume)?\s*$/;
// Main's turn over, "∀ Snorkeled for 1s · ↓ 35 tokens" (or, on a session
// Atomic 0.10.26 has just restored, no turn line at all), and its footer at rest
// ("esc to interrupt · …" while it works); with no panel rows left the footer
// ends "· /tasks to see subagents · ? keys".
const ENDED_TURN = /^\s*∀ \p{Lu}[\p{L}'-]* for \d+(?:s|m \d+s|h \d+m)(?: · [↑↓] [\d.]+[kmbtKMB]? tokens)?\s*$/u;
const BUSY_FOOTER = /^\s*esc to /;
// How long the turn has run so far: "∀ Biffing… (25s)", "(1m 3s · ↑ 55 tokens)", "(2h 5m · …)".
const TURN_CLOCK = /^\s*∀ \S.* \((?=\d)(?:(\d+)h ?)?(?:(\d+)m ?)?(?:(\d+)s)?(?: · [^()]+)?\)\s*$/;
const SEE_SUBAGENTS = / · \/tasks to see subagents · \? keys\s*$/;
export const ASKING = /^needs input\b/;
export const PAUSED = /^paused\b/;
const ENDED = /^(?:done|failed|stopped)\b/;
// Since Atomic 0.11 a helper waiting for a free slot: "○ scribe  ‹task›  queued".
const QUEUED = /^queued\b/;
// A /tasks row, " ❯ ‖ asker  ‹model›  ‹task›  paused · 25s", and its title's counts.
const TASKS_ROW = new RegExp(String.raw`^ (${CURSOR_MARK}| ) (\S) (\S+)(?: {2,}(\S.*?))?\s*$`, "u");
const TASKS_COUNTS = /^ Tasks {2}(\S.*?)\s*$/;
const TASKS_GONE = "Atomic's /tasks list isn't on screen. Tap Show helpers first.";
const TASKS_CHANGED = "Atomic's /tasks list changed. Check it and tap the helper again.";

/**
 * @param {string} text
 * @returns {PanelRow | null}
 */
function panelRow(text) {
  if (RUN_LIST_MORE.test(text)) return null;
  const row = PANEL_ROW.exec(text);
  if (!row) return null;
  const [, cursor, nested, mark, name, rest] = row;
  const columns = rest ? rest.split(/ {2,}/) : [];
  const model = columns.length > 2 ? PANEL_MODEL.exec(columns[0]) : null;
  return {
    cursor: cursor === "∀ ",
    nested: Boolean(nested),
    mark,
    name,
    ...(model && { model: { id: model[1], level: model[2] ?? null } }),
    task: columns.length >= 2 ? columns[columns.length - 2] : null,
    state: columns.length ? columns[columns.length - 1] : null,
  };
}

/** @param {string[]} texts */
function panelOf(texts) {
  const rows = texts.flatMap((text) => panelRow(text) ?? []);
  return rows.some((row) => row.name === "main" && !row.nested) ? rows : null;
}

/**
 * @param {Screen} screen
 * @returns {number}
 */
const footerAt = ({ rows }) => rows.reduce((found, row, i) => (row.chrome && FOOTER.test(row.text) ? i : found), -1);

// Atomic 0.10's agent panel: focused in the prompt box's place, or under the
// footer. Null when the screen shows none (an older Atomic's list of runs
// has no main row).
/**
 * @param {Screen} screen
 * @returns {AgentPanel | null}
 */
export function agentPanel(screen) {
  const focused = focusedRuns(screen);
  if (focused) {
    const rows = panelOf(focused);
    return rows && { focused: true, rows };
  }
  const footer = footerAt(screen);
  if (footer < 0) return null;
  const rows = panelOf(screen.rows.slice(footer + 1).map((row) => row.text));
  return rows && { focused: false, rows };
}

/** @param {PanelRow} row */
const waits = (row) => !row.nested && row.mark === WAITS;

/**
 * @param {Screen} screen
 * @returns {{ at: number, name: string, parts: string[] } | null}
 */
function agentRule({ rows }) {
  const at = rows.findIndex((row, i) => row.chrome && AGENT_RULE.test(row.text) && PROMPT.test(rows[i + 1]?.text ?? ""));
  const rule = at < 0 ? null : AGENT_RULE.exec(rows[at].text);
  return rule && { at, name: rule[1], parts: rule[2].split(" · ") };
}

// Which subagent is on the main screen, the same from one read to the next
// and not the same for two with one name: its name and task. Null for main.
/** @param {Screen} screen */
export function agentOnScreen(screen) {
  const rule = agentRule(screen);
  return rule && `${rule.name} · ${rule.parts[0]}`;
}

// A panel row's state column: "needs input · 12s", "paused · 18s", "queued",
// "waiting on bash · 1m", or while it runs its time and tokens ("14s · ↓ 52.3k
// tokens", "running" at first), and how many messages wait for it (" · 2 queued").
const STATE_COLUMN = /^(?:(needs input|paused|queued|running|stopping|waiting(?: on [^·]+?)?|done|failed|stopped)(?: · |$))?(?:(\d+[smh](?: \d+[ms])?)(?: · |$))?(?:↓ \S+ tokens(?: · |$))?(?:\d+ queued)?$/;
/** @type {Record<string, [HelperState, string]>} */
const HELPER_STATES = { "needs input": ["blocked", "Needs you"], paused: ["paused", "Paused"], queued: ["queued", "Queued"], stopping: ["working", "Stopping"], running: ["working", "Working"] };
const AGENTS_COUNT = / · ↓ (\d+) agents?\b/;

/**
 * @param {PanelRow} row
 * @returns {Helper | "finished" | null} null when its state can't be told
 */
function helperOf({ name, task, state, model }) {
  const column = state ? STATE_COLUMN.exec(state) : null;
  if (!column) return null;
  const [, word = "running", time = null] = column;
  if (ENDED.test(word)) return "finished";
  const [kind, doing] = HELPER_STATES[word] ?? ["working", `${word[0].toUpperCase()}${word.slice(1)}`];
  return { name, task, state: kind, doing, time, model: model ?? null };
}

// Main's subagents that are at work, waiting for you, paused or queued, as
// Atomic's agent panel shows them while main is on screen. It shows a few rows
// and its footer counts them all, so what it leaves out is known to be there.
// Null when there is none, or no panel to read.
/**
 * @param {Screen} screen
 * @returns {AtWork | null}
 */
export function subagentsAtWork(screen) {
  const panel = agentPanel(screen);
  if (!panel || agentRule(screen)) return null;
  const read = panel.rows.filter((row) => !row.nested && row.name !== "main" && row.name !== "shell").map(helperOf);
  const helpers = read.filter((each) => each !== null && each !== "finished");
  const footer = screen.rows[footerAt(screen)]?.text ?? "";
  const listed = AGENTS_COUNT.exec(footer);
  const cut = read.includes(null) || screen.rows.some((row) => row.chrome && RUN_LIST_MORE.test(row.text));
  const unseen = listed ? Math.max(0, Number(listed[1]) - read.filter(Boolean).length) : cut ? null : 0;
  const asking = Math.max(helpers.filter((helper) => helper.state === "blocked").length, Number(NEEDS_INPUT.exec(footer)?.[1] ?? 0));
  return helpers.length || asking ? { helpers, asking, unseen } : null;
}

/** @param {string} shown */
const uncut = (shown) => shown.replace(/(?:…|\.\.\.)$/, "");

// Atomic cuts a row's name and task to fit ("…" or "..."), the task anew
// whenever the row's time takes more room, or to its first sentence.
/**
 * @param {{ name: string }} row
 * @param {{ name: string }} saved
 */
export const hasName = ({ name }, saved) => (uncut(name) === name ? saved.name === name : matchKey(saved.name).startsWith(matchKey(uncut(name))));

// Whether a row can be this saved helper's. One started again can say
// anything: resumed with a message, its row shows that and its record keeps
// its first task.
/**
 * @param {Helper} row
 * @param {SavedHelper} saved
 */
const mayBeRow = (row, saved) => hasName(row, saved) && (saved.relaunched || matchKey(saved.task ?? "").startsWith(matchKey(uncut(row.task ?? ""))));

// A panel row's model: that of the saved helpers it can be, once those that
// another row must be are left out; null unless they all have one. Null too
// for a queued row, or with more rows of its name than saved helpers: the
// record of one started again is written only as it starts.
/**
 * @param {Helper} row
 * @param {Helper[]} rows all those listed without a model; Atomic can have more out of view
 * @param {SavedHelper[]} saved every unfinished one with the name of a row
 */
export function savedModel(row, rows, saved) {
  const named = rows.filter((other) => other.name === row.name);
  if (row.state === "queued" || named.length > saved.filter((helper) => hasName(row, helper)).length) return null;
  let canBe = named.map((other) => ({ other, helpers: saved.filter((helper) => mayBeRow(other, helper)) }));
  for (const _ of named) {
    const sure = canBe.filter(({ other, helpers }) => helpers.length === 1 && other.state !== "queued");
    canBe = canBe.map((each) => ({ ...each, helpers: each.helpers.filter((helper) => !sure.some((one) => one.other !== each.other && one.helpers[0] === helper)) }));
  }
  const own = canBe.find(({ other }) => other.task === row.task && other.state === row.state)?.helpers ?? [];
  const [model = null, ...others] = own.map((helper) => helper.model);
  return others.every((other) => other?.id === model?.id && other?.level === model?.level) ? model : null;
}

// The subagent on the main screen, named by the prompt box's top rule
// ("asker · ‹task› · needs input"); null while it is main's.
/**
 * @param {Screen} screen
 * @returns {ShownAgent | null}
 */
export function shownAgent(screen) {
  const rule = agentRule(screen);
  if (!rule) return null;
  const { at, name, parts } = rule;
  const panel = screen.rows.slice(at).flatMap((row) => (row.chrome ? (panelRow(row.text) ?? []) : []));
  const listed = panel.filter((row) => !row.nested && row.name === name);
  if (listed.length === 1 && listed[0].state) return { name, task: listed[0].task ?? parts[0], state: listed[0].state };
  return { name, task: parts[0], state: parts.length > 1 ? parts[parts.length - 1] : null };
}

// The model and thinking level of the agent on the main screen, from Atomic's
// footer, which shows them only at rest. Null while it hides or cuts them.
/**
 * @param {Screen} screen
 * @returns {Model | null}
 */
export function footerModel(screen) {
  const footer = footerAt(screen);
  const found = footer < 0 ? null : FOOTER_MODEL.exec(screen.rows[footer].text);
  return found && found[1] !== NO_MODEL ? { id: found[1], level: found[2] ?? null } : null;
}

// The rows of Atomic's agent panel that may be the subagent on the main screen: those with its name.
/** @param {Screen} screen */
export function shownRows(screen) {
  const rule = agentRule(screen);
  return rule ? (agentPanel(screen)?.rows ?? []).filter((row) => !row.nested && row.name === rule.name) : [];
}

// The model of the subagent on the main screen from its panel row, unless another with its name has another model.
/**
 * @param {Screen} screen
 * @returns {Model | null}
 */
export function panelModel(screen) {
  const [model, ...others] = shownRows(screen).map((row) => row.model);
  return model && others.every((other) => other?.id === model.id && other.level === model.level) ? model : null;
}

/**
 * @param {Screen} screen
 * @param {string} name
 */
function questionOf({ rows }, name) {
  let question = null;
  rows.forEach((row, i) => {
    const call = AGENT_CALL.exec(row.text);
    const asks = call && call[1] === name ? NEEDS_INPUT_ROW.exec(rows[i + 1]?.text ?? "") : null;
    if (asks) question = asks[1];
  });
  return question;
}

// A subagent waiting for an answer, as Atomic 0.10 shows it: the first ◆ row
// of its agent panel or of /tasks, or failing those only the footer's count
// (no name). Its question when the main chat shows it. Null when none waits.
/**
 * @param {Screen} screen
 * @returns {Waiting | null}
 */
export function waitingSubagent(screen) {
  const row = agentPanel(screen)?.rows.find(waits);
  if (row) return { name: row.name, task: row.task, question: questionOf(screen, row.name) };
  const list = tasksList(screen);
  const tasks = list ? screen.rows.slice(list.start, list.end) : [];
  const listed = tasks.map((each) => TASKS_WAITING.exec(each.text)).find(Boolean);
  if (listed) return { name: listed[1], task: null, question: questionOf(screen, listed[1]) };
  const footer = footerAt(screen);
  const count = footer < 0 ? null : NEEDS_INPUT.exec(screen.rows[footer].text);
  return count && Number(count[1]) > 0 ? { name: null, task: null, question: null } : null;
}

// What a waiting subagent's agent says on home and in a notification:
// "asker needs you: Which roof should the shed get?".
/** @param {Waiting} waiting */
export const waitingLine = ({ name, question }) => `${name ?? "A subagent"} needs you${question ? `: ${question}` : ""}`;

/** @param {Screen} screen */
const tasksList = ({ rows, list }) => (list && TASKS_TITLE.test(rows[list.start]?.text ?? "") ? list : null);

// The rows of /tasks where Atomic draws it, or null.
/**
 * @param {Screen} screen
 * @returns {TaskRow[] | null}
 */
export function taskRows(screen) {
  const list = tasksList(screen);
  if (!list) return null;
  return screen.rows.slice(list.start, list.end).flatMap((row, i) => {
    const found = TASKS_ROW.exec(row.text);
    if (!found) return [];
    const columns = found[4] ? found[4].split(/ {2,}/) : [];
    return [{ cursor: isCursorMark(found[1]), mark: found[2], name: found[3], task: columns.length >= 2 ? columns[columns.length - 2] : null, state: columns.length > 1 ? columns[columns.length - 1] : null, at: list.start + i }];
  });
}

/** @param {string | null} state a helper row's state column */
export const isPausedState = (state) => PAUSED.test(state ?? "");

// A helper queued behind the paused ones (not a queued shell): it can't start while they rest.
/** @param {{ name: string, state: string | null }} row */
const isQueuedHelper = (row) => QUEUED.test(row.state ?? "") && row.name !== "shell";

/**
 * @param {{ name: string, state: string | null }[]} rows the helpers' rows
 * @returns {Paused | null}
 */
function onlyPaused(rows) {
  const paused = rows.filter((row) => isPausedState(row.state));
  const rest = rows.every((row) => isPausedState(row.state) || isQueuedHelper(row) || ENDED.test(row.state ?? ""));
  return paused.length && rest ? { names: paused.map((row) => row.name) } : null;
}

/** @param {Screen} screen */
const turnEnded = (screen) => {
  const first = screen.rows[screen.chromeStart]?.text ?? "";
  return ENDED_TURN.test(first) || isUsage(first);
};

// The turn of the agent on the main screen is over, as its own rows say: not
// while it works, nor while a question is on screen.
/** @param {Screen} screen */
export function atRest(screen) {
  const footer = footerAt(screen);
  return footerModel(screen) !== null || (footer >= 0 && !BUSY_FOOTER.test(screen.rows[footer].text) && turnEnded(screen));
}

// How long the turn at work on the main screen has run, in ms, by Atomic's own clock; null when it shows none.
/** @param {Screen} screen */
export function turnClock({ rows, chromeStart }) {
  const clock = TURN_CLOCK.exec(rows[chromeStart]?.text ?? "");
  if (!clock) return null;
  const [hours, minutes, seconds] = clock.slice(1).map((part) => Number(part ?? 0));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

// A subagent is on the main screen but not named there: Atomic's agent panel
// is focused in the prompt box's place, its main row not marked as shown (●).
/** @param {Screen} screen */
export function hidesWho(screen) {
  const panel = agentPanel(screen);
  return Boolean(panel?.focused && panel.rows.some((row) => row.name === "main" && !row.nested && row.mark !== "●"));
}

// A panel Atomic 0.10.26 draws between its prompt box's rules in the
// prompt's place (/usage, /model, /settings, /resume), its key hint last:
// "↑↓ scroll · r refresh · esc cancel". Text sent then goes into the panel.
const PANEL_HINT = /(?:^| · )esc cancel(?: · |$)/;

/** @param {Screen} screen */
function tasksPaused(screen) {
  const list = tasksList(screen);
  const rows = taskRows(screen);
  const counts = list && TASKS_COUNTS.exec(screen.rows[list.start].text);
  if (!rows || !counts) return null;
  const working = counts[1].split(" · ").map((part) => /^(\d+) (.+)$/.exec(part));
  if (working.some((part) => !part || (part[2] !== "working" && part[2] !== "done"))) return null;
  const paused = onlyPaused(rows);
  const count = working.find((part) => part?.[2] === "working");
  return paused && count && Number(count[1]) === paused.names.length + rows.filter(isQueuedHelper).length ? paused : null;
}

// Main's turn over, its prompt free, no question and no helper waiting, as
// main's own screen shows it (a helper on screen hides main's turn), with
// what is under its footer; null otherwise.
/** @param {Screen} screen */
function mainAtRest(screen) {
  if (screen.question || screen.list || waitingSubagent(screen) || !turnEnded(screen)) return null;
  const footer = footerAt(screen);
  if (footer < 0 || BUSY_FOOTER.test(screen.rows[footer].text) || shownAgent(screen) || promptState(screen) === null) return null;
  return { footer: screen.rows[footer].text, below: screen.rows.slice(footer + 1).map((row) => row.text), panel: agentPanel(screen) };
}

// Helpers Atomic 0.10 paused (Esc on a shown subagent) and nothing else of
// its left at work, as the screen proves it: main at rest with the agent
// panel holding only paused (‖), queued and finished rows, or /tasks, after
// main's turn, counting only paused and queued helpers as working. Atomic
// still tells herdr it works then. Null in any doubt: a running or waiting
// row, a shell, a row out of view, a question, no paused row.
/**
 * @param {Screen} screen
 * @returns {Paused | null}
 */
export function pausedHelpers(screen) {
  if (screen.list) return !screen.question && turnEnded(screen) ? tasksPaused(screen) : null;
  const rest = mainAtRest(screen);
  if (!rest?.panel || rest.panel.focused || rest.below.some((text) => RUN_LIST_MORE.test(text)) || rest.panel.rows.some((row) => row.nested)) return null;
  return onlyPaused(rest.panel.rows.filter((row) => row.name !== "main"));
}

// Main at rest with no agent panel and the footer's "/tasks to see
// subagents": Atomic lists a paused helper only while something else is
// active, so a paused one may be what keeps herdr's working, but so may a
// finished helper's own shell, which Atomic lists nowhere. Only Atomic's
// saved session can tell.
/** @param {Screen} screen */
export function mayHidePaused(screen) {
  const rest = mainAtRest(screen);
  return Boolean(rest && !rest.panel && SEE_SUBAGENTS.test(rest.footer) && rest.below.every((text) => !text.trim()));
}

// What a paused helper's agent says on home: "asker is paused · send to continue".
/** @param {Paused} paused */
export const pausedLine = ({ names }) => `${names.length === 1 ? `${names[0]} is` : names.length > 1 ? `${names.length} helpers are` : "A helper is"} paused · send to continue`;

// Show helpers: /tasks typed into Atomic's empty main prompt (a paste runs
// it), done once /tasks is on screen.
/**
 * @param {Screen} screen
 * @returns {{ text: string } | { done: true } | { refused: string }}
 */
export function showHelpersStep(screen) {
  if (taskRows(screen)) return { done: true };
  if (screen.question) return { refused: "Answer the question on screen first." };
  if (shownAgent(screen)) return { refused: "A helper is on Atomic's screen. Tap Back to main first." };
  const prompt = promptState(screen);
  if (prompt === "draft") return { refused: "Atomic's prompt has a draft in it. Send or clear it first." };
  if (prompt === null) return { refused: "Atomic's prompt isn't on screen." };
  return { text: "/tasks" };
}

// The next send that opens the helper on /tasks row `target.row` (counting
// task rows only, as Atomic's ↑/↓ do), chosen from the screen read just
// before it: the ↑/↓ presses to it, then ⏎ alone, each waiting until a fresh
// read shows the last took. Nothing if that row is no longer that paused helper.
/**
 * @param {Screen} screen
 * @param {{ name: string, row: number }} target
 * @param {Progress} [progress]
 * @returns {Step}
 */
export function stepToTask(screen, target, progress = { sent: null }) {
  const rows = taskRows(screen);
  if (!rows) {
    if (progress.sent === "enter") return shownAgent(screen)?.name === target.name ? { done: true } : { wait: true };
    return { refused: progress.sent === "moves" ? TASKS_CHANGED : TASKS_GONE };
  }
  if (progress.sent === "enter") return { wait: true };
  const row = rows[target.row];
  if (!row || row.name !== target.name || !isPausedState(row.state)) return { refused: TASKS_CHANGED };
  const from = rows.findIndex((each) => each.cursor);
  if (from < 0) return { refused: TASKS_CHANGED };
  if (from === target.row) return { keys: ["enter"], then: { sent: "enter" } };
  if (progress.sent === "moves") return from === progress.from ? { wait: true } : { refused: TASKS_CHANGED };
  return { keys: movesTo(from, target.row), then: { sent: "moves", from } };
}

// Whether such a panel is on screen where Atomic's prompt would be: under
// the last usage line (and the blank row /resume leaves), between two
// rules, no ❯ row, its key hint over the lower rule and the footer under
// that. Never with a question or /tasks.
/** @param {Screen} screen */
export function promptCovered({ rows, question, list }) {
  if (question || list) return false;
  const usage = rows.reduce((found, row, i) => (isUsage(row.text) ? i : found), -1);
  const top = usage >= 0 && !rows[usage + 1]?.text.trim() ? usage + 2 : usage + 1;
  if (usage < 0 || !isRule(rows[top]?.text ?? "")) return false;
  const bottom = rows.findIndex((row, i) => i > top && isRule(row.text));
  const panel = rows.slice(top + 1, bottom);
  return bottom > top + 1 && panel.every((row) => !PROMPT.test(row.text)) && PANEL_HINT.test(panel[panel.length - 1].text.trim()) && FOOTER.test(rows[bottom + 1]?.text ?? "");
}

/**
 * @param {Screen} screen
 * @returns {"empty" | "draft" | null} the prompt's state, null when it isn't on screen
 */
export function promptState({ rows }) {
  const prompt = rows.find((row, i) => row.chrome && PROMPT.test(row.text) && i > 0 && /[─━═-]/.test(rows[i - 1].text));
  if (!prompt) return null;
  return EMPTY_PROMPT.test(prompt.text) ? "empty" : "draft";
}

/**
 * @typedef {{ sent: "down" | "moves" | "enter" | null, from?: number }} Progress what the steps sent so far
 * @typedef {{ keys: string[], then: Progress } | { done: true } | { wait: true } | { refused: string }} Step
 */

// The next send that brings `target` to the screen, main or the first
// subagent waiting for an answer, chosen from the screen read just before
// it: ↓ from an empty prompt, which focuses the panel; the ↑/↓ presses to
// the row; then ⏎ alone. Each is its own send, since ⏎ sent with the ↓
// that focuses the panel is lost, and each waits until the screen shows the
// one before it took, so nothing is pressed twice. Never Esc, which cancels
// a question. Nothing while a question box takes the arrows or the prompt
// holds a draft.
/**
 * @param {Screen} screen
 * @param {"main" | "waiting"} target
 * @param {Progress} [progress]
 * @returns {Step}
 */
export function stepTowards(screen, target, progress = { sent: null }) {
  const shown = shownAgent(screen);
  const panel = agentPanel(screen);
  const there = target === "main" ? !shown : Boolean(shown && (screen.question || ASKING.test(shown.state ?? "")));
  if (!panel?.focused) {
    if (there) return { done: true };
    if (progress.sent === "down" || progress.sent === "enter") return { wait: true };
    if (progress.sent === "moves") return { refused: LIST_CLOSED };
    if (screen.question) return { refused: "Answer the question on screen first: the arrow keys move its cursor." };
    const prompt = promptState(screen);
    if (prompt === "draft") return { refused: DRAFT };
    if (prompt === null || !panel) return { refused: "Atomic's list of agents isn't on screen." };
    return { keys: ["down"], then: { sent: "down" } };
  }
  if (progress.sent === "enter") return { wait: true };
  const from = panel.rows.findIndex((row) => row.cursor);
  if (progress.sent === "moves" && from === progress.from) return { wait: true };
  const to = panel.rows.findIndex((row) => !row.nested && (target === "main" ? row.name === "main" : row.mark === WAITS));
  if (from < 0 || to < 0) return { refused: "Atomic's list of agents doesn't show that agent." };
  if (from === to) return { keys: ["enter"], then: { sent: "enter" } };
  if (progress.sent === "moves") return { refused: LIST_CLOSED };
  return { keys: movesTo(from, to), then: { sent: "moves", from } };
}
