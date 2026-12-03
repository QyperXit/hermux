import { need } from "./dom.js";
import { icon } from "./html.js";

export const composerHtml = () => `
      <form class="composer" autocomplete="off">
        <div class="attachments" role="group" aria-label="Attached images" aria-live="polite" hidden>
          <div class="attachment-row"></div>
          <p class="attachment-count"></p>
        </div>
        <div class="composer-box">
          <label class="visually-hidden" for="message">Message</label>
          <textarea id="message" name="message" rows="1" placeholder="Message" enterkeyhint="enter" spellcheck="true" autocapitalize="sentences"></textarea>
          <button class="attach" type="button" aria-label="Attach an image" aria-haspopup="dialog" aria-controls="clip-menu" aria-expanded="false">${icon("i-clip")}</button>
          <button class="slash" type="button" aria-label="Saved commands" aria-haspopup="dialog" aria-controls="saved-commands" aria-expanded="false">/</button>
          <button class="send" type="submit" aria-label="Send">${icon("i-up", "send-arrow")}${icon("i-sending", "send-busy")}</button>
        </div>
        <input class="attach-input" type="file" accept="image/*" multiple tabindex="-1" hidden>
        <input class="attach-camera" type="file" accept="image/*" capture="environment" tabindex="-1" hidden>
        <div class="clip-menu" id="clip-menu" role="dialog" aria-label="Attach an image" hidden>
          <button class="clip-item clip-camera" type="button">${icon("i-camera")}Take a photo</button>
          <button class="clip-item clip-gallery" type="button">${icon("i-picture")}Choose a picture</button>
        </div>
        <div class="saved" id="saved-commands" role="dialog" aria-label="Saved commands" hidden>
          <div class="saved-list"></div>
          <button class="saved-edit" type="button" aria-label="Edit saved commands" aria-controls="commands-editor">Edit</button>
        </div>
      </form>
      <p class="blocked-note" hidden><span class="lamp" data-status="blocked" aria-hidden="true"></span><span>Waiting for your answer. Read the question above, then pick with the keys.</span></p>
      <p class="prompt-note" hidden>Atomic's prompt isn't on screen: a panel is open in its place, and a message would go into it. Esc on the key row closes the panel.</p>`;

// The message box never answers a question by accident: hidden while a
// question is on the screen (`asked`) or the agent is blocked, unless
// `answering`: the question's own typing field is open, and the box, without
// attach and "/", types into it. A waiting subagent's card (`card`) leaves
// the main prompt free, so the box stays. While a panel covers Atomic's
// prompt (`covered`) the box hides and a line says why. `target` is whoever
// is on screen.
/**
 * @param {HTMLElement} screen the Terminal screen holding the composer
 * @param {{ target: string, sending: boolean, blocked: boolean, asked?: boolean, answering?: boolean, card?: boolean, covered?: boolean }} state
 * @returns {boolean} whether "/" and attach are hidden: the box is hidden, or it types into a question
 */
export function drawComposer(screen, { target, sending, blocked, asked = false, answering = false, card = false, covered = false }) {
  const typing = (blocked || asked) && answering;
  const waits = !typing && (asked || (blocked && !card));
  const uncovered = !typing && !waits && covered;
  const hidden = waits || uncovered;
  const message = `Message ${target}`;
  /** @type {HTMLTextAreaElement} */
  const field = need(screen, "#message");
  field.placeholder = typing ? "Your answer" : message;
  need(screen, 'label[for="message"]').textContent = typing ? `Your answer for ${target}` : message;
  /** @type {HTMLButtonElement} */
  const send = need(screen, ".send");
  send.disabled = sending;
  send.setAttribute("aria-busy", String(sending));
  send.setAttribute("aria-label", `${sending ? "Sending" : "Send"} ${typing ? "your answer " : ""}to ${target}`);
  need(screen, ".saved").setAttribute("aria-label", `Send a saved command to ${target}`);
  need(screen, ".composer").hidden = hidden;
  need(screen, ".attach").hidden = typing;
  need(screen, ".slash").hidden = typing;
  need(screen, ".blocked-note").hidden = !waits;
  need(screen, ".prompt-note").hidden = !uncovered;
  return hidden || typing;
}
