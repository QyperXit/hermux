import { agentState } from "./home.js";
import { escapeHtml, icon } from "./html.js";
import { projectsOf } from "./projects.js";
import { homeBodyHtml, projectHtml } from "./rows.js";
import { isShell, retryingText, terminalOfAgent } from "./terminals.js";

/**
 * @typedef {import("./session.js").Snapshot} Snapshot
 * @typedef {import("./home.js").Home} Home
 * @typedef {import("./home.js").OpenedStore} OpenedStore
 */

/** @param {Snapshot} view */
function emptyListHtml(view) {
  if (!view.loaded && !view.listError) return `<p class="empty">Looking for agents…</p>`;
  return view.listError
    ? `<p class="empty">No agent list yet. This page retries every few seconds.</p>`
    : `<p class="empty">No agents are running. Start one in Herdr on the laptop and it shows up here.</p>`;
}

/** @param {string} text */
const offlineLine = (text) => `<p class="offline" role="status">${icon("i-offline")}<span>${escapeHtml(text)}</span></p>`;

/** @param {Snapshot} view */
const offlineHtml = ({ listError }) => (listError ? offlineLine(retryingText(listError)) : "");

/** @param {Snapshot} view */
const staleClass = ({ listError }) => (listError ? " is-stale" : "");

/**
 * @param {{ view: Snapshot, home: Home, keys: string }} screen
 */
export function homeScreenHtml({ view, home, keys }) {
  return `
    <h1 class="visually-hidden">Agents</h1>
    ${offlineHtml(view)}
    <div class="list${staleClass(view)}">${view.agents.length ? homeBodyHtml(home) : emptyListHtml(view)}</div>
    <div class="dock">
      <a class="dock-all" href="#/all">All terminals${icon("i-chevron")}</a>
      ${keys}
    </div>`;
}

/**
 * @param {{ view: Snapshot, opened: OpenedStore }} screen
 */
export function allScreenHtml({ view, opened }) {
  const { terminalsError } = view;
  // Half a list would grow under a finger once the rest came.
  const waiting = (!view.loaded && !view.listError) || (!view.terminalsLoaded && !terminalsError);
  const agents = view.agents.map((agent) => ({ terminal: terminalOfAgent(agent), state: agentState(agent, opened) }));
  const shells = view.terminals.filter(isShell).map((terminal) => ({ terminal, state: "shell" }));
  const projects = projectsOf([...agents, ...shells]);
  return `
    <header class="bar">
      <a class="back" href="#/" aria-label="Back to agents">${icon("i-back")}</a>
      <h1 class="bar-title">All terminals</h1>
    </header>
    ${offlineHtml(view) || (terminalsError ? offlineLine(`Couldn't read the shells. ${retryingText(terminalsError)}`) : "")}
    <div class="list${staleClass(view)}">${waiting ? `<p class="empty">Looking for terminals…</p>` : projects.length ? `<ul class="projects">${projects.map(projectHtml).join("")}</ul>` : emptyListHtml(view)}</div>`;
}
