// herdr's frames place every row with a cursor move, so they can't say where a
// long line wrapped; the read's recent-unwrapped text can, and so the pushed
// text is byte for byte what a poll returns: the Reader, the Join and Earlier
// messages see no difference.
import { Terminal, type IBufferCell } from "@xterm/headless";
import { errorMessage, HerdrError, isRecord, type Frame, type Herdr, type Observation, type Pane } from "./herdr";

// The canvas the stream is observed on. herdr pads a pane to it, or clips it,
// and never resizes it, so the canvas is at least OBSERVE_ROWS tall and never
// shorter than the pane when the watch began: a pane that grows within it
// stays in view.
export const OBSERVE_COLS = 400;
export const OBSERVE_ROWS = 300;

// What a viewing page is told: `output`, the open Terminal's text, as the
// output endpoint returns it; `watch`, whether its output is streamed now
// (true) or the page should poll it (false).
export type WatchEvent = { type: "output"; pane_id: string; text: string } | { type: "watch"; pane_id: string; streaming: boolean };
export type Viewer = (event: WatchEvent) => void;

export type Timers = { setTimeout(run: () => void, ms: number): unknown; clearTimeout(id: unknown): void };

type Watched = {
  paneId: string;
  viewers: Set<Viewer>;
  term: Terminal | null;
  observation: Observation | null;
  generation: number;
  lastScreen: string | null;
  lastPushedText: string | null;
  toldStreaming: boolean;
  reading: boolean;
  changedDuringRead: boolean;
  drawnDuringPace: boolean;
  wait: number;
  closed: boolean;
  pace?: unknown;
  retry?: unknown;
  grace?: unknown;
};

const reportedRows = (pane: Pane) => {
  const rows = isRecord(pane.scroll) ? pane.scroll.viewport_rows : undefined;
  return typeof rows === "number" && Number.isInteger(rows) && rows > 0 ? rows : 0;
};

function styleOf(cell: IBufferCell) {
  const codes: string[] = [];
  if (cell.isBold()) codes.push("1");
  if (cell.isDim()) codes.push("2");
  if (cell.isItalic()) codes.push("3");
  if (cell.isUnderline()) codes.push("4");
  if (cell.isBlink()) codes.push("5");
  if (cell.isInverse()) codes.push("7");
  if (cell.isInvisible()) codes.push("8");
  if (cell.isStrikethrough()) codes.push("9");
  if (cell.isOverline()) codes.push("53");
  const colour = (base: number, palette: boolean, rgb: boolean, value: number) => {
    if (palette) codes.push(`${base};5;${value}`);
    else if (rgb) codes.push(`${base};2;${(value >> 16) & 255};${(value >> 8) & 255};${value & 255}`);
  };
  colour(38, cell.isFgPalette(), cell.isFgRGB(), cell.getFgColor());
  colour(48, cell.isBgPalette(), cell.isBgRGB(), cell.getBgColor());
  return codes.join(";");
}

function lastPossiblyShownRow(term: Terminal) {
  const buffer = term.buffer.active;
  const cell = buffer.getNullCell();
  for (let y = term.rows - 1; y >= 0; y--) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!line) continue;
    if (line.translateToString(true) !== "") return y;
    for (let x = 0; x < term.cols; x++) if (line.getCell(x, cell) && !cell.isAttributeDefault()) return y;
  }
  return -1;
}

export function screenText(term: Terminal): string {
  const buffer = term.buffer.active;
  const cell = buffer.getNullCell();
  const rows: string[] = [];
  const lastRow = lastPossiblyShownRow(term);
  for (let y = 0; y <= lastRow; y++) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!line) break;
    const runs: { style: string; chars: string }[] = [];
    for (let x = 0; x < term.cols; x++) {
      if (!line.getCell(x, cell) || cell.getWidth() === 0) continue;
      const style = cell.isAttributeDefault() ? "" : styleOf(cell);
      const chars = cell.getChars() || " ";
      const last = runs[runs.length - 1];
      if (last && last.style === style) last.chars += chars;
      else runs.push({ style, chars });
    }
    while (runs.length && runs[runs.length - 1].style === "") {
      const last = runs[runs.length - 1];
      last.chars = last.chars.trimEnd();
      if (last.chars) break;
      runs.pop();
    }
    rows.push(runs.map(({ style, chars }) => `\x1b[0m${style ? `\x1b[${style}m` : ""}${chars}`).join("") + (runs.length ? "\x1b[0m" : ""));
  }
  while (rows.length && rows[rows.length - 1] === "") rows.pop();
  return rows.join("\n");
}

export function createWatcher({
  herdr,
  cols = OBSERVE_COLS,
  minRows = OBSERVE_ROWS,
  paceMs = 100,
  graceMs = 5_000,
  retryMs = { first: 500, max: 10_000 },
  timers = { setTimeout, clearTimeout },
}: {
  herdr: Pick<Herdr, "pane" | "observe" | "readStyled">;
  cols?: number;
  minRows?: number;
  paceMs?: number;
  graceMs?: number;
  retryMs?: { first: number; max: number };
  timers?: Timers;
}) {
  const watched = new Map<string, Watched>();
  const viewing = new Map<Viewer, string>();

  const isCurrent = (entry: Watched, run: number) => !entry.closed && run === entry.generation;

  const forgetScreen = (entry: Watched) => {
    entry.lastScreen = null;
  };

  const tell = (entry: Watched, event: WatchEvent) => {
    for (const viewer of entry.viewers) viewer(event);
  };

  function setStreaming(entry: Watched, streaming: boolean) {
    if (entry.toldStreaming === streaming) return;
    entry.toldStreaming = streaming;
    tell(entry, { type: "watch", pane_id: entry.paneId, streaming });
  }

  function endStream(entry: Watched) {
    timers.clearTimeout(entry.pace);
    entry.pace = undefined;
    entry.drawnDuringPace = false;
    entry.observation?.stop();
    entry.observation = null;
    entry.term?.dispose();
    entry.term = null;
    forgetScreen(entry);
  }

  function close(entry: Watched) {
    entry.closed = true;
    timers.clearTimeout(entry.retry);
    timers.clearTimeout(entry.grace);
    endStream(entry);
    watched.delete(entry.paneId);
  }

  function lost(entry: Watched, run: number, error: unknown) {
    if (!isCurrent(entry, run)) return;
    endStream(entry);
    setStreaming(entry, false);
    console.error(`Live output: the stream of ${entry.paneId} stopped (${errorMessage(error)}). Retrying.`);
    timers.clearTimeout(entry.retry);
    entry.retry = timers.setTimeout(() => open(entry), entry.wait);
    entry.wait = Math.min(entry.wait * 2, retryMs.max);
  }

  async function open(entry: Watched) {
    const run = ++entry.generation;
    try {
      const rows = Math.max(reportedRows(await herdr.pane(entry.paneId)), minRows);
      if (!isCurrent(entry, run)) return;
      const term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
      entry.term = term;
      entry.observation = herdr.observe(entry.paneId, { cols, rows }, { frame: (frame) => onFrame(entry, run, term, frame), end: (error) => lost(entry, run, error) });
    } catch (error) {
      lost(entry, run, error);
    }
  }

  function onFrame(entry: Watched, run: number, term: Terminal, frame: Frame) {
    if (!isCurrent(entry, run)) return;
    if (frame.width !== term.cols || frame.height !== term.rows) term.resize(frame.width, frame.height);
    term.write(frame.bytes, () => {
      if (!isCurrent(entry, run)) return;
      // The read may take in this frame's screen, so the next look reads again even if the screen is back as it was.
      if (entry.reading) forgetScreen(entry);
      if (entry.pace) entry.drawnDuringPace = true;
      else look(entry, run, term);
    });
  }

  function look(entry: Watched, run: number, term: Terminal) {
    if (!isCurrent(entry, run)) return;
    const screen = screenText(term);
    if (screen === entry.lastScreen) return;
    entry.lastScreen = screen;
    entry.pace = timers.setTimeout(() => {
      entry.pace = undefined;
      if (!entry.drawnDuringPace) return;
      entry.drawnDuringPace = false;
      look(entry, run, term);
    }, paceMs);
    read(entry);
  }

  async function read(entry: Watched) {
    if (entry.reading) {
      entry.changedDuringRead = true;
      return;
    }
    entry.reading = true;
    try {
      do {
        entry.changedDuringRead = false;
        const run = entry.generation;
        try {
          const text = await herdr.readStyled(entry.paneId);
          if (!isCurrent(entry, run) || !entry.observation) continue;
          const resumed = !entry.toldStreaming;
          entry.wait = retryMs.first;
          setStreaming(entry, true);
          if (resumed || text !== entry.lastPushedText) {
            entry.lastPushedText = text;
            tell(entry, { type: "output", pane_id: entry.paneId, text });
          }
        } catch (error) {
          if (!isCurrent(entry, run)) continue;
          forgetScreen(entry);
          setStreaming(entry, false);
          if (!(error instanceof HerdrError)) console.error(error);
        }
      } while (entry.changedDuringRead && !entry.closed);
    } finally {
      entry.reading = false;
    }
  }

  function unwatch(viewer: Viewer, paneId?: string) {
    const current = viewing.get(viewer);
    if (current === undefined || (paneId !== undefined && paneId !== current)) return;
    viewing.delete(viewer);
    const entry = watched.get(current);
    if (!entry) return;
    entry.viewers.delete(viewer);
    if (entry.viewers.size) return;
    timers.clearTimeout(entry.grace);
    entry.grace = timers.setTimeout(() => close(entry), graceMs);
  }

  return {
    // The viewer now views this pane (and no other). If its output is
    // streamed already, the viewer hears so at once, with the latest text.
    watch(viewer: Viewer, paneId: string) {
      if (viewing.get(viewer) !== paneId) unwatch(viewer);
      viewing.set(viewer, paneId);
      let entry = watched.get(paneId);
      if (!entry) {
        entry = { paneId, viewers: new Set(), term: null, observation: null, generation: 0, lastScreen: null, lastPushedText: null, toldStreaming: false, reading: false, changedDuringRead: false, drawnDuringPace: false, wait: retryMs.first, closed: false };
        watched.set(paneId, entry);
        open(entry);
      }
      timers.clearTimeout(entry.grace);
      entry.grace = undefined;
      entry.viewers.add(viewer);
      if (entry.toldStreaming && entry.lastPushedText !== null) {
        viewer({ type: "watch", pane_id: paneId, streaming: true });
        viewer({ type: "output", pane_id: paneId, text: entry.lastPushedText });
      }
    },
    unwatch,
    watched: () => [...watched.keys()],
    // Whether a page is viewing the pane now (not merely a stream kept for
    // the grace period): the notifier stays quiet about a pane someone is looking at.
    viewed: (paneId: string) => (watched.get(paneId)?.viewers.size ?? 0) > 0,
    stop() {
      for (const entry of [...watched.values()]) close(entry);
      viewing.clear();
    },
  };
}

export type Watcher = ReturnType<typeof createWatcher>;
