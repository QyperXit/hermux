// The home screen shows an agent's latest line: the last line of
// its recent output that the agent itself wrote. Atomic draws its own screen
// furniture below that line, and none of it may be shown as the agent's words.
import { CURSOR_MARK, questionLine } from "../web/agent-question.js";
import { FOOTER, PROMPT, isBoxTopRule, isRule, isUsage, proseEndingAt, readScreen, type Row, type Screen } from "../web/screen.js";
import { mayHidePaused, pausedHelpers, waitingLine, waitingSubagent, type Paused, type Waiting } from "../web/subagents.js";

const INTERRUPT = /^\s*esc to interrupt\b/;
// One spinner glyph (Atomic's ∀, a braille frame or a star), then a short
// message that ends in an ellipsis, e.g. "∀ Gestating..." or "⠋ Running... (esc Cancel)".
const SPINNER = /^\s*[∀\u2800-\u28ff✢✳✶✻✽]\s+\S.*?(?:\.\.\.|…)(?:\s+\([^)]*\))?\s*$/u;
// A row of a box Atomic draws: ╭ … ╮, │ … │, ╰───╯.
const PANEL = /^\s*[╭│╰].*[╮│╯]\s*$/;
// Atomic's key hints: transcript scroll, a question dialog's keys ("enter
// select · ↑/↓ navigate · esc cancel", or since 0.9.90 "↑↓ select · enter
// choose · esc cancel") and a tool row's expand hints ("(ctrl+o Expand)",
// "Press ctrl+o for live detail").
const HINT = /^\s*(?:↑↓ scroll\b|↑↓ select · .*· esc \S+\s*$|.*\benter select\b.*\besc cancel\b|.*\(.*\bExpand\)\s*$|Press \S+ for live detail\s*$)/;
// The rows Atomic adds to every question dialog itself.
const DIALOG_ROW = new RegExp(String.raw`^\s*(?:${CURSOR_MARK}\s*)?\d+\.\s+(?:Type something\.|Chat about this)\s*$`);
// The timer Atomic prints under a finished tool row: "Elapsed 6.0s", "Took 7.8s", "Observed for 10.0s".
const TOOL_TIMER = /^\s*(?:Elapsed|Took|Observed for)\s+\d+(?:\.\d+)?\s*(?:ms|s|m)\s*$/;

const isChrome = (line: string) =>
  !line.trim() ||
  isBoxTopRule(line) ||
  PROMPT.test(line) ||
  INTERRUPT.test(line) ||
  SPINNER.test(line) ||
  FOOTER.test(line) ||
  PANEL.test(line) ||
  HINT.test(line) ||
  DIALOG_ROW.test(line) ||
  TOOL_TIMER.test(line) ||
  isUsage(line);

// Atomic 0.9.90's own notices: the model switched, the context cleared;
// since 0.11 its folded run of background notices, "▸ 7 finished — latest:
// pip: cedar" or "▸ 9 agent updates · 7 finished · 2 resumed" (▾ opened);
// since 0.12.4 resumed helpers are named there, "▸ scribe-d72c15cb-1
// resumed — message from envoy-3156124c-1" or "▸ 2 subagents resumed — …",
// as in the two notices it folds: "↻ Woke scribe-d72c15cb-1 for a message
// from …" and "◯ scribe-d72c15cb-1 resumed · message arrived"; and its
// placeholder for a chat with nothing to show, such as a queued helper's:
// "Transcript unavailable" (with " · ‹reason›" when it has one).
const NOTICE = /^\s*(?:Model: \S+\/\S+(?: {2}\S+)?|⚛ Context cleared\b.*|[▸▾] (?:\d+ (?:finished|resumed|messages?|heartbeats?|agent updates)|\S+(?: \S+)? resumed)\b.*|↻ Woke \S.*|◯ \S+(?: \S+)? resumed · \S.*|Transcript unavailable(?: · \S.*)?)$/;
// Its start banner, from the top of its logo ("… Atomic v0.9.90"): the logo,
// lists such as [Skills], warnings, the update notice and its rules.
const LOGO = /[█░▙▟▛▜]/;
const LOGO_TOP = /[█▙▟] .*\bAtomic v\d+\.\d+\.\d+$/;
const BANNER_LIST = /^\[\w[\w ]*\]$/;
const BANNER_ROW = /^(?:Update Available|New version \S+ is available\b.*|Changelog: .*|Model scope: .*)$/;
// A warning wraps on a narrow pane; its rows run to the next rule or blank row.
const WARNING = /^Warning: /;
// A running tool's ticking time, and the expand hint after a row.
const RUNNING_TOOL = /^(\s*∀ \S.*\)) · \d+(?:s|m \d+s|h \d+m)$/;
const EXPAND = /\s+\(ctrl\+o to expand\)$/;
// Atomic 0.10's hint under a subagent's notice, "(ctrl+o for prompt, tool calls
// and full result)", or under a finished background command, "(ctrl+o to
// expand)", alone or as the notice's only output row, and a message
// queued for the agent on screen, "Steering: …" over "↳ alt+up to edit all
// queued messages".
const HINT_ROW = /^\s*(?:⎿\s+)?\(ctrl\+o (?:for [^)]*|to expand)\)\s*$/;
const QUEUED = /^\s*(?:(?:Steering|Follow-up): \S.*|↳ alt\+up to edit\b.*)$/;
// A task heartbeat's card: "♥ Task heartbeat · 2 tasks still running" over one
// "⎿  shell task-1-1-14 sleep 150; echo first · 1m" row per task ("⎿  … +3
// more" past five) and its hint, "/tasks to inspect · ctrl+o to expand" (on two
// rows where the pane is narrow).
const HEARTBEAT = /^\s*(?:♥ Task heartbeat\b.*|⎿ {2}(?:(?:shell|subagent) task-[\d-]+ .*|… \+\d+ more)|\/tasks to inspect(?: · ctrl\+o to expand)?|ctrl\+o to expand)$/;

function afterBanner(rows: Row[]): number {
  const top = rows.findIndex((row) => LOGO_TOP.test(row.text));
  if (top < 0) return 0;
  let list = false;
  let warning = false;
  let i = top;
  for (; i < rows.length; i++) {
    const text = rows[i].text.trim();
    if (!text) list = warning = false;
    else if (BANNER_LIST.test(text)) list = true;
    else if (isRule(text)) warning = false;
    else if (WARNING.test(text)) warning = true;
    else if (!list && !warning && !LOGO.test(text) && !BANNER_ROW.test(text)) break;
  }
  return i;
}

const tidied = (line: string) => line.replace(EXPAND, "").replace(RUNNING_TOOL, "$1");

// The last meaningful line of `herdr agent read` text, without surrounding
// whitespace, or null when the output has none. While Atomic 0.9.90 asks a
// question of its own, the line is that question; while a subagent of Atomic
// 0.10 waits for an answer, it names it. On a screen Atomic 0.9.90
// drew its banner and notices are skipped, a tool row is never joined to
// another row, and the expand hint and a running tool's time are dropped.
export function latestLine(text: string): string | null {
  return readLook(text).line;
}

function lineOf({ rows, chromeStart, question, atomic0990 }: Screen, waiting: Waiting | null): string | null {
  if (question) return questionLine(question);
  if (waiting) return waitingLine(waiting);
  const skipped = (row: Row) => isChrome(row.text) || (atomic0990 && (NOTICE.test(row.text) || HINT_ROW.test(row.text) || QUEUED.test(row.text) || HEARTBEAT.test(row.text)));
  const stops = (row: Row) => skipped(row) || (atomic0990 && row.band === "tool");
  const first = atomic0990 ? afterBanner(rows) : 0;
  for (let i = chromeStart - 1; i >= first; i--) {
    if (skipped(rows[i])) continue;
    const line = proseEndingAt(rows, i, stops)
      .runs.map((run) => run.text)
      .join("");
    return atomic0990 ? tidied(line) : line;
  }
  return null;
}

// The Latest line, whether the screen shows a question or a subagent of
// Atomic 0.10 waiting for an answer (its agent needs you while herdr says
// it works, as it does while a helper or background command still runs),
// the helpers it shows paused with nothing else at work (its agent is
// paused while herdr says it works), and whether it may hide a paused
// helper that only Atomic's saved session can confirm. `question` is what is
// asked, without the header or the subagent's name the Latest line adds.
export function readLook(text: string): { line: string | null; question: string | null; waiting: boolean; paused: Paused | null; unlisted: boolean } {
  const screen = readScreen(text);
  const waiting = waitingSubagent(screen);
  const question = (screen.question ? screen.question.text[screen.question.prompt] : waiting?.question) ?? null;
  return { line: lineOf(screen, waiting), question, waiting: waiting !== null || screen.question !== null, paused: waiting ? null : pausedHelpers(screen), unlisted: !waiting && mayHidePaused(screen) };
}

export function shellLatestLine(text: string): string | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim()) return lines[i].trim();
  return null;
}
