import type { Snapshot } from "../../web/session.js";
import type { Agent, Terminal } from "../../web/types.js";

/** What the page knows, as home and All are drawn from it. */
export const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({
  route: { name: "home" },
  loaded: true,
  listError: null,
  agents: [],
  terminals: [],
  terminalsLoaded: true,
  terminalsError: null,
  terminal: null,
  missing: null,
  workspace: null,
  output: { text: null, error: null },
  watching: false,
  sending: false,
  ...over,
});

export const listAgent = (pane_id: string, agent_status: string, folder: string, over: Partial<Agent> = {}): Agent => ({
  pane_id,
  agent: "atomic",
  agent_status,
  cwd: `/home/you/${folder}`,
  terminal_title_stripped: "",
  ...over,
});

export const listShell = (pane_id: string, folder: string, tab = "1"): Terminal => ({
  pane_id,
  kind: "shell",
  status: null,
  workspace: { id: "w9", label: null },
  tab: { id: pane_id, label: tab, number: 1 },
  cwd: `/home/you/${folder}`,
  title: "you@laptop:~$",
  latest_line: "you@laptop:~$",
});
