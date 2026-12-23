/**
 * A press belongs to the screen it began on. The browser sends its click, and
 * a long press's contextmenu, to whatever is under the finger by then, so once
 * the screen has changed they are dropped. Each carries its press's pointerId.
 * A click with no press (a key, a script) carries -1 and always goes through. So
 * does the keyboard's contextmenu, which Chromium gives the mouse's id: only its
 * button, -1, tells it from a right-click, and a touch long press has -1 as well.
 * @param {Pick<Window, "addEventListener">} page
 */
export function createPressGuard(page) {
  let screen = 0;
  /** @type {Map<number, number>} the screen each press began on, by its pointerId */
  const pressedOn = new Map();

  /** @param {PointerEvent} event */
  const dropStale = (event) => {
    if ((pressedOn.get(event.pointerId) ?? screen) === screen) return;
    event.preventDefault();
    event.stopPropagation();
  };

  page.addEventListener("pointerdown", (event) => pressedOn.set(event.pointerId, screen), true);
  page.addEventListener("pointercancel", (event) => pressedOn.delete(event.pointerId), true);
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
      pressedOn.delete(event.pointerId);
    },
    true,
  );

  return {
    /** Another screen is open, or the same one again, as after the page was hidden: presses still down belong to the one before. */
    screenChanged() {
      screen++;
    },
  };
}
