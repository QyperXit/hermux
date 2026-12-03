import { find, findAll } from "./dom.js";

/**
 * @typedef {{ addEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void, removeEventListener(type: "keydown", listener: (event: KeyboardEvent) => void): void }} KeyEvents
 * @typedef {{ addEventListener(type: "popstate", listener: () => void): void, removeEventListener(type: "popstate", listener: () => void): void }} BackEvents
 * @typedef {{ readonly state: unknown, pushState(data: unknown, unused: string): void, back(): void }} PageHistory
 */

/**
 * @typedef {object} Previews
 * @property {(blob: Blob) => string} create a thumbnail address for a picked image
 * @property {(url: string) => void} revoke
 */

export const COPIED_MS = 1500;

/** @type {Previews} */
export const BROWSER_PREVIEWS = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
};

/** @param {string} path */
export const baseName = (path) => path.slice(path.lastIndexOf("/") + 1) || path;

/**
 * @param {number} at
 * @param {number} count
 * @param {boolean} backwards
 */
export function nextStop(at, count, backwards) {
  return backwards ? (at <= 0 ? count - 1 : at - 1) : at === count - 1 ? 0 : at + 1;
}

/**
 * What a modal dialog drawn in its own layer shares with the others: the page
 * it covers and the layer it is drawn in, each looked up only when used, and
 * Tab kept inside it.
 * @param {{ name: string, page: HTMLElement | null, root: HTMLElement | null, rootName: string }} options
 */
export function dialogLayer({ name, page: pageElement, root: rootElement, rootName }) {
  /** @param {string} what @returns {never} */
  const missing = (what) => {
    throw new Error(`The ${name} has no ${what}.`);
  };
  /** @returns {HTMLElement} */
  const page = () => pageElement ?? missing("page");
  /** @returns {HTMLElement} */
  const root = () => rootElement ?? missing(rootName);

  /**
   * Tab goes round `stops` and Shift+Tab back, and neither leaves the dialog.
   * @param {KeyboardEvent} event
   * @param {HTMLElement[]} stops
   * @returns {boolean} whether there was a stop to go to
   */
  function trapTab(event, stops) {
    event.preventDefault();
    const active = root().ownerDocument.activeElement;
    stops[nextStop(stops.findIndex((stop) => stop === active), stops.length, event.shiftKey)]?.focus();
    return stops.length > 0;
  }

  /**
   * Focus back on `trigger`, or if the page redrew it, on the page's
   * `.kind[attribute]` element with the same `value`, else on the output.
   * @param {HTMLElement} trigger
   * @param {string} kind
   * @param {string} attribute
   * @param {string} value
   */
  function returnFocus(trigger, kind, attribute, value) {
    if (trigger.isConnected) {
      trigger.focus();
      return;
    }
    const same = findAll(page(), `.${kind}[${attribute}]`).find((element) => element.getAttribute(attribute) === value);
    (same ?? find(page(), ".output"))?.focus();
  }

  return { page, root, trapTab, returnFocus };
}

/**
 * The open dialog's own entry in the page's history, so the phone's Back
 * closes it, with its keys taken while it is open.
 * @param {{
 *   browser: { history: PageHistory, events: BackEvents, keys: KeyEvents },
 *   stateKey: string,
 *   onKey: (event: KeyboardEvent) => void,
 *   close: (options: { popHistory: boolean }) => void,
 * }} options
 */
export function dialogHistory({ browser, stateKey, onKey, close }) {
  const onBack = () => close({ popHistory: false });
  /** @param {unknown} state */
  const isOurs = (state) => typeof state === "object" && state !== null && stateKey in state;
  return {
    listen() {
      browser.history.pushState({ [stateKey]: true }, "");
      browser.events.addEventListener("popstate", onBack);
      browser.keys.addEventListener("keydown", onKey);
    },
    /** @param {boolean} popHistory whether to take the entry back off the history */
    unlisten(popHistory) {
      browser.keys.removeEventListener("keydown", onKey);
      browser.events.removeEventListener("popstate", onBack);
      if (popHistory && isOurs(browser.history.state)) browser.history.back();
    },
  };
}
