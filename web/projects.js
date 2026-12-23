import { seqOf } from "./activity.js";
import { tellApart } from "./terminals.js";

/**
 * @typedef {import("./types.js").Terminal} Terminal
 * @typedef {{ terminal: Terminal, state: string }} Listed a Terminal and its mark's state ("shell" for a Shell)
 * @typedef {Listed & { label: string, place: string }} ProjectTerminal `place` is the end of a Shell's path, where the label doesn't say it
 * @typedef {{ folder: string, name: string, terminals: ProjectTerminal[] }} Project
 */

// The root and a home folder hold every project, so they are never one that
// others join.
const HOLDS_PROJECTS = /^\/(?:(?:(?:var\/)?home|Users)(?:\/[^/]+)?|root)?$/;

/** @param {string} path */
const partsOf = (path) => path.split("/").filter(Boolean);

/** @param {string} path @param {number} count */
const endOf = (path, count) => partsOf(path).slice(-count).join("/");

/**
 * The topmost of `folders` that `folder` is in, or itself.
 * @param {string} folder
 * @param {string[]} folders
 */
function projectFolder(folder, folders) {
  const around = folders.filter((other) => folder.startsWith(`${other}/`) && !HOLDS_PROJECTS.test(other));
  return around.sort((a, b) => a.length - b.length)[0] ?? folder;
}

/**
 * As much of the end of `folder`'s path as no other project's ends with.
 * @param {string} folder
 * @param {string[]} folders
 */
function projectName(folder, folders) {
  const others = folders.filter((other) => other !== folder);
  let count = 1;
  while (count < partsOf(folder).length && others.some((other) => endOf(other, count) === endOf(folder, count))) count++;
  return endOf(folder, count);
}

/** @param {Listed[]} listed */
const needsYou = (listed) => Number(listed.some(({ state }) => state === "blocked"));

/** @param {Listed[]} listed */
const latest = (listed) => Math.max(...listed.map(({ terminal }) => seqOf(terminal)));

/**
 * The Terminals by project: those needing you first, then by latest activity,
 * then the ones with only Shells, which have none. A project keeps the order
 * it was given.
 * @param {Listed[]} listed the Agents, then the Shells
 * @returns {Project[]}
 */
export function projectsOf(listed) {
  /** @param {Terminal} terminal */
  const folderOf = ({ cwd, pane_id }) => (cwd ? `/${partsOf(cwd).join("/")}` : pane_id);
  const folders = [...new Set(listed.map(({ terminal }) => folderOf(terminal)))];
  /** @type {Map<string, Listed[]>} */
  const groups = new Map();
  for (const each of listed) {
    const folder = projectFolder(folderOf(each.terminal), folders);
    groups.set(folder, [...(groups.get(folder) ?? []), each]);
  }
  const projects = [...groups.keys()];
  return [...groups]
    .sort(([, a], [, b]) => needsYou(b) - needsYou(a) || latest(b) - latest(a) || 0)
    .map(([folder, group]) => {
      const places = group.map(({ terminal }) => endOf(folderOf(terminal).slice(folder.length), 2));
      const labels = tellApart(group.map(({ terminal }) => terminal), places);
      return {
        folder,
        name: projectName(folder, projects) || folder,
        terminals: group.map((each, i) => ({ ...each, label: labels[i], place: each.state === "shell" && labels[i] !== places[i] ? places[i] : "" })),
      };
    });
}
