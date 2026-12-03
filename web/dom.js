/**
 * @template {Element} [E=HTMLElement]
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {E | null}
 */
export function find(root, selector) {
  return root.querySelector(selector);
}

/**
 * @template {Element} [E=HTMLElement]
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {E}
 */
export function need(root, selector) {
  /** @type {E | null} */
  const found = root.querySelector(selector);
  if (!found) throw new Error(`The page has no ${selector}.`);
  return found;
}

/**
 * @template {Element} [E=HTMLElement]
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {E[]}
 */
export function findAll(root, selector) {
  /** @type {NodeListOf<E>} */
  const found = root.querySelectorAll(selector);
  return [...found];
}

/**
 * Runs `action` on a click, the button disabled and aria-busy until it settles;
 * a click while it runs, or while the button's data-draft is "1", does nothing.
 * @param {HTMLButtonElement} button
 * @param {() => Promise<unknown>} action
 */
export function bindBusyClick(button, action) {
  let busy = false;
  const setBusy = (/** @type {boolean} */ on) => {
    busy = on;
    button.disabled = on || button.dataset.draft === "1";
    button.setAttribute("aria-busy", String(on));
  };
  button.addEventListener("click", async () => {
    if (busy || button.dataset.draft === "1") return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  });
}

/** @param {{ style: { height: string }, scrollHeight: number }} textarea */
export function fitField(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight}px`;
}
