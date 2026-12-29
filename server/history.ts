// Earlier messages of an Atomic agent's conversation. herdr only returns
// the visible screen for Atomic agents, so the server reads Atomic's own session
// store, READ-ONLY: the SQLite file is opened with `readonly: true` (SQLite's
// SQLITE_OPEN_READONLY), and the only statements here are the SELECTs below.
// Nothing writes, checkpoints, vacuums or locks it for writing.
import { Database } from "bun:sqlite";
import { MAX_ANCHOR_CHARS, MAX_ANCHORS, holdsAnchor, pipeTables, withoutLinkTargets, type PipeTable } from "../web/pipe-table.js";
import { plainText, readScreen } from "../web/screen.js";
import { agentOnScreen, hasName, promptState, shownAgent, subagentsAtWork, type Helper, type SavedHelper } from "../web/subagents.js";
import { CONTROL, matchKey } from "../web/wrap.js";
import { HerdrError, errorMessage, isRecord, parseJson, type Agent, type Herdr } from "./herdr";

export const STORE_RETRY_MS = 30_000;
const DEFAULT_PAGE = 30;
const MAX_PAGE = 100;
const BATCH = 100;
const MAX_SCAN = 3000;
const MAX_CANDIDATES = 40;
const MATCH_MIN_KEY_CHARS = 24;
const JOIN_MIN_KEY_CHARS = 12;
const JOIN_MISSES = 3;
// How many replies before a session's latest are tried when the latest is too short to match.
const EARLIER_REPLIES = 4;
const SUMMARY_MAX = 80;
const TABLE_SESSIONS = 10;
const TABLE_ENTRIES = 60;

export type Block = { kind: "text"; text: string } | { kind: "tool"; name: string; summary: string };
export type Message = { seq: number; role: "user" | "assistant"; blocks: Block[]; partial?: true };
// `join`: the seq of the oldest message with a line on the live screen. Asked
// again with `from` set to it, after the screen has moved on, the first page
// holds just the messages from that seq up to the new join: what scrolled off.
export type HistoryPage =
  | { history: { session: string; messages: Message[]; before: number | null; join?: number } }
  | { history: null; reason: "no_match" | "ambiguous" | "unavailable" };

type HistoryQuery = { before?: number; limit?: number; from?: number };

// The tables in the latest saved messages of the folder's latest sessions that
// have a row with one of the asked anchors (see `anchorOf` in web/table.js).
export type SavedTables = { tables: PipeTable[] };

// The model and thinking level of the agent on Atomic's screen, from its saved
// session; null when no one session is certain to be its. `shown` is which
// agent that screen showed (see agentOnScreen in web/subagents.js), so the page
// never puts a subagent's model on main or the other way round. `session` is
// what the page may ask with again in this turn (see ModelQuery), `seq` herdr's
// count then, and `age` how long ago, in ms, the model or level last changed.
type LatestModel = { model: { id: string; level: string | null } | null; age: number | null };
// `subagents`: those that a row main's screen lists without a model can be; none when main's session isn't certain.
export type AgentModel = LatestModel & { shown: string | null; session: string | null; seq: number | null; subagents?: SavedHelper[] };

// `kept`: the session this turn's screen matched before, for when its words
// have scrolled off. The page vouches it is the same turn; when it wasn't
// watching, it sends the `seq` of then: herdr counts on when an agent stops,
// asks, or starts another session, so the same count is the same session.
type ModelQuery = { kept?: string; seq?: number };

const CANDIDATES_SQL =
  "SELECT id, internal FROM session_sessions WHERE cwd = ?1 ORDER BY internal, modified_at DESC LIMIT ?2";
const ENTRIES_SQL =
  "SELECT seq, CASE WHEN json_extract(entry_json, '$.type') = 'message' AND json_extract(entry_json, '$.message.role') IN ('user', 'assistant') THEN entry_json END AS json " +
  "FROM session_entries WHERE session_id = ?1 AND seq > ?2 AND seq < ?3 ORDER BY seq DESC LIMIT ?4";
// Since Atomic 0.10.11 a fork shares its parent's history instead of copying
// it: the fork's seqs base+1 .. base+(last-first+1) are the rows first..last
// that `source` stores under its own id, and every other seq is a row the
// fork stores itself. An older store has no such table.
const SEGMENTS_SQL =
  "SELECT source_id AS source, from_seq AS first, to_seq AS last, base_seq AS base FROM session_fork_segments WHERE session_id = ?1 ORDER BY base_seq DESC LIMIT ?2";
// A session's latest change of model or thinking level can be tens of thousands
// of entries back. Both are short, and the length of a long one costs no read of it.
const SETTING_SQL =
  "SELECT seq, entry_json AS json FROM session_entries WHERE session_id = ?1 AND seq > ?2 AND seq < ?3 AND octet_length(entry_json) < 4096 AND entry_json LIKE ?5 ORDER BY seq DESC LIMIT ?4";
const SETTINGS = { model: '{"type":"model_change"%', level: '{"type":"thinking_level_change"%' };
const MAX_SEGMENTS = 512;
const LAST_SEQ_SQL = "SELECT last_seq FROM session_sessions WHERE id = ?1 LIMIT ?2";
const PARENT_SQL = "SELECT json_extract(header_json, '$.parentSessionId') AS parent FROM session_sessions WHERE id = ?1 LIMIT ?2";
// A subagent's record starts as Atomic writes it; a prefix match reads a long
// session about four times faster than json_extract, and a record written
// otherwise is just not found (no helper confirmed paused).
const CHILDREN_SQL = "SELECT entry_json AS json FROM session_entries WHERE session_id = ?1 AND entry_json LIKE ?2 ORDER BY seq DESC LIMIT ?3";
const CHILD_RECORD = '{"type":"custom","customType":"subagent-child"%';
const MAX_CHILD_RECORDS = 5000;
// How many helpers' own sessions are looked through for one still at work below a paused helper.
const MAX_HELPER_SESSIONS = 64;

export type SessionStore = ReturnType<typeof openSessionStore>;

type EntryRow = { seq: number; json: string | null };
const isEntryRow = (row: unknown): row is EntryRow =>
  isRecord(row) && Number.isSafeInteger(row.seq) && (row.json === null || typeof row.json === "string");
type Segment = { source: string; first: number; last: number; base: number };
const isSegment = (row: unknown): row is Segment =>
  isRecord(row) && typeof row.source === "string" && [row.first, row.last, row.base].every((value) => Number.isSafeInteger(value));

type ReadStored = (sessionId: string, after: number, before: number, limit: number) => EntryRow[];

export function openSessionStore(path: string) {
  const db = new Database(path, { readonly: true });
  const candidates = db.query(CANDIDATES_SQL);
  const entries = db.query(ENTRIES_SQL);
  // The candidates last read that Atomic marks internal: a helper's own session.
  const internal = new Set<string>();
  // The rows `sessionId` stores itself with a seq between the two, newest first.
  const storedBy =
    (select: (...bounds: Parameters<ReadStored>) => unknown[]): ReadStored =>
    (sessionId, after, before, limit) => {
      if (limit <= 0 || before - after <= 1) return [];
      const rows = select(sessionId, after, before, limit);
      if (!rows.every(isEntryRow)) throw new Error("Atomic's session store returned an entry the server couldn't read.");
      return rows;
    };
  const stored = storedBy((...bounds) => entries.all(...bounds));
  let segments: ReturnType<typeof db.query> | null | undefined;
  const segmentsOf = (sessionId: string): Segment[] => {
    if (segments === undefined) {
      try {
        segments = db.query(SEGMENTS_SQL);
      } catch (error) {
        if (!errorMessage(error).startsWith("no such table")) throw error;
        segments = null;
      }
    }
    return segments ? segments.all(sessionId, MAX_SEGMENTS).filter(isSegment) : [];
  };
  // The session's entries as Atomic shows them, a fork's inherited ones
  // read from the sessions that store them, under the fork's own seqs.
  const across =
    (read: ReadStored) =>
    (sessionId: string, before: number, limit: number): EntryRow[] => {
      const rows: EntryRow[] = [];
      let upper = before;
      for (const { source, first, last, base } of segmentsOf(sessionId)) {
        const top = base + (last - first + 1);
        rows.push(...read(sessionId, top, upper, limit - rows.length));
        const shift = base + 1 - first;
        rows.push(...read(source, first - 1, Math.min(upper, top + 1) - shift, limit - rows.length).map((row) => ({ ...row, seq: row.seq + shift })));
        upper = Math.min(upper, base + 1);
      }
      rows.push(...read(sessionId, 0, upper, limit - rows.length));
      return rows;
    };
  return {
    db,
    candidates: (cwd: string) =>
      candidates.all(cwd, MAX_CANDIDATES).flatMap((row) => {
        if (!isRecord(row) || typeof row.id !== "string") return [];
        if (row.internal) internal.add(row.id);
        else internal.delete(row.id);
        return [row.id];
      }),
    isInternal: (sessionId: string) => internal.has(sessionId),
    sourcesOf: (sessionId: string): string[] => [...new Set(segmentsOf(sessionId).map((segment) => segment.source))],
    // Only the entries the session stores itself (a fork's after its fork
    // point): a pane is matched by these, so a new fork doesn't match its parent's words.
    ownEntriesBefore: (sessionId: string, before: number, limit: number): EntryRow[] => stored(sessionId, 0, before, limit),
    entriesBefore: across(stored),
    // The latest change of the session's model or thinking level after the seq
    // `after`; only the session's own when that is one it stores itself.
    latestSetting: (sessionId: string, setting: keyof typeof SETTINGS, after = 0): unknown => {
      const read = storedBy((...bounds) => db.query(SETTING_SQL).all(...bounds, SETTINGS[setting]));
      const [row] = after ? read(sessionId, after, Number.MAX_SAFE_INTEGER, 1) : across(read)(sessionId, Number.MAX_SAFE_INTEGER, 1);
      return row?.json ? parseJson(row.json) : null;
    },
    lastSeq: (sessionId: string): number | null => {
      const row = db.query(LAST_SEQ_SQL).get(sessionId, 1);
      return isRecord(row) && Number.isSafeInteger(row.last_seq) ? Number(row.last_seq) : null;
    },
    // The session this one was started from (a helper's or a fork's parent), if any.
    parentOf: (sessionId: string): string | null => {
      const row = db.query(PARENT_SQL).get(sessionId, 1);
      return isRecord(row) && typeof row.parent === "string" ? row.parent : null;
    },
    // Every subagent record, newest first.
    children: (sessionId: string): unknown[] =>
      db.query(CHILDREN_SQL).all(sessionId, CHILD_RECORD, MAX_CHILD_RECORDS).flatMap((row) => {
        if (!isRecord(row) || typeof row.json !== "string") return [];
        const entry = parseJson(row.json);
        return isRecord(entry) && entry.customType === "subagent-child" && isRecord(entry.data) ? [entry.data] : [];
      }),
  };
}

// The helper records `session` wrote itself: a fork copies its parent's,
// which still name the parent as their owner.
const ownRecords = (records: unknown[], session: string) =>
  records.filter((record): record is Record<string, unknown> => isRecord(record) && isRecord(record.owner) && record.owner.sessionId === session);

// Each helper's latest record, of records newest first.
function latestRecords(records: Record<string, unknown>[]): Record<string, unknown>[] {
  const latest = new Map<string, Record<string, unknown>>();
  for (const record of records) if (typeof record.childId === "string" && !latest.has(record.childId)) latest.set(record.childId, record);
  return [...latest.values()];
}

// The helpers whose latest record says you paused them and nothing since:
// still running, `pausedByUser`, not resumed (that sets it false), finished
// or stopped (state "terminal").
const pausedHelperRecords = (records: Record<string, unknown>[]) =>
  latestRecords(records).filter((record) => record.state === "running" && record.pausedByUser === true && typeof record.agent === "string");

// The helpers Atomic's panel lists as not finished: at work, or released to wait for a call.
const listedRecords = (records: Record<string, unknown>[]) =>
  latestRecords(records).filter((record) => record.state === "running" || record.terminalStatus === "released");

const dispatchedAt = (record: Record<string, unknown>) => (isRecord(record.elapsedSpan) ? (record.elapsedSpan.dispatchedAt ?? null) : null);

// Whether a helper's records, newest first, show only its first run: none
// ended before the latest, and all have its task id, dispatch and launch, from
// a first one with no session yet. A task id alone proves nothing, as Atomic
// counts them anew each time it opens. One continued after a pause is
// dispatched again, and isn't told from one started again.
function isFirstRun(records: Record<string, unknown>[]): boolean {
  const [latest] = records;
  const same = (value: unknown, now: unknown) => (value ?? now) === now;
  return (
    records.at(-1)?.childSessionId === undefined &&
    (dispatchedAt(latest) !== null || latest.childSessionId === undefined) &&
    records.every((each) => (each === latest || each.state === "running") && each.taskId === latest.taskId && same(dispatchedAt(each), dispatchedAt(latest)) && same(each.launchLeafId, latest.launchLeafId))
  );
}

function showsMain(text: string): boolean {
  const screen = readScreen(text);
  return screen.atomic0990 && promptState(screen) !== null && shownAgent(screen) === null;
}

const folderOf = (agent: Agent) => (typeof agent.cwd === "string" ? agent.cwd : "");
const clean = (text: string) => text.replace(CONTROL, "");

const SUMMARY_KEYS = ["command", "cmd", "path", "file_path", "filePath", "pattern", "query", "url", "urls", "prompt", "description", "task", "message", "action", "name"];

function firstString(value: unknown, depth = 0): string | undefined {
  if (typeof value === "string") return value;
  if (depth > 3 || value === null || typeof value !== "object") return undefined;
  for (const item of Object.values(value)) {
    const found = firstString(item, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function toolSummary(args: unknown): string {
  let text: string | undefined;
  if (isRecord(args)) {
    for (const key of SUMMARY_KEYS) {
      text = firstString(args[key]);
      if (text) break;
    }
  }
  text ??= firstString(args) ?? "";
  const line = clean(text).replace(/\s+/g, " ").trim();
  return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line;
}

function toMessage(seq: number, json: string): Message | null {
  const entry = parseJson(json);
  const message = isRecord(entry) ? entry.message : undefined;
  if (!isRecord(message)) return null;
  const { role, content } = message;
  if (role !== "user" && role !== "assistant") return null;
  const parts: unknown[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  const blocks: Block[] = [];
  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
      blocks.push({ kind: "text", text: clean(part.text) });
    } else if (part.type === "toolCall" && typeof part.name === "string") {
      blocks.push({ kind: "tool", name: clean(part.name), summary: toolSummary(part.arguments) });
    }
  }
  return blocks.length ? { seq, role, blocks } : null;
}

type Unit = { block: number; key: string } & ({ kind: "text"; line: string } | { kind: "tool" });

function unitsOf(message: Message): Unit[] {
  return message.blocks.flatMap((block, index): Unit[] =>
    block.kind === "text"
      ? block.text.split("\n").map((line): Unit => ({ block: index, kind: "text", line, key: matchKey(withoutLinkTargets(line)) }))
      : [{ block: index, kind: "tool", key: matchKey(block.summary.replace(/…$/, "")).slice(0, 40) }],
  );
}

function blocksOf(message: Message, units: Unit[]): Block[] {
  const blocks: Block[] = [];
  let last = -1;
  for (const unit of units) {
    const previous = blocks.at(-1);
    if (unit.kind === "tool") blocks.push(message.blocks[unit.block]);
    else if (unit.block === last && previous?.kind === "text") previous.text += `\n${unit.line}`;
    else blocks.push({ kind: "text", text: unit.line });
    last = unit.block;
  }
  return blocks.filter((block) => block.kind === "tool" || block.text.trim());
}

function foundAbove(key: string, screen: string, at: number): number {
  const above = screen.slice(0, at);
  if (key.length >= JOIN_MIN_KEY_CHARS) return above.lastIndexOf(key);
  return above.endsWith(key) ? at - key.length : -1;
}

function onScreenFrom(units: Unit[], end: number, at: number, screen: string): number {
  let top = end;
  for (let i = end - 1; i >= 0; i--) {
    const key = units[i].key;
    if (!key) continue;
    const found = foundAbove(key, screen, at);
    if (found < 0) break;
    at = found;
    top = i;
  }
  return top;
}

function onScreen(units: Unit[], screen: string): "yes" | "no" | "unknown" {
  const evidence = units.filter((unit) => unit.key.length >= JOIN_MIN_KEY_CHARS);
  if (!evidence.length) return "unknown";
  return evidence.some((unit) => screen.includes(unit.key)) ? "yes" : "no";
}

function findJoin(messages: Iterable<Message>, screen: string): { message: Message; head: Block[] } | null {
  let oldest: { message: Message; units: Unit[] } | null = null;
  let misses = 0;
  for (const message of messages) {
    const units = unitsOf(message);
    const seen = onScreen(units, screen);
    if (seen === "yes") {
      oldest = { message, units };
      misses = 0;
    } else if (oldest && seen === "no" && ++misses >= JOIN_MISSES) {
      break;
    }
  }
  if (!oldest) return null;
  const first = oldest.units.findIndex((unit) => unit.key.length >= JOIN_MIN_KEY_CHARS && screen.includes(unit.key));
  let end = onScreenFrom(oldest.units, first, screen.indexOf(oldest.units[first].key), screen);
  while (end > 0 && !oldest.units[end - 1].key) end--;
  return { message: oldest.message, head: blocksOf(oldest.message, oldest.units.slice(0, end)) };
}

// A session's latest change of model and of thinking level, and how far it was read for them.
type Settings = { lastSeq: number; model: unknown; level: unknown };
const MAX_SETTINGS = 50;
const MAX_SESSION_ID = 200;

type ScanCursor = { lowestSeqRead: number; reachedSessionStart: boolean };

export function createHistory({ herdr, openStore, now = Date.now }: { herdr: Herdr; openStore: () => SessionStore; now?: () => number }) {
  let store: SessionStore | null = null;
  let failedAt: number | null = null;
  const matches = new Map<string, { cwd: string; session: string; screen: string; helper: boolean }>();
  const records = new Map<string, { lastSeq: number; own: Record<string, unknown>[] }>();
  const pausedMatches = new Map<string, { cwd: string; screen: string; session: string | null }>();
  const settings = new Map<string, Settings>();
  const unmatched = new Map<string, { cwd: string; screen: string; reason: "no_match" | "ambiguous" }>();

  function getStore(): SessionStore | null {
    if (store) return store;
    if (failedAt !== null && now() - failedAt < STORE_RETRY_MS) return null;
    try {
      store = openStore();
      failedAt = null;
    } catch (error) {
      if (failedAt === null) console.error(`Couldn't open Atomic's session store, so earlier messages are unavailable; trying again every ${STORE_RETRY_MS / 1000} s.`, error);
      failedAt = now();
    }
    return store;
  }

  function* walk(s: SessionStore, session: string, before: number, cursor: ScanCursor, own = false) {
    let next = before;
    let read = 0;
    while (read < MAX_SCAN) {
      const rows = own ? s.ownEntriesBefore(session, next, BATCH) : s.entriesBefore(session, next, BATCH);
      read += rows.length;
      for (const row of rows) {
        cursor.lowestSeqRead = row.seq;
        const message = row.json === null ? null : toMessage(row.seq, row.json);
        if (message) yield message;
      }
      if (rows.length < BATCH) {
        cursor.reachedSessionStart = true;
        return;
      }
      next = rows[rows.length - 1].seq;
    }
  }

  // The words a session is matched by: its latest reply's, or while that is
  // too short to tell sessions apart ("Noted."), one of the replies before it.
  function latestTextKeys(s: SessionStore, session: string): string[] {
    let earlier = 0;
    for (const message of walk(s, session, Number.MAX_SAFE_INTEGER, { lowestSeqRead: 0, reachedSessionStart: false }, true)) {
      if (message.role !== "assistant") continue;
      const text = message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n");
      if (!text.trim()) continue;
      const lines = text.split("\n").map((line) => matchKey(withoutLinkTargets(line))).filter((key) => key.length >= MATCH_MIN_KEY_CHARS);
      if (lines.length) return lines;
      const whole = matchKey(withoutLinkTargets(text));
      if (whole.length >= JOIN_MIN_KEY_CHARS) return [whole];
      if (earlier++ >= EARLIER_REPLIES) return [];
    }
    return [];
  }

  const shows = (s: SessionStore, session: string, screen: string) => latestTextKeys(s, session).some((key) => screen.includes(key));
  const sessionsShown = (s: SessionStore, cwd: string, screen: string) => s.candidates(cwd).filter((session) => shows(s, session, screen));

  function lookForSession(s: SessionStore, cwd: string, screen: string, main: boolean): string | "no_match" | "ambiguous" {
    const shown = sessionsShown(s, cwd, screen);
    const found = shown.length > 1 ? withoutNamedHelpers(s, shown) : shown;
    if (found.length > 1) return "ambiguous";
    // Main's chat only quotes a helper's words: a helper's session alone is not main's.
    return found.length === 1 && !(main && s.isInternal(found[0])) ? found[0] : "no_match";
  }

  function match(s: SessionStore, paneId: string, cwd: string, screen: string, main: boolean): string | "no_match" | "ambiguous" {
    // A helper's own session is matched again once the screen changes: main
    // may have come back, quoting the helper's words.
    const cached = matches.get(paneId);
    if (cached && cached.cwd === cwd && (!cached.helper || cached.screen === screen) && shows(s, cached.session, screen)) return cached.session;
    matches.delete(paneId);
    const known = unmatched.get(paneId);
    if (known && known.cwd === cwd && known.screen === screen) return known.reason;
    unmatched.delete(paneId);
    const found = lookForSession(s, cwd, screen, main);
    if (found === "no_match" || found === "ambiguous") unmatched.set(paneId, { cwd, screen, reason: found });
    else matches.set(paneId, { cwd, session: found, screen, helper: s.isInternal(found) });
    return found;
  }

  function ownOf(s: SessionStore, session: string): Record<string, unknown>[] {
    const lastSeq = s.lastSeq(session);
    if (lastSeq === null) return [];
    let known = records.get(session);
    if (!known || known.lastSeq !== lastSeq) {
      known = { lastSeq, own: ownRecords(s.children(session), session) };
      records.set(session, known);
    }
    return known.own;
  }

  // The session's latest model and thinking level, read again only from where
  // it was last read to, and not at all while the session has nothing new.
  function latestModel(s: SessionStore, session: string): LatestModel {
    const lastSeq = s.lastSeq(session) ?? 0;
    let known = settings.get(session);
    if (known?.lastSeq !== lastSeq) {
      const from = known && known.lastSeq < lastSeq ? known : { lastSeq: 0, model: null, level: null };
      const latest = (setting: "model" | "level") => s.latestSetting(session, setting, from.lastSeq) ?? from[setting];
      known = { lastSeq, model: latest("model"), level: latest("level") };
      settings.delete(session);
      settings.set(session, known);
      for (const [oldest] of settings) if (settings.size > MAX_SETTINGS) settings.delete(oldest);
    }
    const { model, level } = known;
    if (!isRecord(model) || typeof model.modelId !== "string") return { model: null, age: null };
    const changed = [model, level].flatMap((entry) => (isRecord(entry) && typeof entry.timestamp === "string" ? [Date.parse(entry.timestamp)] : [])).filter(Number.isFinite);
    return {
      model: { id: clean(model.modelId), level: isRecord(level) && typeof level.thinkingLevel === "string" ? clean(level.thinkingLevel) : null },
      age: changed.length ? now() - Math.max(...changed) : null,
    };
  }

  // The unfinished helpers of `session` with the name of a row listed on main's
  // screen, each with its own session's model; null until it has started, as
  // that session can still show its parent's.
  function savedHelpers(s: SessionStore, session: string, rows: Helper[]): SavedHelper[] {
    const own = ownOf(s, session);
    return listedRecords(own).flatMap((record) => {
      const task = record.title ?? record.task;
      const helper = { name: String(record.agent), task: typeof task === "string" ? task : null };
      if (!rows.some((row) => hasName(row, helper))) return [];
      const relaunched = !isFirstRun(own.filter((each) => each.childId === record.childId));
      return [{ ...helper, relaunched, model: record.launchModel && typeof record.childSessionId === "string" ? latestModel(s, record.childSessionId).model : null }];
    });
  }

  // Sessions forked or cloned from this one with no words of their own to be
  // matched by yet: a pane in one shows this one's words.
  const silentForks = (s: SessionStore, cwd: string, session: string) =>
    s.candidates(cwd).filter((other) => other !== session && !s.isInternal(other) && (s.sourcesOf(other).includes(session) || s.parentOf(other) === session) && !latestTextKeys(s, other).length);

  // `shown` without the helpers' own sessions, for Earlier messages and the
  // paused confirmation alike: a session is a helper's when
  // its parent is on screen too and the parent's own records name it, or,
  // with no parent in its header (Atomic 0.10.4 on), when another session on
  // screen names it as its helper in its own records; a fork, which no one
  // names, stays.
  function withoutNamedHelpers(s: SessionStore, shown: string[]): string[] {
    const shownSet = new Set(shown);
    // A fork's helpers from before its fork point are named in the records of the sessions it shares history with.
    const namesAsHelper = (namer: string, session: string) => [namer, ...s.sourcesOf(namer)].some((owner) => ownOf(s, owner).some((record) => record.childSessionId === session));
    const isNamedHelper = (session: string) => {
      const parent = s.parentOf(session);
      if (parent !== null) return shownSet.has(parent) && namesAsHelper(parent, session);
      return shown.some((other) => other !== session && namesAsHelper(other, session));
    };
    return shown.filter((session) => !isNamedHelper(session));
  }

  // The pane's session for confirming a paused helper: the one session left
  // of the folder's sessions whose latest words are on screen, once the
  // helpers' own sessions (which main quotes) are left out.
  function pausedMatch(s: SessionStore, paneId: string, cwd: string, screen: string): string | null {
    const known = pausedMatches.get(paneId);
    if (known && known.cwd === cwd && known.screen === screen) return known.session;
    const left = withoutNamedHelpers(s, sessionsShown(s, cwd, screen));
    const session = left.length === 1 ? left[0] : null;
    pausedMatches.set(paneId, { cwd, screen, session });
    return session;
  }

  function tablesIn(s: SessionStore, session: string, anchors: Set<string>): PipeTable[] {
    return s.entriesBefore(session, Number.MAX_SAFE_INTEGER, TABLE_ENTRIES).flatMap((row) => {
      const message = row.json === null ? null : toMessage(row.seq, row.json);
      if (message?.role !== "assistant") return [];
      return message.blocks
        .flatMap((block) => (block.kind === "text" ? pipeTables(block.text) : []))
        .filter((table) => holdsAnchor(table, anchors));
    });
  }

  // Whether a helper launched from `session`, or from a helper's session below
  // it, is still at work: its latest record running and not paused by you.
  // Atomic 0.12.10 lets a helper launch helpers of its own, each recorded in
  // its launcher's session, and pausing the launcher leaves them running.
  function helperAtWork(s: SessionStore, session: string, seen: Set<string>): boolean {
    if (seen.has(session) || seen.size >= MAX_HELPER_SESSIONS) return false;
    seen.add(session);
    return latestRecords(ownOf(s, session)).some(
      (record) => (record.state === "running" && record.pausedByUser !== true) || (typeof record.childSessionId === "string" && helperAtWork(s, record.childSessionId, seen)),
    );
  }

  return {
    // The helpers Atomic's saved session records as paused by you, for the
    // pane whose screen `text` is, when one session matches (see
    // pausedMatch); null when none or several do, the store can't be read,
    // none is paused, or a helper launched below a paused one still works.
    pausedHelpers(agent: Agent, text: string): string[] | null {
      const s = getStore();
      const cwd = folderOf(agent);
      if (!s || !cwd) return null;
      try {
        const session = pausedMatch(s, agent.pane_id, cwd, matchKey(plainText(text)));
        if (!session) return null;
        const paused = pausedHelperRecords(ownOf(s, session));
        const seen = new Set<string>();
        if (paused.some((record) => typeof record.childSessionId === "string" && helperAtWork(s, record.childSessionId, seen))) return null;
        return paused.length ? paused.map((record) => String(record.agent)) : null;
      } catch (error) {
        console.error(error);
        return null;
      }
    },

    async savedTables(paneId: string, anchors: string[]): Promise<SavedTables> {
      const agent = await herdr.get(paneId);
      const s = getStore();
      const cwd = folderOf(agent);
      if (!s || !cwd) return { tables: [] };
      const wanted = new Set(anchors);
      const found = new Map<string, PipeTable>();
      for (const session of s.candidates(cwd).slice(0, TABLE_SESSIONS)) {
        for (const table of tablesIn(s, session, wanted)) found.set(JSON.stringify(table), table);
      }
      return { tables: [...found.values()] };
    },

    // Nothing, and no error, whenever its session or model isn't certain. It
    // looks afresh, apart from what Earlier messages remember of a pane.
    async model(paneId: string, { kept, seq: keptAt }: ModelQuery = {}): Promise<AgentModel> {
      const agent = await herdr.get(paneId);
      const seq = agent.state_change_seq ?? null;
      const nothing = { shown: null, session: null, seq, model: null, age: null };
      if (agent.agent !== "atomic") return nothing;
      const text = await herdr.read(paneId);
      const screen = readScreen(text);
      const shown = agentOnScreen(screen);
      const rows = subagentsAtWork(screen)?.helpers.filter((helper) => !helper.model) ?? [];
      const unsure = { ...nothing, shown };
      const s = getStore();
      const cwd = folderOf(agent);
      if (!s || !cwd) return unsure;
      try {
        const found = lookForSession(s, cwd, matchKey(text), showsMain(text));
        // Main's words on a subagent's screen, or a subagent's on main's, are quoted there.
        const isIts = (session: string) => s.isInternal(session) === (shown !== null);
        const session = found !== "no_match" && found !== "ambiguous" && isIts(found) ? found : null;
        const listed = (certain: string) => (rows.length ? { subagents: savedHelpers(s, certain, rows) } : {});
        const stillKept = kept !== undefined && found !== "ambiguous" && (keptAt === undefined || keptAt === seq) && s.candidates(cwd).includes(kept) && isIts(kept);
        if (session !== null && !(stillKept && session === kept)) {
          const latest = latestModel(s, session);
          const forks = silentForks(s, cwd, session);
          if (!forks.length) return { shown, session, seq, ...latest, ...listed(session) };
          // Whichever of them it is, if they all have one model.
          return forks.every((fork) => JSON.stringify(latestModel(s, fork).model) === JSON.stringify(latest.model)) ? { ...unsure, ...latest } : unsure;
        }
        if (stillKept) return { shown, session: kept, seq, ...latestModel(s, kept), ...listed(kept) };
        // A helper, or a helper's own, can repeat main's words, but a list of helpers is main's.
        const mains = rows.length && found === "ambiguous" ? sessionsShown(s, cwd, matchKey(text)).filter((each) => !s.isInternal(each)) : [];
        return mains.length === 1 && !silentForks(s, cwd, mains[0]).length ? { ...unsure, ...listed(mains[0]) } : unsure;
      } catch (error) {
        console.error(error);
        return unsure;
      }
    },

    // `from`: only messages with this seq or a later one (see `join`).
    async page(paneId: string, { before, limit = DEFAULT_PAGE, from = 0 }: HistoryQuery = {}): Promise<HistoryPage> {
      const [agent, text] = await Promise.all([herdr.get(paneId), herdr.read(paneId)]);
      const s = getStore();
      if (!s) return { history: null, reason: "unavailable" };
      const cwd = folderOf(agent);
      const screen = matchKey(text);
      const session = cwd ? match(s, paneId, cwd, screen, showsMain(text)) : "no_match";
      if (session === "no_match" || session === "ambiguous") return { history: null, reason: session };

      const cursor: ScanCursor = { lowestSeqRead: before ?? Number.MAX_SAFE_INTEGER, reachedSessionStart: false };
      const messages: Message[] = [];
      let join: number | undefined;
      const fill = (older: Iterable<Message>) => {
        for (const message of older) {
          if (message.seq < from) {
            cursor.reachedSessionStart = true;
            return;
          }
          if (messages.length >= limit) return;
          messages.push(message);
        }
      };
      const messagesWalk = walk(s, session, before ?? Number.MAX_SAFE_INTEGER, cursor);
      if (before === undefined) {
        const found = findJoin(messagesWalk, screen);
        if (!found) return { history: null, reason: "no_match" };
        join = found.message.seq;
        if (found.head.length && join >= from) messages.push({ seq: join, role: found.message.role, blocks: found.head, partial: true });
        cursor.reachedSessionStart = join <= from;
        cursor.lowestSeqRead = join;
        if (!cursor.reachedSessionStart) fill(walk(s, session, join, cursor));
      } else {
        fill(messagesWalk);
      }
      const full = messages.length >= limit && !cursor.reachedSessionStart;
      const next = full ? messages[messages.length - 1].seq : cursor.reachedSessionStart ? null : cursor.lowestSeqRead;
      return { history: { session, messages: messages.reverse(), before: next, ...(join === undefined ? {} : { join }) } };
    },
  };
}

export function parseHistoryQuery(params: URLSearchParams): HistoryQuery {
  const number = (name: string, max: number) => {
    const value = params.get(name);
    if (value === null) return undefined;
    if (!/^[1-9][0-9]{0,14}$/.test(value) || Number(value) > max) {
      throw new HerdrError("bad_request", `\`${name}\` must be a whole number from 1 to ${max}.`);
    }
    return Number(value);
  };
  return { before: number("before", Number.MAX_SAFE_INTEGER), limit: number("limit", MAX_PAGE), from: number("from", Number.MAX_SAFE_INTEGER) };
}

export function parseModelQuery(params: URLSearchParams): ModelQuery {
  const kept = params.get("kept") ?? undefined;
  const seq = params.get("seq") ?? undefined;
  if ((kept !== undefined && (!kept || kept.length > MAX_SESSION_ID)) || (seq !== undefined && !/^[0-9]{1,15}$/.test(seq))) {
    throw new HerdrError("bad_request", "`kept` must be a session's ID and `seq` a whole number.");
  }
  return { kept, seq: seq === undefined ? undefined : Number(seq) };
}

export function parseTableAnchors(params: URLSearchParams): string[] {
  const anchors = params.getAll("row");
  if (anchors.length > MAX_ANCHORS || anchors.some((anchor) => !anchor || anchor.length > MAX_ANCHOR_CHARS)) {
    throw new HerdrError("bad_request", `Ask for 1 to ${MAX_ANCHORS} \`row\`s of 1 to ${MAX_ANCHOR_CHARS} characters.`);
  }
  return anchors;
}
