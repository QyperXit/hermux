import { RECENT_IDLE_READS } from "./activity.js";
import { ApiError, errorMessage, fileProblem, pictureProblem } from "./api.js";

/**
 * @typedef {import("./types.js").Agent} Agent
 * @typedef {import("./types.js").Terminal} Terminal
 * @typedef {import("./types.js").Client} Client
 */

const MINUTE = 60_000;

const RULE = "─".repeat(120);

/**
 * @param {string} model
 * @param {string} place
 */
function footer(model, place) {
  return [RULE, "❯", RULE, `(anthropic) ${model} • ${place}`].join("\n");
}

// An agent at work with two subagents: Atomic's footer then hides its model.
const AT_WORK = [
  " ∀ Charting… (1m 20s · ↓ 2.9k tokens)",
  "   ↑123.2k • ↓88.6k • CH96.2% • $1.197 (sub) • 36.3%/1.0M (auto)",
  RULE,
  "❯",
  RULE,
  "esc to interrupt · ↓ 2 agents · ? keys",
  "",
  "  ● main",
  "  ◯ reviewer     anthropic/claude-opus-5-5 high      Check the CSV export totals  1m · ↓ 18.2k tokens",
  "  ◯ test-writer  anthropic/claude-sonnet-5-5 medium  Add tests for leap weeks    48s · ↓ 9.1k tokens",
].join("\n");
const DASHBOARD_FOOTER = footer("claude-opus-5-5 high", "~/projects/usage-dashboard (fix/weekly-totals)");

const SKETCHES = "/home/you/projects/hermux/sketches";

/**
 * @param {string} label
 * @param {string} screen
 */
const sketch = (label, screen) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720" viewBox="0 0 960 720"><rect width="960" height="720" fill="#d9d5cd"/><rect x="40" y="36" width="${label.length * 14 + 40}" height="48" rx="8" fill="#121211"/><text x="60" y="68" font-family="sans-serif" font-size="24" font-weight="600" fill="#f7f6f2">${label}</text><g transform="translate(330 108)"><rect width="300" height="580" rx="28" fill="#1d1d1b"/><rect x="10" y="10" width="280" height="560" rx="20" fill="#ebe8e2"/><rect x="26" y="34" width="150" height="18" rx="4" fill="#121211"/><circle cx="262" cy="43" r="8" fill="#e2560f"/><line x1="10" y1="70" x2="290" y2="70" stroke="#cbc6bc" stroke-width="2"/>${screen}</g></svg>`;
/**
 * @param {number} y
 * @param {boolean} [lit]
 */
const ROW = (y, lit = false) =>
  `<circle cx="34" cy="${y + 14}" r="7" fill="${lit ? "#e2560f" : "#d6d1c7"}"/><rect x="52" y="${y}" width="150" height="12" rx="3" fill="#121211"/><rect x="52" y="${y + 20}" width="210" height="10" rx="3" fill="#cbc6bc"/>`;

/** @type {Record<string, string>} */
const PICTURES = {
  [`${SKETCHES}/left.png`]: sketch("Sketch A · Inbox first", [90, 140, 200, 250, 300, 350].map((y, i) => ROW(y, i === 0)).join("")),
  [`${SKETCHES}/middle.png`]: sketch(
    "Sketch B · Big cards",
    `${[90, 250].map((y, i) => `<rect x="24" y="${y}" width="252" height="140" rx="8" fill="#f7f6f2" stroke="#cbc6bc" stroke-width="2"/>${ROW(y + 16, i === 0)}<rect x="40" y="${y + 70}" width="200" height="10" rx="3" fill="#cbc6bc"/><rect x="40" y="${y + 90}" width="160" height="10" rx="3" fill="#cbc6bc"/>`).join("")}`,
  ),
  [`${SKETCHES}/right.png`]: sketch(
    "Sketch C · Grid",
    [0, 1, 2, 3, 4, 5].map((i) => `<rect x="${24 + (i % 2) * 130}" y="${90 + Math.floor(i / 2) * 150}" width="122" height="138" rx="8" fill="#f7f6f2" stroke="#cbc6bc" stroke-width="2"/><circle cx="${46 + (i % 2) * 130}" cy="${112 + Math.floor(i / 2) * 150}" r="7" fill="${i === 0 ? "#e2560f" : "#d6d1c7"}"/><rect x="${40 + (i % 2) * 130}" y="${132 + Math.floor(i / 2) * 150}" width="80" height="10" rx="3" fill="#121211"/>`).join(""),
  ),
};

/** @type {Record<string, string>} */
const outputs = {
  "w8:p1": [
    "I've rebuilt the release bundle and the signing step passed.",
    "",
    " ✓ ./gradlew bundleRelease   2m 41s",
    " ✓ app/release/app-release.aab   38.2 MB",
    "",
    " ∀ Questions · Release track · 12s",
    "╭──────────────────────────────────────────────────────╮",
    "│  Release track                                       │",
    "│                                                      │",
    "│ Where should I upload the bundle?                    │",
    "│                                                      │",
    "│ ❯ 1. Internal testing (Recommended)                  │",
    "│      \u001b[38;5;242mOnly your test group gets it first.\u001b[0m             │",
    "│   2. Closed testing                                  │",
    "│      \u001b[38;5;242mYour beta list of about 40 people.\u001b[0m              │",
    "│   3. Production                                      │",
    "│      \u001b[38;5;242mEveryone. Not reversible once out.\u001b[0m              │",
    "│   4. Type something.                                 │",
    "│                                                      │",
    "│ ──────────────────────────────────────────────────── │",
    "│   5. Chat about this                                 │",
    "╰──────────────────────────────────────────────────────╯",
    "  ↑↓ select · enter choose · esc cancel",
  ].join("\n"),
  "w9:pD": [
    "Reading src/charts/usage-query.ts",
    "Reading src/charts/usage-query.test.ts",
    "",
    "The weekly chart double-counted sessions that crossed midnight. I changed the query to bucket by session start instead of by event time, and added a test for a session that runs from 23:50 to 00:20.",
    "",
    " $ bun test src/charts",
    "   ✓ usage-query › buckets by session start (4 ms)",
    "   ✓ usage-query › keeps single-day sessions unchanged (1 ms)",
    "   ✓ usage-query › handles a session across midnight (2 ms)",
    "",
    "   14 pass, 0 fail",
    "",
    "Now checking the dashboard renders the same totals as the CSV export…",
    "",
    AT_WORK,
  ].join("\n"),
  "wF:p1": [
    "I drew three sketches of the picture viewer, each labelled with its name:",
    "",
    ` 1. ${SKETCHES}/left.png`,
    ` 2. ${SKETCHES}/middle.png`,
    ` 3. ${SKETCHES}/right.png`,
    "",
    "Writing web/app.css",
    "Writing web/app.js",
    "",
    "The list screen renders from sample data. Next I'm wiring the agent screen's key bar and the hold-to-send Ctrl+C key.",
    "",
    footer("claude-opus-5-5 high", "~/projects/hermux"),
  ].join("\n"),
  "wA:pN": [
    "Done. Summary of what changed:",
    "",
    " • Notes are now saved as one Markdown file per day under idea/notes/.",
    " • The capture command trims trailing whitespace and keeps your line breaks.",
    " • Added 6 tests; all 31 pass.",
    "",
    "Nothing is committed yet. Say \"commit it\" and I'll write the commit with the usual trailers.",
    "",
    footer("claude-opus-5-5 medium", "~/projects/todo-cli (main)"),
  ].join("\n"),
};

/** @param {string | undefined} folder */
function idleOutput(folder) {
  return ["Ready.", "", footer("claude-opus-5-5 medium", `~/${folder}`)].join("\n");
}

const now = Date.now();

// herdr's state_change_seq is one counter for all agents; completion_seq is the
// seq of an agent's last completion.
let seq = 390;

/** @type {Agent[]} */
const agents = [
  { pane_id: "w8:p1", workspace_id: "w8", agent_status: "blocked", state_change_seq: 387, cwd: "/home/you/projects/weather-app", terminal_title_stripped: "atomic - weather-app", since: now - 4 * MINUTE, latest_line: "Release track: Where should I upload the bundle?", question: "Where should I upload the bundle?" },
  { pane_id: "w9:pD", workspace_id: "w9", agent_status: "working", state_change_seq: 380, cwd: "/home/you/projects/usage-dashboard", terminal_title_stripped: "atomic - new next - usage-dashboard", since: now - 7 * MINUTE, latest_line: "Now checking the dashboard renders the same totals as the CSV export…" },
  { pane_id: "wF:p1", workspace_id: "wF", agent_status: "working", state_change_seq: 389, cwd: "/home/you/projects/hermux", terminal_title_stripped: "atomic - hermux", since: now - 1 * MINUTE, latest_line: "The list screen renders from sample data. Next I'm wiring the agent screen's key bar and the hold-to-send Ctrl+C key." },
  { pane_id: "wA:pN", workspace_id: "wA", agent_status: "done", state_change_seq: 384, completion_seq: 384, cwd: "/home/you/projects/todo-cli", terminal_title_stripped: "atomic - todo-cli", since: now - 22 * MINUTE, latest_line: "Nothing is committed yet. Say \"commit it\" and I'll write the commit with the usual trailers." },
  { pane_id: "wB:p1", workspace_id: "wB", agent_status: "paused", state_change_seq: 371, cwd: "/home/you/projects/recipe-book", terminal_title_stripped: "atomic - recipe-book", since: now - 40 * MINUTE, latest_line: "tester is paused · send to continue" },
  ...[
    ["wD:p1", "/home/you/projects/budget-tracker", "atomic - budget-tracker"],
    ["wE:p1", "/home/you/projects/portfolio-site", "atomic - portfolio-site"],
    ["w9:pE", "/home/you/projects/usage-dashboard", "atomic - usage-dashboard"],
    ["w9:pF", "/home/you/projects/usage-dashboard", "atomic - New agent - usage-dashboard"],
    ["w9:pG", "/home/you/projects/usage-dashboard", "atomic - usage-dashboard"],
    ["wA:pA", "/home/you/projects/todo-cli", "atomic - todo-cli"],
    ["wA:pE", "/home/you/projects/todo-cli", "atomic - todo-cli"],
    ["wA:pF", "/home/you/projects/todo-cli", "atomic - todo-cli"],
    ["wA:pH", "/home/you/projects/todo-cli/idea", "atomic - idea"],
    ["wA:pM", "/home/you/projects/todo-cli/idea", "atomic - idea"],
    ["wA:pG", "/home/you/projects/todo-cli", "atomic - todo-cli"],
    ["wA:pK", "/home/you/projects/todo-cli", "atomic - todo-cli"],
  ].map(([pane_id, cwd, terminal_title_stripped], i) => ({
    pane_id,
    workspace_id: pane_id.split(":")[0],
    agent_status: "idle",
    state_change_seq: 120 - i * 9,
    ...(i % 4 === 1 ? { completion_seq: 120 - i * 9 } : {}),
    ...(i < RECENT_IDLE_READS ? { latest_line: "Ready." } : {}),
    cwd,
    terminal_title_stripped,
  })),
];

/** @type {Record<string, string>} */
const WORKSPACES = { w2: "dotfiles", w8: "weather-app", w9: "usage-dashboard", wA: "todo-cli", wB: "recipe-book", wD: "budget-tracker", wE: "portfolio-site", wF: "hermux" };
/** @type {Record<string, [label: string, number: number]>} */
const TABS = {
  "w8:p1": ["release", 1],
  "w9:pD": ["new next", 13],
  "w9:pE": ["review", 14],
  "w9:pF": ["New agent", 15],
  "w9:pG": ["3", 16],
  "wA:pA": ["docs", 10],
  "wA:pE": ["2", 14],
  "wA:pF": ["questions", 15],
  "wA:pG": ["chat", 16],
  "wA:pH": ["idea", 17],
  "wA:pK": ["5", 19],
  "wA:pM": ["notes", 20],
  "wA:pN": ["7", 21],
  "wF:p1": ["Atomic", 1],
  "wF:pM": ["term", 20],
  "w9:pA": ["dev server", 10],
  "w9:p9": ["tests", 9],
  "wA:p5": ["qly", 5],
  "w2:p2": ["2", 2],
};
/** @param {string} paneId @returns {Terminal["tab"]} */
function tabOf(paneId) {
  const [label, number] = TABS[paneId] ?? ["1", 1];
  return { id: paneId.replace(":p", ":t"), label, number };
}

/** @param {string} folder */
const shellPrompt = (folder) => `you@laptop:~/${folder}$`;

const shells = [
  ["wF:pM", "projects/hermux", "Agents server listening on http://127.0.0.1:8787"],
  ["w9:pA", "projects/usage-dashboard", "ready - started server on http://localhost:3000"],
  ["w9:p9", "projects/usage-dashboard", "✓ 214 passed"],
  ["wA:p5", "projects/todo-cli", shellPrompt("projects/todo-cli")],
  ["w2:p2", "projects/weather-app/android/app", "BUILD SUCCESSFUL in 2m 41s"],
  ["w2:p1", "projects/dotfiles", shellPrompt("projects/dotfiles")],
].map(([pane_id, path, line]) => ({ pane_id, workspace_id: pane_id.split(":")[0], cwd: `/home/you/${path}`, line }));

/** @typedef {(typeof shells)[number]} Shell */

/** @param {Shell} shell */
const shellOutput = (shell) => [shell.line, "", shellPrompt(shell.cwd.replace("/home/you/", ""))].join("\n");
/** @type {Record<string, string>} */
const shellOutputs = {};

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} paneId */
function findAgent(paneId) {
  const agent = agents.find((candidate) => candidate.pane_id === paneId);
  if (!agent) throw new ApiError("agent_not_found", errorMessage("agent_not_found"));
  return agent;
}

/** @param {string} paneId */
function findShell(paneId) {
  return shells.find((candidate) => candidate.pane_id === paneId);
}

/**
 * @param {Agent} agent
 * @param {string} status
 */
function setStatus(agent, status) {
  agent.agent_status = status;
  agent.state_change_seq = ++seq;
  if (status === "done") agent.completion_seq = seq;
  if (status === "working") delete agent.completion_seq;
  agent.since = Date.now();
  const output = outputs[agent.pane_id];
  if (output && status !== "working") outputs[agent.pane_id] = output.replace(AT_WORK, DASHBOARD_FOOTER);
}

/**
 * @param {string} paneId
 * @param {string} text
 */
function appendOutput(paneId, text) {
  const current = outputs[paneId] ?? idleOutput(findAgent(paneId).cwd.split("/").pop());
  const body = current.split(`\n${AT_WORK}`)[0].split(`\n${RULE}\n❯`)[0];
  const tail = current.slice(body.length);
  outputs[paneId] = `${body}\n${text}${tail}`;
  const lastLine = text.split("\n").filter((line) => line.trim()).pop();
  if (lastLine) findAgent(paneId).latest_line = lastLine.trim();
}

/** @param {string | undefined} workspaceId */
const workspaceLabel = (workspaceId) => (workspaceId === undefined ? null : WORKSPACES[workspaceId]);

/** @returns {Terminal[]} */
function sampleTerminals() {
  /** @param {string} cwd */
  const folderOf = (cwd) => cwd.split("/").pop() ?? cwd;
  const agentTerminals = agents.map((agent) => ({
    pane_id: agent.pane_id,
    kind: "atomic",
    status: agent.agent_status,
    workspace: { id: agent.workspace_id ?? null, label: workspaceLabel(agent.workspace_id) },
    tab: tabOf(agent.pane_id),
    cwd: agent.cwd,
    title: agent.terminal_title_stripped,
    state_change_seq: agent.state_change_seq,
    ...(agent.completion_seq !== undefined ? { completion_seq: agent.completion_seq } : {}),
    ...(agent.since !== undefined ? { since: agent.since } : {}),
    ...("latest_line" in agent ? { latest_line: agent.latest_line } : {}),
  }));
  const shellTerminals = shells.map((shell) => ({
    pane_id: shell.pane_id,
    kind: "shell",
    status: null,
    workspace: { id: shell.workspace_id, label: WORKSPACES[shell.workspace_id] },
    tab: tabOf(shell.pane_id),
    cwd: shell.cwd,
    title: shellPrompt(folderOf(shell.cwd)),
    latest_line: shellLastLine(shell),
  }));
  return [...agentTerminals, ...shellTerminals];
}

/** @param {Shell} shell */
function shellLastLine(shell) {
  const text = shellOutputs[shell.pane_id] ?? shellOutput(shell);
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  let last = lines.length - 1;
  while (last >= 0 && lines[last].endsWith("$")) last--;
  return last >= 0 ? lines[last] : lines.pop();
}

/**
 * @param {Shell} shell
 * @param {string} text
 */
function typeInShell(shell, text) {
  const prompt = shellPrompt(shell.cwd.replace("/home/you/", ""));
  const current = shellOutputs[shell.pane_id] ?? shellOutput(shell);
  shellOutputs[shell.pane_id] = `${current.slice(0, current.lastIndexOf(prompt))}${prompt} ${text}\n${prompt}`;
}

/** @returns {Client} */
export function createSampleClient() {
  return {
    isSample: true,

    async listAgents() {
      await pause(120);
      return agents.map((agent) => ({ agent: "atomic", ...agent, tab: tabOf(agent.pane_id) }));
    },

    async listTerminals() {
      await pause(120);
      return sampleTerminals();
    },

    async listWorkspaceTerminals(workspaceId) {
      await pause(120);
      const terminals = sampleTerminals().filter((terminal) => terminal.workspace.id === workspaceId);
      if (!terminals.length) throw new ApiError("workspace_not_found", errorMessage("workspace_not_found"));
      return {
        workspace: { id: workspaceId, label: WORKSPACES[workspaceId] },
        terminals: terminals.map((terminal) => ({ latest_line: "Ready.", ...terminal })),
      };
    },

    async readOutput(paneId) {
      await pause(80);
      const shell = findShell(paneId);
      if (shell) return shellOutputs[paneId] ?? shellOutput(shell);
      const agent = findAgent(paneId);
      return outputs[paneId] ?? idleOutput(agent.cwd.split("/").pop());
    },

    async readHistory() {
      await pause(80);
      return { history: null, reason: "unavailable" };
    },

    async readSavedTables() {
      await pause(80);
      return { tables: [] };
    },

    async readModel(paneId) {
      await pause(80);
      return { shown: null, session: null, seq: null, model: { id: "claude-opus-5-5", level: paneId === "w9:pD" ? "high" : "medium" }, age: null };
    },

    async sendPrompt(paneId, text) {
      await pause(250);
      const shell = findShell(paneId);
      if (shell) return typeInShell(shell, text);
      const agent = findAgent(paneId);
      if (agent.agent_status === "blocked") {
        throw new ApiError("agent_blocked", errorMessage("agent_blocked"));
      }
      appendOutput(paneId, `❯ ${text}`);
      setStatus(agent, "working");
      setTimeout(() => {
        appendOutput(paneId, "Understood. Working on it now.");
        setStatus(agent, "done");
      }, 5000);
    },

    async uploadImage(file) {
      await pause(600);
      return { path: "/home/you/hermux/.uploads/20261105T091500Z-3f9c2a71b8d04e65.png", name: "20261105T091500Z-3f9c2a71b8d04e65.png", size: file.size };
    },

    async readPicture(path) {
      await pause(150);
      const picture = PICTURES[path];
      if (!picture) throw new ApiError("picture_not_found", pictureProblem(404));
      return new Blob([picture], { type: "image/svg+xml" });
    },

    async readFileInfo() {
      throw new ApiError("file_not_found", fileProblem(404));
    },

    async readFile() {
      throw new ApiError("file_not_found", fileProblem(404));
    },

    async sendKeys(paneId, keys) {
      await pause(150);
      if (findShell(paneId)) return;
      const agent = findAgent(paneId);
      if (agent.agent_status === "blocked" && keys.includes("enter")) {
        appendOutput(paneId, "\nUploading to the internal testing track…");
        setStatus(agent, "working");
      }
      if (keys.includes("ctrl+c") && agent.agent_status === "working") {
        appendOutput(paneId, "\nInterrupted.");
        setStatus(agent, "idle");
      }
    },

    async watchOutput() {},
    async unwatchOutput() {},
  };
}
