import { answerTap, keysIfStillAsked } from "./agent-question.js";
import { readScreen } from "./screen.js";
import { agentPanel, showHelpersStep, stepToTask, stepTowards, taskRows } from "./subagents.js";

/**
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./subagents.js").Progress} Progress
 * @typedef {import("./subagents.js").Step} Step
 * @typedef {ReturnType<typeof import("./session.js").createSession>} Session
 * @typedef {(screen: Screen, progress: Progress) => Step} Next
 * @typedef {{ route: import("./session.js").Route, aim: string, next: Next, progress: Progress }} LastStep a step key sent, and the run that sent it
 */

const STEP_MS = 150;
const MAX_STEPS = 16;

/**
 * @param {LastStep} last
 * @param {Screen} screen
 */
function notShownYet({ next, progress }, screen) {
  const step = next(screen, progress);
  if ("wait" in step) return true;
  // Several arrows can be drawn one at a time: a cursor short of its row is still on its way.
  return progress.sent === "moves" && "refused" in step && Boolean(agentPanel(screen)?.focused || taskRows(screen));
}

/**
 * @param {{
 *   session: Pick<Session, "snapshot" | "subscribe" | "sendKey" | "sendChosenKeys" | "sendChosenText">,
 *   liveScreen: () => Screen | null,
 *   notify: (message: string, options?: { error?: boolean }) => void,
 *   timers: { setTimeout: (run: () => void, ms: number) => unknown },
 * }} options
 */
export function createAnswering({ session, liveScreen, notify, timers }) {
  let answerInFlight = false;
  /** @type {import("./session.js").Route | null} */
  let bringing = null;
  /** @type {Map<string | undefined, LastStep>} */
  const lastSteps = new Map();

  function forgetStepOnceDrawn() {
    const { route, output } = session.snapshot();
    const last = lastSteps.get(route.paneId);
    if (!last || bringing === route || output.text === null) return;
    const step = last.next(readScreen(output.text), last.progress);
    if ("keys" in step || "done" in step) lastSteps.delete(route.paneId);
  }
  session.subscribe(forgetStepOnceDrawn);

  /** @param {number} number */
  async function answerWith(number) {
    const asked = liveScreen()?.question ?? null;
    const tap = answerTap(asked, number);
    if (!tap.send) {
      notify(tap.message, { error: tap.error });
      return;
    }
    if (answerInFlight) return;
    answerInFlight = true;
    try {
      const sent = await session.sendChosenKeys((text) => keysIfStillAsked(asked, readScreen(text).question, number));
      if (sent.status === "ignored") return;
      if (sent.status === "unchosen") notify(`${tap.label} not sent. The question changed; check it again.`, { error: true });
      else if (sent.error) notify(`${tap.label} not sent. ${sent.error.message}`, { error: true });
      else notify(tap.typing ? "Type your answer in the box below." : `Sent ${tap.label}`);
    } finally {
      answerInFlight = false;
    }
  }

  /**
   * @param {Next} next
   * @param {string} label
   * @param {string} there what to say once it is on screen
   * @param {string} [aim] what tells it from the other taps
   */
  async function bringToScreen(next, label, there, aim = label) {
    // Each opening is its own Route object, so coming back to the same agent is a new one.
    const { route } = session.snapshot();
    const left = () => session.snapshot().route !== route;
    const forgetOwn = () => {
      if (lastSteps.get(route.paneId)?.route === route) lastSteps.delete(route.paneId);
    };
    if (bringing === route) return;
    bringing = route;
    /** @type {Progress} */
    let progress = { sent: null };
    try {
      for (let read = 0; read < MAX_STEPS; read++) {
        /** @type {{ step: Step | null }} */
        const chosen = { step: null };
        const sent = await session.sendChosenKeys((text) => {
          if (left()) return null;
          const screen = readScreen(text);
          const last = lastSteps.get(route.paneId);
          if (last && last.route !== route) {
            if (notShownYet(last, screen)) return null;
            lastSteps.delete(route.paneId);
            if (last.aim === aim && last.progress.sent === "enter") progress = last.progress;
          }
          const step = next(screen, progress);
          chosen.step = step;
          if (!("keys" in step)) return null;
          lastSteps.set(route.paneId, { route, aim, next, progress: step.then });
          return step.keys;
        });
        if (sent.status === "refused" && chosen.step) forgetOwn();
        if (left() || sent.status === "ignored") return;
        if (sent.error) {
          notify(`${label} stopped. ${sent.error.message}`, { error: true });
          return;
        }
        const taken = chosen.step;
        if (taken && "done" in taken) {
          notify(there);
          return;
        }
        if (taken && "refused" in taken) {
          notify(taken.refused, { error: true });
          return;
        }
        if (taken && "keys" in taken) progress = taken.then;
        await new Promise((resolve) => timers.setTimeout(() => resolve(undefined), STEP_MS));
        if (left()) return;
      }
      lastSteps.delete(route.paneId);
      notify(`${label} didn't finish. Check the screen and try again.`, { error: true });
    } finally {
      if (bringing === route) bringing = null;
      if (!left()) forgetOwn();
    }
  }

  return {
    answerWith,

    /**
     * @param {string} key
     * @param {string} label
     */
    async sendKey(key, label) {
      if (liveScreen()?.question && /^[1-9]$/.test(key)) return answerWith(Number(key));
      const sent = await session.sendKey(key);
      if (sent.status === "ignored") return;
      if (sent.error) notify(`${label} not sent. ${sent.error.message}`, { error: true });
      else notify(`Sent ${label}`);
    },

    backToMain: () => bringToScreen((screen, progress) => stepTowards(screen, "main", progress), "Back to main", "Main is on screen."),

    openQuestion: () => bringToScreen((screen, progress) => stepTowards(screen, "waiting", progress), "Open the question", "The question is on screen."),

    /** @param {{ name: string, row: number }} target */
    openHelper: (target) => bringToScreen((screen, progress) => stepToTask(screen, target, progress), `Opening ${target.name}`, `${target.name} is on screen. Send it a message to carry on.`, `${target.row} ${target.name}`),

    async showHelpers() {
      /** @type {{ step: ReturnType<typeof showHelpersStep> | null }} */
      const chosen = { step: null };
      const sent = await session.sendChosenText((text) => {
        chosen.step = showHelpersStep(readScreen(text));
        return "text" in chosen.step ? chosen.step.text : null;
      });
      if (sent.status === "ignored") return;
      const taken = chosen.step;
      if (sent.error) notify(`Show helpers stopped. ${sent.error.message}`, { error: true });
      else if (taken && "refused" in taken) notify(taken.refused, { error: true });
      else notify("Atomic's /tasks is on screen. Tap the paused helper to open it.");
    },
  };
}
