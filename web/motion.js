import { find, findAll } from "./dom.js";

const MOVE_MS = 240;
const FADE_MS = 160;
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
// What scrolls inside a screen: a copy of it starts at the top left.
const SCROLLERS = ".output, .block, .keys";
// What holds a Terminal's rows, thousands of them on a long screen.
const LONG = ".history-items, .live";

/** @typedef {{ top: number, right: number, bottom: number, left: number }} Box */

/**
 * The motion of home, All and opening a Terminal. The page is always drawn
 * first, whole and ready for a tap; what moves is drawn over it or is only a
 * transform. Nothing moves under reduced motion.
 * @param {{
 *   page: HTMLElement,
 *   view: Pick<Window, "matchMedia" | "innerWidth" | "innerHeight" | "scrollY">,
 *   now?: () => number,
 * }} options
 */
export function createMotion({ page, view, now = () => performance.now() }) {
  /** @type {HTMLElement | null} the screen being left, over the one that is open */
  let leaving = null;
  /** @type {Map<string, number>} when the glow of each agent that needs you began */
  const glows = new Map();
  /** @type {Animation[]} the last redraw's glides */
  let glides = [];

  const still = () => view.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const places = () => new Map(findAll(page, "[data-move]").map((row) => [row.dataset.move, row.getBoundingClientRect()]));

  /**
   * Redraws the open list: a row that has a new place glides there, a new row fades in.
   * @param {() => void} draw
   */
  function redraw(draw) {
    glides = [];
    if (still()) {
      draw();
      return;
    }
    const before = places();
    draw();
    if (!before.size) return;
    const after = places();
    for (const row of findAll(page, "[data-move]")) {
      const from = before.get(row.dataset.move);
      const to = after.get(row.dataset.move);
      if (!from) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: "ease-out" });
      else if (to && Math.abs(from.top - to.top) >= 1) glides.push(row.animate([{ transform: `translateY(${from.top - to.top}px)` }, { transform: "none" }], { duration: MOVE_MS, easing: EASE }));
    }
  }

  // Stops each gliding row where the press found it, so its click lands on the
  // same row. pause() alone takes hold a frame later, a whole row further on.
  function freeze() {
    for (const glide of glides) {
      if (glide.playState !== "running") continue;
      const at = glide.currentTime;
      glide.pause();
      glide.currentTime = at;
    }
  }

  function unfreeze() {
    for (const glide of glides) if (glide.playState === "paused") glide.play();
  }

  /**
   * Only these agents still need you: one that stopped glows again when it next does.
   * @param {string[]} paneIds
   */
  function keepGlows(paneIds) {
    for (const paneId of glows.keys()) if (!paneIds.includes(paneId)) glows.delete(paneId);
  }

  /**
   * After each draw of a list. Each agent that needs you glows once, when home
   * first shows it, and a redraw meanwhile carries that on; the pulses share
   * one clock, so a redraw doesn't start them again.
   */
  function drawn() {
    if (still()) return;
    for (const pulse of page.getAnimations({ subtree: true })) if (pulse instanceof CSSAnimation) pulse.startTime = 0;
    for (const row of findAll(page, "[data-asks]")) {
      const paneId = row.dataset.move ?? "";
      const began = glows.get(paneId) ?? now();
      glows.set(paneId, began);
      const played = now() - began;
      if (played >= MOVE_MS) continue;
      row.animate([{ opacity: 0 }, { opacity: 0.55, offset: 0.4 }, { opacity: 0 }], { duration: MOVE_MS, easing: "ease-out", pseudoElement: "::after" }).currentTime = played;
    }
  }

  /** @param {string} href @returns {Box | null} where the link to `href` is on the screen */
  function boxOf(href) {
    const box = find(page, `[href="${CSS.escape(href)}"]`)?.getBoundingClientRect();
    if (!box || box.bottom <= 0 || box.top >= view.innerHeight) return null;
    return { top: Math.max(0, box.top), right: box.right, bottom: Math.min(view.innerHeight, box.bottom), left: box.left };
  }

  // A copy, never the screen itself: a key held down on a screen that is still
  // in the page would go on to send.
  function copyOfPage() {
    const layer = page.ownerDocument.createElement("div");
    layer.className = "leaving";
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    const copy = /** @type {HTMLElement} */ (page.cloneNode(true));
    copy.removeAttribute("id");
    layer.append(copy);
    const copies = findAll(copy, SCROLLERS);
    const scrolled = findAll(page, SCROLLERS).map(({ scrollTop, scrollLeft }, i) => ({ element: copies[i], scrollTop, scrollLeft }));
    const long = findAll(copy, LONG);
    findAll(page, LONG).forEach((rows, i) => keepInView(rows, long[i]));
    const top = view.scrollY;
    return {
      layer,
      show() {
        page.after(layer);
        layer.scrollTop = top;
        for (const { element, scrollTop, scrollLeft } of scrolled) Object.assign(element, { scrollTop, scrollLeft });
      },
    };
  }

  /**
   * Leaves in `copy` only the rows of `rows` on the screen, each where it was:
   * laying out the rest again would hold up the tap.
   * @param {HTMLElement} rows
   * @param {HTMLElement} copy
   */
  function keepInView(rows, copy) {
    const { top, height } = rows.getBoundingClientRect();
    const boxes = [...rows.children].map((row) => row.getBoundingClientRect());
    const inView = boxes.map((box) => box.bottom > 0 && box.top < view.innerHeight);
    const first = boxes[inView.indexOf(true)];
    [...copy.children].forEach((row, i) => inView[i] || row.remove());
    copy.style.height = `${height}px`;
    copy.style.paddingTop = `${first ? first.top - top : 0}px`;
  }

  /**
   * Draws another screen. Opened from the link to `href`, it grows out of that
   * link; going back, the screen being left shrinks into it. With no such link
   * in view (a notification, a shared link) it is just there.
   * @param {{ opening: boolean, href: string, draw: () => void }} change
   */
  function change({ opening, href, draw }) {
    leaving?.remove();
    leaving = null;
    const from = opening && !still() ? boxOf(href) : null;
    const copy = still() || (opening && !from) ? null : copyOfPage();
    draw();
    const link = opening ? from : boxOf(href);
    if (!copy || !link) return;
    copy.show();
    const { layer } = copy;
    leaving = layer;
    const animation = layer.animate(opening ? growing(link) : shrinking(link), { duration: MOVE_MS, easing: EASE, fill: "forwards" });
    animation.onfinish = () => layer.remove();
  }

  /** @param {Box} link */
  function growing({ top, right, bottom, left }) {
    /** @param {string} hole */
    const around = (hole) => ({ clipPath: `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${hole})` });
    return [
      around(`${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px`),
      around("0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%"),
    ];
  }

  /** @param {Box} link */
  const shrinking = ({ top, right, bottom, left }) => [
    { clipPath: "inset(0px 0px 0px 0px)", opacity: 1 },
    { clipPath: `inset(${top}px ${view.innerWidth - right}px ${view.innerHeight - bottom}px ${left}px)`, opacity: 0 },
  ];

  return { redraw, freeze, unfreeze, drawn, keepGlows, change };
}
