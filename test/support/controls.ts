import { createAttachment } from "../../web/attach.js";
import { composerHtml } from "../../web/composer.js";
import { drawTerminalControls } from "../../web/controls.js";
import { memoryStorage } from "../../web/home.js";
import { createKeyBar } from "../../web/key-bar.js";
import { attachPausedCard } from "../../web/paused-card.js";
import { attachQuestionCard } from "../../web/question-card.js";
import { readScreen } from "../../web/screen.js";
import { createSubagentList, lineHtml, listHtml } from "../../web/subagent-line.js";
import { stripHtml } from "../../web/subagent-strip.js";
import { asPageElement, fakePage } from "./fake-dom";
import { fakeClock } from "./fake-clock";

type Terminal = Parameters<typeof drawTerminalControls>[1]["terminal"];

const atomic = (status: string): Terminal => ({ pane_id: "w8:p1", kind: "atomic", status, cwd: "/home/you/garden", title: null, tab: { id: "w8:t1", label: "garden", number: 1 }, workspace: { id: "w8", label: "garden" } });

export function controlsScreen({ terminal = atomic, openPaused = async () => {} }: { terminal?: (status: string, kind?: string) => Terminal; openPaused?: () => Promise<void> } = {}) {
  const { root } = fakePage(`<p class="agent-model"></p>${lineHtml()}${stripHtml()}${listHtml()}<div class="output" tabindex="0"></div><div class="controls">${composerHtml()}<p class="notice"></p></div>`);
  const page = asPageElement(root);
  const keyBar = createKeyBar({ storage: memoryStorage(), timers: fakeClock().timers });
  keyBar.attach(page, { sendKey: () => {}, sendText: () => {}, announce: () => {} });
  const attachment = createAttachment({
    client: { isSample: false, uploadImage: async () => ({ path: "", name: "", size: 0 }) } as unknown as Parameters<typeof createAttachment>[0]["client"],
    previews: { create: () => "blob:x", revoke: () => {} },
    prepare: async (file) => ({ blob: file, name: file.name }),
  });
  attachment.attach(page);
  attachQuestionCard(page, async () => {});
  attachPausedCard(page, openPaused);
  const subagents = createSubagentList({ page: () => page });
  subagents.attach();
  const draw = (status: string, screen: string, kind?: string) => drawTerminalControls(page, { terminal: terminal(status, kind), sending: false, screen: readScreen(screen), model: null, ofHelper: (helper) => helper.model }, { keyBar, attachment, subagents });
  const shown = (selector: string) => root.querySelector(selector)!.shown;
  const click = (selector: string) => root.querySelector(selector)!.dispatch("click", { detail: 1 });
  return { root, draw, shown, click };
}
