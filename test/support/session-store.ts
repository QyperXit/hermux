import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupAfterTests } from "./cleanup";

export const CWD = "/home/you/weather-app";

const SCHEMA = `
CREATE TABLE session_sessions (
  id TEXT PRIMARY KEY, cwd TEXT NOT NULL, created_at TEXT NOT NULL,
  header_json TEXT NOT NULL CHECK(json_valid(header_json)), internal INTEGER NOT NULL,
  last_seq INTEGER NOT NULL, modified_at TEXT NOT NULL, message_count INTEGER NOT NULL,
  first_message TEXT NOT NULL CHECK(json_valid(first_message)),
  name TEXT CHECK(name IS NULL OR json_valid(name)), has_name INTEGER NOT NULL,
  summary TEXT CHECK(summary IS NULL OR json_valid(summary)), summarized_through_id TEXT,
  summary_state TEXT NOT NULL CHECK(json_valid(summary_state)), revision TEXT NOT NULL DEFAULT '') STRICT;
CREATE TABLE session_entries (
  session_id TEXT NOT NULL, seq INTEGER NOT NULL, entry_id TEXT NOT NULL,
  entry_json TEXT NOT NULL CHECK(json_valid(entry_json)), PRIMARY KEY(session_id, seq)) STRICT;`;

// Atomic 0.10.11's fork table (its other fork tables aren't read): a fork's
// seqs base+1 .. base+(to-from+1) are the rows from .. to of `source_id`.
const FORK_SCHEMA = `
CREATE TABLE session_fork_segments (
  session_id TEXT NOT NULL, idx INTEGER NOT NULL, source_id TEXT NOT NULL,
  from_seq INTEGER NOT NULL, to_seq INTEGER NOT NULL, base_seq INTEGER NOT NULL,
  PRIMARY KEY(session_id, idx)) STRICT;
CREATE INDEX session_fork_segments_source ON session_fork_segments (source_id);`;

export type Entry = Record<string, unknown>;
// `firstSeq`: the seq of its first own entry (a fork's own start after its fork point).
export type Session = { id: string; cwd?: string; internal?: number; modified?: string; header?: Entry; entries: Entry[]; firstSeq?: number };
export type Segment = { session: string; source: string; from: number; to: number; base: number };

const insertSession = (db: Database, session: Session) => {
  db.run(
    "INSERT INTO session_sessions (id, cwd, created_at, header_json, internal, last_seq, modified_at, message_count, first_message, name, has_name, summary_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '\"\"', NULL, 0, '{}')",
    [session.id, session.cwd ?? CWD, "2026-10-29T00:00:00Z", JSON.stringify(session.header ?? {}), session.internal ?? 0, (session.firstSeq ?? 1) - 1 + session.entries.length, session.modified ?? "2026-10-29T10:00:00Z", session.entries.length],
  );
  insertEntries(db, session.id, session.firstSeq ?? 1, session.entries);
};

const insertEntries = (db: Database, sessionId: string, firstSeq: number, entries: Entry[]) =>
  entries.forEach((entry, index) =>
    db.run("INSERT INTO session_entries (session_id, seq, entry_id, entry_json) VALUES (?, ?, ?, ?)", [sessionId, firstSeq + index, `e${firstSeq + index}`, JSON.stringify(entry)]),
  );

// A new store in WAL mode, as Atomic keeps it; returns its path. With
// `segments`, it has Atomic 0.10.11's fork table, as an upgraded store does.
export function makeStore(sessions: Session[], { segments }: { segments?: Segment[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atomic-store-"));
  cleanupAfterTests(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "journal.sqlite");
  const db = new Database(path, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(SCHEMA);
  if (segments) {
    db.run(FORK_SCHEMA);
    segments.forEach((segment, idx) => db.run("INSERT INTO session_fork_segments VALUES (?, ?, ?, ?, ?, ?)", [segment.session, idx, segment.source, segment.from, segment.to, segment.base]));
  }
  for (const session of sessions) insertSession(db, session);
  db.close();
  return path;
}

export function addSession(path: string, session: Session) {
  const db = new Database(path);
  insertSession(db, session);
  db.close();
}

export function addEntries(path: string, sessionId: string, firstSeq: number, entries: Entry[]) {
  const db = new Database(path);
  insertEntries(db, sessionId, firstSeq, entries);
  db.close();
}

export function bumpLastSeq(path: string, sessionId: string, lastSeq: number) {
  const db = new Database(path);
  db.run("UPDATE session_sessions SET last_seq = ? WHERE id = ?", [lastSeq, sessionId]);
  db.close();
}
