/**
 * @typedef {import("../server/terminals").Terminal} Terminal
 */

/**
 * @typedef {{ code: string, message: string }} LineError
 */

/**
 * An agent as `GET /api/agents` lists it: herdr's fields, plus the server's
 * `since` and the latest line and question it read.
 * @typedef {object} Agent
 * @property {string} pane_id
 * @property {string} agent_status
 * @property {string} [agent]
 * @property {string} cwd
 * @property {string} terminal_title_stripped
 * @property {string} [workspace_id]
 * @property {import("../server/terminals").TerminalTab} [tab]
 * @property {number} [state_change_seq]
 * @property {number} [completion_seq]
 * @property {number} [since]
 * @property {string | null} [latest_line]
 * @property {string} [question]
 * @property {LineError} [latest_line_error]
 */

/**
 * @typedef {{ id: string | null, label: string | null, terminals: Terminal[] }} Workspace
 */

/**
 * @typedef {{ code: string, message: string }} RequestError
 */

/**
 * @typedef {import("../server/history").HistoryPage} HistoryPage
 * @typedef {import("../server/history").SavedTables} SavedTables
 * @typedef {import("../server/history").AgentModel} AgentModel
 */

/**
 * @typedef {import("../server/uploads").Saved} Upload
 * @typedef {import("../server/files").FileInfo} FileInfo
 */

/**
 * @typedef {object} Client
 * @property {boolean} isSample
 * @property {() => Promise<Agent[]>} listAgents
 * @property {() => Promise<Terminal[]>} listTerminals
 * @property {(workspaceId: string) => Promise<{ workspace: { id: string, label: string | null }, terminals: Terminal[] }>} listWorkspaceTerminals
 * @property {(paneId: string) => Promise<string>} readOutput
 * @property {(paneId: string, query?: { before?: number | null, from?: number, limit?: number }) => Promise<HistoryPage>} readHistory
 *   Earlier messages from Atomic's session store, newest page first. `before` is the
 *   previous page's `before`; `from` asks for what scrolled off the screen since the
 *   Join `from` (at most `limit`). Agents only: a plain shell has none.
 * @property {(paneId: string, anchors: string[]) => Promise<SavedTables>} readSavedTables
 *   The tables in the Agent's latest saved messages with a row matching one of
 *   `anchors` (see `anchorOf` in table.js).
 * @property {(paneId: string, query?: { kept?: string, seq?: number | null }) => Promise<AgentModel>} readModel
 *   The model of the agent on this Terminal's screen, from its saved session.
 *   `kept` is the session matched earlier in this turn, `seq` that answer's
 *   when the page hasn't watched since.
 * @property {(paneId: string, text: string, kind: string) => Promise<void>} sendPrompt
 * @property {(paneId: string, keys: string[], kind: string) => Promise<void>} sendKeys
 * @property {(paneId: string, stream: string) => Promise<void>} watchOutput
 * @property {(paneId: string, stream: string) => Promise<void>} unwatchOutput
 * @property {(file: Blob, name: string, options?: { signal?: AbortSignal }) => Promise<Upload>} uploadImage
 * @property {(path: string, options?: { signal?: AbortSignal }) => Promise<Blob>} readPicture
 * @property {(path: string) => Promise<FileInfo>} readFileInfo
 * @property {(path: string, options?: { signal?: AbortSignal }) => Promise<Blob>} readFile
 */

export {};
