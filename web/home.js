import { RECENT_ROWS, seqOf } from "./activity.js";

/**
 * @typedef {import("./types.js").Agent} Agent
 */

/**
 * @typedef {object} OpenedStore
 * @property {(key: string) => string | null} getItem
 * @property {(key: string, value: string) => void} setItem
 * @property {(index: number) => string | null} key
 * @property {number} length
 */

/**
 * @typedef {{ pane_id: string, cwd: string, agent?: string, terminal_title_stripped: string }} Describable
 */

const OPENED_PREFIX = "agents.opened-completion.";

/**
 * @param {Describable} agent
 * @returns {{ folder: string, session: string | null }}
 */
export function describe(agent) {
  const folder = agent.cwd.split("/").filter(Boolean).pop() ?? agent.pane_id;
  const kindPrefix = `${agent.agent} - `;
  const title = agent.terminal_title_stripped.startsWith(kindPrefix)
    ? agent.terminal_title_stripped.slice(kindPrefix.length)
    : agent.terminal_title_stripped;
  const folderSuffix = ` - ${folder}`;
  const session = title.endsWith(folderSuffix) ? title.slice(0, -folderSuffix.length) : title;
  return { folder, session: session && session !== folder ? session : null };
}

/**
 * @param {OpenedStore} storage
 * @param {{ pane_id: string, completion_seq?: unknown }} agent
 */
export function recordOpened(storage, agent) {
  storage.setItem(OPENED_PREFIX + agent.pane_id, JSON.stringify(agent.completion_seq ?? null));
}

const NEVER_OPENED = null;

/**
 * @param {Agent} agent
 * @param {boolean} firstLoad
 */
const baselineFor = (agent, firstLoad) => (firstLoad && agent.agent_status !== "done" ? (agent.completion_seq ?? NEVER_OPENED) : NEVER_OPENED);

/**
 * @param {OpenedStore} storage
 * @param {Agent[]} agents
 */
export function recordFirstSight(storage, agents) {
  const firstLoad = !hasStoredBaseline(storage);
  for (const agent of agents) {
    if (storage.getItem(OPENED_PREFIX + agent.pane_id) !== null) continue;
    storage.setItem(OPENED_PREFIX + agent.pane_id, JSON.stringify(baselineFor(agent, firstLoad)));
  }
}

/** @param {OpenedStore} storage */
function hasStoredBaseline(storage) {
  for (let i = 0; i < storage.length; i++) {
    if (storage.key(i)?.startsWith(OPENED_PREFIX)) return true;
  }
  return false;
}

/** @returns {OpenedStore} */
export function memoryStorage() {
  /** @type {Map<string, string>} */
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    key: (index) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  };
}

/**
 * @param {Agent} agent
 * @param {OpenedStore} storage
 */
function isFinished(agent, storage) {
  const stored = storage.getItem(OPENED_PREFIX + agent.pane_id);
  if (stored === null) return false;
  /** @type {unknown} */
  const opened = JSON.parse(stored);
  return typeof agent.completion_seq === "number" && (opened === null || (typeof opened === "number" && agent.completion_seq > opened));
}

/**
 * @template {{ state_change_seq?: unknown }} T
 * @param {T[]} agents
 * @returns {T[]}
 */
const newestFirst = (agents) => [...agents].sort((a, b) => seqOf(b) - seqOf(a));

const STATES = new Set(["blocked", "working", "paused", "idle"]);

/**
 * The state an agent's mark shows: "done" until you open it here, and "idle"
 * after; a status the page doesn't know is unclear.
 * @param {Agent} agent
 * @param {OpenedStore} storage
 */
export function agentState(agent, storage) {
  const status = agent.agent_status;
  if (status === "done" || status === "idle") return isFinished(agent, storage) ? "done" : "idle";
  return STATES.has(status) ? status : "unknown";
}

/**
 * Home's agents by state, each newest first; of the idle ones, only the most
 * recently active.
 * @param {Agent[]} agents
 * @param {OpenedStore} storage
 */
export function homeLists(agents, storage) {
  /** @param {string} state */
  const of = (state) => newestFirst(agents.filter((agent) => agentState(agent, storage) === state));
  return { blocked: of("blocked"), finished: of("done"), paused: of("paused"), working: of("working"), unclear: of("unknown"), idle: of("idle").slice(0, RECENT_ROWS) };
}

/** @typedef {ReturnType<typeof homeLists>} Home */
