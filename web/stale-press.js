// How long a finger already on its way to the screen may still land on what changed places.
const SETTLE_MS = 300;
const TAPPABLE = "a, button, input, textarea, [data-copy]";

/**
 * What changed places on a screen that stays open, in px from its top. What is
 * between `top` and `bottom` is not what it was; what is from there to
 * `textBottom` moved down by `shift` (up when negative).
 * @typedef {{ top: number, bottom: number, textBottom: number, shift: number }} Change
 */

/** @param {EventTarget | null} target an element, or the document or window, which have no closest() */
const tappable = (target) => /** @type {Partial<Element> | null} */ (target)?.closest?.(TAPPABLE) ?? null;

/**
 * A press belongs to the screen it began on. The browser sends its click, and
 * a long press's contextmenu, to whatever is under the finger by then, so once
 * the screen has changed they are dropped. Each carries its press's pointerId.
 * A click with no press (a key, a script) carries -1 and always goes through. So
 * does the keyboard's contextmenu, which Chromium gives the mouse's id: only its
 * button, -1, tells it from a right-click, and a touch long press has -1 as well.
 * Where part of the screen changed places under a press, or just before one, its
 * click is dropped only when it would land on something to tap that was not
 * there before.
 * @param {Pick<Window, "addEventListener">} page
 * @param {{ now?: () => number, at?: (x: number, y: number) => Element | null }} [options] `at`: what is at a place on the screen
 */
export function createPressGuard(page, { now = Date.now, at = () => null } = {}) {
  let screen = 0;
  /** @type {Map<number, { screen: number, x: number, y: number, on: Element | null, replaced: boolean, shift: number }>} where each press began, by its pointerId */
  const presses = new Map();
  /** @type {{ change: Change, at: number } | null} */
  let last = null;

  /**
   * @param {{ y: number, replaced: boolean, shift: number }} press
   * @param {Change} change
   */
  function apply(press, { top, bottom, textBottom, shift }) {
    if (press.y >= top && press.y < bottom) press.replaced = true;
    else if (press.y >= bottom && press.y < textBottom) press.shift += shift;
  }

  /** @param {PointerEvent} event */
  function isStale(event) {
    const press = presses.get(event.pointerId);
    if (!press) return false;
    if (press.screen !== screen) return true;
    const under = tappable(event.target);
    if (!under || under === press.on) return false;
    return press.replaced || (press.shift !== 0 && tappable(at(press.x, press.y + press.shift)) !== under);
  }

  /** @param {PointerEvent} event */
  const dropStale = (event) => {
    if (!isStale(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  page.addEventListener(
    "pointerdown",
    (event) => {
      const press = { screen, x: event.clientX, y: event.clientY, on: tappable(event.target), replaced: false, shift: 0 };
      if (last && now() - last.at < SETTLE_MS) {
        apply(press, last.change);
        press.on = null;
      }
      presses.set(event.pointerId, press);
    },
    true,
  );
  page.addEventListener("pointercancel", (event) => presses.delete(event.pointerId), true);
  page.addEventListener(
    "contextmenu",
    (event) => {
      const fromKeyboard = event.pointerType === "mouse" && event.button === -1;
      if (!fromKeyboard) dropStale(event);
    },
    true,
  );
  page.addEventListener(
    "click",
    (event) => {
      if (event.detail === 0) return;
      dropStale(event);
      presses.delete(event.pointerId);
    },
    true,
  );

  return {
    /** Another screen is open, or the same one again, as after the page was hidden: presses still down belong to the one before. */
    screenChanged() {
      screen++;
      last = null;
    },

    /** @param {Change} change part of this screen changed places */
    partChanged(change) {
      last = { change, at: now() };
      for (const press of presses.values()) apply(press, change);
    },
  };
}
