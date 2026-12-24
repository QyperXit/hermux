import { takesTypedAnswer } from "./agent-question.js";
import { drawComposer } from "./composer.js";
import { drawPausedCard } from "./paused-card.js";
import { drawQuestionCard } from "./question-card.js";
import { drawAgentModel } from "./agent-model.js";
import { drawSubagentLine } from "./subagent-line.js";
import { drawSubagentStrip } from "./subagent-strip.js";
import { promptCovered, promptState, shownAgent, subagentsAtWork, taskRows, waitingSubagent } from "./subagents.js";
import { isAtomic, isShell, sendTarget } from "./terminals.js";

/**
 * @typedef {import("./types.js").Terminal} Terminal
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./subagents.js").Model} Model
 * @typedef {{ setHidden: (hidden: boolean) => void }} ClosesWithTheBox
 */

/**
 * @param {HTMLElement} page the Terminal screen
 * @param {{ terminal: Terminal, sending: boolean, screen: Screen | null, model: Model | null }} state
 * @param {{ keyBar: ClosesWithTheBox, attachment: ClosesWithTheBox, subagents: import("./subagent-line.js").SubagentList }} parts
 */
export function drawTerminalControls(page, { terminal, sending, screen, model }, { keyBar, attachment, subagents }) {
  const agentScreen = isShell(terminal) ? null : screen;
  const question = screen?.question ?? null;
  const shown = agentScreen ? shownAgent(agentScreen) : null;
  const waiting = agentScreen && !question ? waitingSubagent(agentScreen) : null;
  const target = shown ? `@${shown.name}` : sendTarget(terminal);
  const box = drawComposer(page, { target, sending, blocked: terminal.status === "blocked", asked: Boolean(question), answering: takesTypedAnswer(question), card: Boolean(waiting), covered: Boolean(agentScreen && promptCovered(agentScreen)) });
  const draft = Boolean(agentScreen && promptState(agentScreen) === "draft");
  drawQuestionCard(page, waiting, { target: sendTarget(terminal), draft });
  const paused = terminal.status === "paused" && agentScreen !== null && !question && !waiting && !shown;
  drawPausedCard(page, { shown: paused, listed: Boolean(agentScreen && taskRows(agentScreen)), draft });
  drawSubagentStrip(page, shown);
  drawSubagentLine(page, agentScreen && isAtomic(terminal) ? subagentsAtWork(agentScreen) : null, subagents);
  drawAgentModel(page, model);
  page.classList.toggle("has-question", Boolean(question));
  page.classList.toggle("has-subagent-card", Boolean(waiting));
  keyBar.setHidden(box.hidden || box.typing);
  attachment.setHidden(box.hidden);
}
