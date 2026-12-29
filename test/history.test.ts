import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { Database } from "bun:sqlite";
import { dirname, resolve } from "node:path";
import { STORE_RETRY_MS, createHistory, openSessionStore, type AgentModel, type SessionStore } from "../server/history";
import { historyHtml } from "../web/history.js";
import { readScreen } from "../web/screen.js";
import { savedModel, subagentsAtWork } from "../web/subagents.js";
import type { FakeAgent } from "./fake-herdr";
import { makeHarness } from "./support/http";
import { CWD, addEntries, addSession, bumpLastSeq, makeStore, type Entry, type Session } from "./support/session-store";
import { FORK_LONG_TEXT, HELPER_ANSWER_TEXT } from "./support/atomic-01026";
import { HARBOR_ASKER, HARBOR_MAIN, QUAY_FORK, QUAY_PARENT, QUAY_SEGMENTS } from "./support/atomic-01026-store";

const PANE = "w8:p1";
const OTHER = "w8:p2";

const user = (text: string): Entry => ({ type: "message", message: { role: "user", content: [{ type: "text", text }], timestamp: 1 } });
const assistant = (...content: unknown[]): Entry => ({
  type: "message",
  message: { role: "assistant", content, api: "anthropic-messages", model: "claude-opus-5-5", stopReason: "stop" },
});
const text = (value: string) => ({ type: "text", text: value });
const thinking = (value: string) => ({ type: "thinking", thinking: value, thinkingSignature: "CAQSlgcKEAgTGAI4AUIIdGhpbmtpbmcSDDxwGZ" });
const toolCall = (name: string, args: unknown) => ({ type: "toolCall", id: "toolu_01", name, arguments: args });
const toolResult = (value: string): Entry => ({ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: value }] } });
const imageResult = (): Entry => ({
  type: "message",
  message: { role: "toolResult", toolName: "read", content: [{ type: "text", text: "Read image file [image/png]" }, { type: "image", data: "iVBORw0KGgo".repeat(50), mimeType: "image/png" }] },
});
const custom = (): Entry => ({ type: "custom", customType: "task-completion-ack", data: { completionId: "x" } });

const agent = (pane_id: string, cwd = CWD): FakeAgent => ({ agent: "atomic", pane_id, agent_status: "idle", state_change_seq: 1, cwd });

function setup({ store, screens, agents = [agent(PANE), agent(OTHER)] }: { store: string | null; screens: Record<string, string>; agents?: FakeAgent[] }) {
  let opened: SessionStore | null = null;
  let candidateLookups = 0;
  const openStore = () => {
    if (!store) throw new Error("no store");
    opened = openSessionStore(store);
    const candidates = opened.candidates;
    return { ...opened, candidates: (cwd: string) => (candidateLookups++, candidates(cwd)) };
  };
  const { fake, request } = makeHarness({ agents, outputs: screens }, { history: (herdr) => createHistory({ herdr, openStore }) });
  const get = async (path: string, { login, method = "GET" }: { login?: string | null; method?: string } = {}) => {
    const response = await request(method, path, { login });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  return { fake, get, opened: () => opened, candidateLookups: () => candidateLookups, setScreens: (next: Record<string, string>) => fake.setConfig({ agents, outputs: next }) };
}

const historyPath = (pane: string, query = "") => `/api/terminals/${encodeURIComponent(pane)}/history${query}`;
const allText = (messages: { blocks: { kind: string; text?: string; summary?: string }[] }[]) =>
  messages.flatMap((message) => message.blocks.map((block) => block.text ?? block.summary)).join("\n");

function numberedSession(id: string, turns: number, last = "the latest answer is on the screen right now") {
  const entries: Entry[] = [];
  for (let turn = 1; turn <= turns; turn++) {
    entries.push(user(`question number ${turn} about the release`));
    entries.push(assistant(thinking(`secret thinking ${turn}`), toolCall("bash", { command: `echo step ${turn}` })));
    entries.push(toolResult(`step ${turn}`));
    entries.push(custom());
    entries.push(assistant(text(turn === turns ? last : `answer number ${turn} for the release notes`)));
  }
  return { id, entries };
}
const ENTRIES_PER_TURN = numberedSession("count", 1).entries.length;
const MESSAGES_PER_TURN = 3;
const messageSeqs = (turn: number) => [1, 2, ENTRIES_PER_TURN].map((offset) => (turn - 1) * ENTRIES_PER_TURN + offset);
const screenOf = (...lines: string[]) => ` ${lines.join("\n ")}\n ───────\n ❯ \n (anthropic) claude-opus-5-5 • ~/weather-app\n`;

describe.concurrent("history pages", () => {
  test("user and assistant messages come in order, page by page, with no message twice and none missed", async () => {
    const store = makeStore([numberedSession("s1", 40)]);
    const { get } = setup({
      store,
      screens: { [PANE]: screenOf("question number 40 about the release", "$ echo step 40", "the latest answer is on the screen right now") },
    });
    const seen: number[] = [];
    const pages = [];
    let before: number | null | undefined;
    do {
      const { status, body } = await get(historyPath(PANE, `?limit=7${before ? `&before=${before}` : ""}`));
      expect(status).toBe(200);
      pages.push(body.history);
      seen.unshift(...body.history.messages.map((message: { seq: number }) => message.seq));
      before = body.history.before;
    } while (before !== null && pages.length < 50);
    expect(pages[0].session).toBe("s1");
    expect(pages.slice(0, -1).every((page) => page.messages.length === 7)).toBe(true);
    // Every page is in order, and the pages join without a gap or a repeat.
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen).size).toBe(seen.length);
    const historyTurns = 40 - 1;
    expect(seen.length).toBe(historyTurns * MESSAGES_PER_TURN);
    expect(seen[0]).toBe(1);
    expect(seen.at(-1)).toBe(historyTurns * ENTRIES_PER_TURN);
  });

  test("tool calls are one line each (tool name and a short argument summary); thinking, signatures, tool results and images are skipped", async () => {
    const long = `cd /home/you/project && ${"x".repeat(200)}`;
    const store = makeStore([
      {
        id: "s1",
        entries: [
          user("please check the build"),
          assistant(thinking("private reasoning"), text("Checking it."), toolCall("bash", { command: `${long}\nsecond line`, timeout: 10 }), toolCall("read", { path: "src/app.ts" })),
          imageResult(),
          toolResult("build output"),
          assistant(toolCall("ask_user_question", { questions: [{ header: "Platforms", question: "Which ones?" }] })),
          user("next question here please"),
          assistant(text("the latest answer is on the screen right now")),
        ],
      },
    ]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("next question here please", "the latest answer is on the screen right now") } });
    const { body } = await get(historyPath(PANE));
    expect(body.history.messages).toEqual([
      { seq: 1, role: "user", blocks: [{ kind: "text", text: "please check the build" }] },
      {
        seq: 2,
        role: "assistant",
        blocks: [
          { kind: "text", text: "Checking it." },
          { kind: "tool", name: "bash", summary: `${long.replace(/\s+/g, " ").slice(0, 79)}…` },
          { kind: "tool", name: "read", summary: "src/app.ts" },
        ],
      },
      { seq: 5, role: "assistant", blocks: [{ kind: "tool", name: "ask_user_question", summary: "Platforms" }] },
    ]);
    const raw = JSON.stringify(body);
    for (const skipped of ["private reasoning", "thinkingSignature", "CAQSlgcK", "iVBORw0KGgo", "build output", "Read image file"]) expect(raw).not.toContain(skipped);
    expect(body.history.before).toBeNull();
  });

  test("text is passed on exactly as stored, markup included; the page escapes it", async () => {
    const nasty = `<script>alert("x")</script> & 'quotes' $HOME`;
    const store = makeStore([{ id: "s1", entries: [user(nasty), assistant(text(`**bold** <img src=x onerror=alert(1)> \`<b>\``)), user("the newest question is on screen"), assistant(text("the latest answer is on the screen right now"))] }]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("the newest question is on screen", "the latest answer is on the screen right now") } });
    const { body } = await get(historyPath(PANE));
    expect(body.history.messages[0].blocks[0].text).toBe(nasty);
    const html = historyHtml(body.history.messages);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quotes&#39; $HOME");
    expect(html).toContain(`<span class="a-code">&lt;b&gt;</span>`);
    // Only the renderer's own tags and attributes reach the page.
    const tags = [...html.matchAll(/<([a-z]+)([^>]*)>/g)].map(([, tag, attributes]) => `${tag}${attributes.replace(/"[^"]*"/g, '""')}`);
    expect(new Set(tags)).toEqual(new Set(['div class="" data-seq=""', 'div class=""', 'p class=""', 'span class=""']));
  });
  test("control characters other than tab and newline are dropped from stored text", async () => {
    const store = makeStore([{ id: "s1", entries: [user("bell\x07 and\x01 del\x7f gone\ttab kept\nnext line"), user("the newest question is on screen"), assistant(text("the latest answer is on the screen right now"))] }]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("the newest question is on screen", "the latest answer is on the screen right now") } });
    const { body } = await get(historyPath(PANE));
    expect(body.history.messages[0].blocks[0].text).toBe("bell and del gone\ttab kept\nnext line");
  });
});

describe.concurrent("the Join with the live screen", () => {
  test("a message only partly on screen: its lines above the screen end the first page, and nothing on screen is repeated", async () => {
    const lines = Array.from({ length: 12 }, (_, n) => `paragraph line ${n + 1} of the long final report`);
    const store = makeStore([{ id: "s1", entries: [user("write the final report please"), assistant(text(lines.join("\n")))] }]);
    // The screen shows the report from line 8 down (the top scrolled away).
    const { get } = setup({ store, screens: { [PANE]: screenOf(...lines.slice(7)) } });
    const { body } = await get(historyPath(PANE));
    const messages = body.history.messages;
    expect(messages.map((message: { seq: number }) => message.seq)).toEqual([1, 2]);
    expect(messages[1].partial).toBe(true);
    expect(messages[1].blocks).toEqual([{ kind: "text", text: lines.slice(0, 7).join("\n") }]);
    expect(allText(messages)).not.toContain(lines[7]);
    // The next page starts below the partial message, so it is never sent again.
    expect(body.history.before).toBeNull();
  });

  test("messages fully on screen are left to the live screen; the first page ends just above them", async () => {
    const store = makeStore([numberedSession("s1", 3)]);
    const { get } = setup({
      store,
      screens: {
        [PANE]: screenOf("answer number 2 for the release notes", "question number 3 about the release", "$ echo step 3", "the latest answer is on the screen right now"),
      },
    });
    const { body } = await get(historyPath(PANE));
    const seqs = body.history.messages.map((message: { seq: number }) => message.seq);
    // Turn 1 (1, 2, 5), and turn 2's question and tool call (6, 7). Turn 2's answer (10) is on screen.
    expect(seqs).toEqual([1, 2, 5, 6, 7]);
  });

  test("a short line and a blank line just above the screen, but not on it, stay in the first page", async () => {
    // "final report" is short and also part of other lines on screen.
    const report = ["the opening paragraph of the final report", "final report", "", "paragraph line two of the long final report", "paragraph line three of the long final report"];
    const store = makeStore([{ id: "s1", entries: [user("write the final report please"), assistant(text(report.join("\n")))] }]);
    // The screen starts at "paragraph line two"; the lines above it scrolled away.
    const { get } = setup({ store, screens: { [PANE]: screenOf(...report.slice(3)) } });
    const { body } = await get(historyPath(PANE));
    const head = body.history.messages.at(-1);
    expect(head.partial).toBe(true);
    expect(head.blocks).toEqual([{ kind: "text", text: report.slice(0, 2).join("\n") }]);
  });

  test("a short line that is on screen just above the first long one is left to the live screen", async () => {
    const report = ["the opening paragraph of the final report", "final report", "paragraph line two of the long final report"];
    const store = makeStore([{ id: "s1", entries: [user("write the final report please"), assistant(text(report.join("\n")))] }]);
    const { get } = setup({ store, screens: { [PANE]: screenOf(...report.slice(1)) } });
    const { body } = await get(historyPath(PANE));
    expect(body.history.messages.at(-1).blocks).toEqual([{ kind: "text", text: report[0] }]);
  });
});

describe.concurrent("filling the gap while the agent keeps working", () => {
  test("after the screen moves on, ?from=<join> returns just what scrolled off, in order, with no older page fetched again", async () => {
    const store = makeStore([numberedSession("s1", 10, "answer number 10 for the release notes")]);
    const { get, setScreens } = setup({
      store,
      screens: { [PANE]: screenOf("question number 10 about the release", "$ echo step 10", "answer number 10 for the release notes") },
    });
    const first = (await get(historyPath(PANE))).body.history;
    expect(first.join).toBe(messageSeqs(10)[0]);
    expect(first.messages.at(-1).seq).toBe(messageSeqs(9).at(-1));

    // The agent works on: turns 11 to 14 are written, and the screen now shows only turn 14.
    addEntries(store, "s1", 51, numberedSession("s1", 14, "the latest answer is on the screen right now").entries.slice(50));
    setScreens({ [PANE]: screenOf("question number 14 about the release", "$ echo step 14", "the latest answer is on the screen right now") });
    const gap = (await get(historyPath(PANE, `?from=${first.join}&limit=100`))).body.history;
    const seqs = gap.messages.map((message: { seq: number }) => message.seq);
    expect(seqs).toEqual([10, 11, 12, 13].flatMap(messageSeqs));
    expect(gap.join).toBe(messageSeqs(14)[0]);
    expect(gap.before).toBeNull();
    const all = [...first.messages.map((message: { seq: number }) => message.seq), ...seqs];
    expect(all).toEqual([...new Set(all)].sort((a, b) => a - b));
    expect(all.length).toBe(13 * MESSAGES_PER_TURN);
  });

  test("a partial message at the Join comes back whole once it has scrolled off", async () => {
    const lines = Array.from({ length: 12 }, (_, n) => `paragraph line ${n + 1} of the long final report`);
    const store = makeStore([{ id: "s1", entries: [user("write the final report please"), assistant(text(lines.join("\n")))] }]);
    const { get, setScreens } = setup({ store, screens: { [PANE]: screenOf(...lines.slice(7)) } });
    const first = (await get(historyPath(PANE))).body.history;
    expect(first.join).toBe(2);
    expect(first.messages.at(-1).partial).toBe(true);
    addEntries(store, "s1", 3, [user("thanks, now tag the release"), assistant(text("the latest answer is on the screen right now"))]);
    setScreens({ [PANE]: screenOf("thanks, now tag the release", "the latest answer is on the screen right now") });
    const gap = (await get(historyPath(PANE, `?from=${first.join}&limit=100`))).body.history;
    expect(gap.messages).toEqual([{ seq: 2, role: "assistant", blocks: [{ kind: "text", text: lines.join("\n") }] }]);
    expect(gap.join).toBe(3);
    expect(gap.before).toBeNull();
  });

  test("more scrolled off than one page holds: the answer says so (before is not null)", async () => {
    const store = makeStore([numberedSession("s1", 3, "answer number 3 for the release notes")]);
    const { get, setScreens } = setup({
      store,
      screens: { [PANE]: screenOf("question number 3 about the release", "$ echo step 3", "answer number 3 for the release notes") },
    });
    const first = (await get(historyPath(PANE))).body.history;
    addEntries(store, "s1", 16, numberedSession("s1", 30, "the latest answer is on the screen right now").entries.slice(15));
    setScreens({ [PANE]: screenOf("question number 30 about the release", "$ echo step 30", "the latest answer is on the screen right now") });
    const gap = (await get(historyPath(PANE, `?from=${first.join}&limit=5`))).body.history;
    expect(gap.messages).toHaveLength(5);
    expect(gap.messages.every((message: { seq: number }) => message.seq >= first.join)).toBe(true);
    expect(gap.before).not.toBeNull();
  });
});

describe.concurrent("a pane that moves to another Atomic session", () => {
  test("the same pane's next answers come from the new session, so the page can tell and start again", async () => {
    const store = makeStore([numberedSession("s1", 10, "answer number 10 for the release notes")]);
    const { get, setScreens } = setup({
      store,
      screens: { [PANE]: screenOf("question number 10 about the release", "$ echo step 10", "answer number 10 for the release notes") },
    });
    const first = (await get(historyPath(PANE))).body.history;
    expect(first.session).toBe("s1");
    // /new in the same folder: s2 has said one thing, and it is on the screen.
    addSession(store, {
      id: "s2",
      modified: "2026-10-29T11:00:00Z",
      entries: [user("start something new"), assistant(text("the new session answers here")), user("and a second thing"), assistant(text("the new session's latest answer"))],
    });
    setScreens({ [PANE]: screenOf("and a second thing", "the new session's latest answer") });
    const gap = (await get(historyPath(PANE, `?from=${first.join}&limit=100`))).body.history;
    expect(gap.session).toBe("s2");
    expect(gap.messages.every((message: { seq: number }) => message.seq <= 4)).toBe(true);
    const older = (await get(historyPath(PANE, `?before=${first.messages[0].seq}&limit=5`))).body.history;
    expect(older.session).toBe("s2");
  });
});

describe.concurrent("panes with no match", () => {
  test("asked again with the same screen, a no-match pane doesn't look up its folder's sessions again", async () => {
    const store = makeStore([numberedSession("s1", 3)]);
    const { get, candidateLookups, setScreens } = setup({ store, screens: { [PANE]: screenOf("a fresh session that has said nothing yet") } });
    for (let i = 0; i < 5; i++) expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
    expect(candidateLookups()).toBe(1);
    // When its screen changes, it is checked again.
    setScreens({ [PANE]: screenOf("the latest answer is on the screen right now") });
    expect((await get(historyPath(PANE))).body.history.session).toBe("s1");
    expect(candidateLookups()).toBe(2);
  });
});

describe.concurrent("matching a pane to its session", () => {
  test("only the session in the pane's folder whose latest assistant text is on screen is used", async () => {
    const store = makeStore([
      numberedSession("other-folder", 3),
      { ...numberedSession("same-folder-older", 3, "an older session ended with a different answer"), modified: "2026-10-29T12:00:00Z" },
      numberedSession("match", 2, "the latest answer is on the screen right now"),
    ].map((session, index) => (index === 0 ? { ...session, cwd: "/home/you/elsewhere" } : session)));
    const { get } = setup({ store, screens: { [PANE]: screenOf("question number 2 about the release", "the latest answer is on the screen right now") } });
    const { body } = await get(historyPath(PANE));
    expect(body.history.session).toBe("match");
  });

  test("no session whose latest assistant text is on screen: no history, not a guess", async () => {
    const store = makeStore([numberedSession("s1", 3)]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("a fresh session that has said nothing yet") } });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
  });

  test("the same text in another folder's session doesn't count", async () => {
    const store = makeStore([{ ...numberedSession("s1", 3), cwd: "/home/you/elsewhere" }]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("the latest answer is on the screen right now") } });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
  });

  test("two sessions whose latest assistant text is on screen: no history", async () => {
    const store = makeStore([numberedSession("a", 3), numberedSession("b", 2)]);
    const { get } = setup({ store, screens: { [PANE]: screenOf("the latest answer is on the screen right now") } });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "ambiguous" });
  });

  test("the match is cached per pane, and checked again when the screen stops showing it", async () => {
    const store = makeStore([numberedSession("first", 3, "first session latest answer is visible"), numberedSession("second", 3, "second session latest answer is visible")]);
    const setupResult = setup({ store, screens: { [PANE]: screenOf("first session latest answer is visible") } });
    const { get, candidateLookups, setScreens } = setupResult;
    expect((await get(historyPath(PANE))).body.history.session).toBe("first");
    expect((await get(historyPath(PANE))).body.history.session).toBe("first");
    expect(candidateLookups()).toBe(1);
    // A new session in the same pane.
    setScreens({ [PANE]: screenOf("second session latest answer is visible") });
    expect((await get(historyPath(PANE))).body.history.session).toBe("second");
    expect(candidateLookups()).toBe(2);
    // Nothing of either on screen any more.
    setScreens({ [PANE]: screenOf("something else entirely is on this screen") });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
  });

  test("without a readable session store there is no history", async () => {
    const { get } = setup({ store: null, screens: { [PANE]: screenOf("anything") } });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "unavailable" });
  });
});

describe.concurrent("a session store that can't be opened", () => {
  test.serial("is logged once and not tried again until a back-off has passed; a store that appears is then used", async () => {
    const path = makeStore([numberedSession("s1", 3)]);
    renameSync(path, `${path}.away`);
    let clock = 1_000;
    let opens = 0;
    const openStore = () => {
      opens++;
      return openSessionStore(path);
    };
    const { request } = makeHarness(
      { agents: [agent(PANE)], outputs: { [PANE]: screenOf("the latest answer is on the screen right now") } },
      { history: (herdr) => createHistory({ herdr, openStore, now: () => clock }) },
    );
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const page = async () => (await (await request("GET", historyPath(PANE))).json()) as { history: { session: string } | null; reason?: string };
      expect(await page()).toEqual({ history: null, reason: "unavailable" });
      expect(await page()).toEqual({ history: null, reason: "unavailable" });
      expect([opens, errors.mock.calls.length]).toEqual([1, 1]);
      expect(String(errors.mock.calls[0][0])).toContain("session store");
      // Still missing once the back-off has passed: tried again, not logged again.
      clock = 1_000 + STORE_RETRY_MS - 1;
      expect(await page()).toEqual({ history: null, reason: "unavailable" });
      expect(opens).toBe(1);
      clock = 1_000 + STORE_RETRY_MS;
      expect(await page()).toEqual({ history: null, reason: "unavailable" });
      expect([opens, errors.mock.calls.length]).toEqual([2, 1]);
      // The store is back: used after the next back-off, and kept open.
      renameSync(`${path}.away`, path);
      clock = 1_000 + 2 * STORE_RETRY_MS - 1;
      expect(await page()).toEqual({ history: null, reason: "unavailable" });
      clock = 1_000 + 2 * STORE_RETRY_MS;
      expect((await page()).history?.session).toBe("s1");
      expect((await page()).history?.session).toBe("s1");
      expect([opens, errors.mock.calls.length]).toEqual([3, 1]);
    } finally {
      errors.mockRestore();
    }
  });
});

describe.concurrent("store rows in the wrong shape", () => {
  function looseStore(sessionId: unknown, entries: [seq: unknown, entry: unknown][]) {
    const path = makeStore([]);
    const db = new Database(path);
    db.run("DROP TABLE session_sessions");
    db.run("DROP TABLE session_entries");
    db.run("CREATE TABLE session_sessions (id, cwd, internal, modified_at)");
    db.run("CREATE TABLE session_entries (session_id, seq, entry_json)");
    db.run("INSERT INTO session_sessions VALUES (?, ?, 0, '2026-10-29')", [sessionId as number, CWD]);
    for (const [seq, entry] of entries) db.run("INSERT INTO session_entries VALUES (?, ?, ?)", [sessionId as number, seq as number, JSON.stringify(entry)]);
    db.close();
    return path;
  }
  const latest = "the latest answer is on the screen right now";
  const screens = { [PANE]: screenOf(latest) };
  const turn: [number, Entry][] = [[1, user("question number one about the release")], [2, assistant(text("answer number one for the release notes"))], [3, assistant(text(latest))]];

  test("a session whose id isn't text is not a candidate", async () => {
    const { get } = setup({ store: looseStore(42, turn), screens });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
  });

  test.serial("an entry whose seq isn't a whole number fails the request like any other store error, and is logged", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { get } = setup({ store: looseStore("s1", [[1.5, user("question number one about the release")], ...turn.slice(1)]), screens });
      expect(await get(historyPath(PANE))).toEqual({ status: 500, body: { error: { code: "server_error", message: "The server hit an unexpected error." } } });
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
    }
  });

  test("message entries in the wrong shape are skipped; the well-formed ones still come back", async () => {
    const wrong: Entry[] = [
      { type: "message", message: "user" },
      { type: "message", message: { role: "user", content: 5 } },
      { type: "message", message: { role: "assistant", content: [null, 7, "text", { type: "text", text: 9 }, { type: "toolCall", name: 3 }] } },
      { type: "message", message: { role: "assistant", content: { type: "text", text: "not a list" } } },
    ];
    const store = makeStore([{ id: "s1", entries: [user("question number one about the release"), ...wrong, assistant(text(latest))] }]);
    const { get } = setup({ store, screens });
    const { status, body } = await get(historyPath(PANE));
    expect(status).toBe(200);
    expect(body.history.messages).toEqual([{ seq: 1, role: "user", blocks: [{ kind: "text", text: "question number one about the release" }] }]);
  });
});

describe.concurrent("the history route", () => {
  const store = makeStore([numberedSession("s1", 3)]);
  const screens = { [PANE]: screenOf("the latest answer is on the screen right now") };

  for (const query of ["?before=0", "?before=-1", "?before=abc", "?before=", "?before=1.5", "?before=1e3", "?limit=0", "?limit=101", "?limit=", "?limit=ten", "?before=99999999999999999", "?from=0", "?from=abc", "?from="]) {
    test(`a bad query (${query}) is refused with 400 before herdr runs`, async () => {
      const { get, fake } = setup({ store, screens });
      const { status, body } = await get(historyPath(PANE, query));
      expect(status).toBe(400);
      expect(body.error.code).toBe("bad_request");
      expect(fake.calls()).toEqual([]);
    });
  }

  test("a target that isn't a pane ID is refused with 400 before herdr runs", async () => {
    const { get, fake } = setup({ store, screens });
    expect((await get(historyPath("--help"))).status).toBe(400);
    expect(fake.calls()).toEqual([]);
  });

  test("only GET is allowed", async () => {
    const { get, fake } = setup({ store, screens });
    for (const method of ["POST", "PUT", "DELETE"]) expect((await get(historyPath(PANE), { method })).status).toBe(405);
    expect(fake.calls()).toEqual([]);
  });

  test("403 without the right login, before herdr runs or the store opens", async () => {
    const { get, fake, opened } = setup({ store, screens });
    for (const login of [null, "", "someone.else@example.com"]) expect((await get(historyPath(PANE), { login })).status).toBe(403);
    expect(fake.calls()).toEqual([]);
    expect(opened()).toBeNull();
  });

  test("herdr is only asked for the agent (agent get) and its plain screen (pane read)", async () => {
    const { get, fake } = setup({ store, screens });
    await get(historyPath(PANE));
    await get(historyPath(PANE, "?before=3"));
    const commands = new Set(fake.calls().map((argv) => argv.slice(0, 2).join(" ")));
    expect(commands).toEqual(new Set(["agent get", "pane read"]));
    expect(fake.calls().filter((argv) => argv[1] === "read").every((argv) => !argv.includes("--format"))).toBe(true);
  });
});

describe.concurrent("saved tables for a live table", () => {
  const TABLE = "| Fruit | Notes |\n|---|---|\n| Plumcot | Sweet and **very** tart |\n| Figlet | Soft |";
  const OTHER = "| Fruit | Notes |\n|---|---|\n| Plumcot | Sweet and **very** tart |\n| Quincelet | Firm |";
  const PLUMCOT = "Plumcot Sweetandverytart";
  const tablesPath = (pane: string, ...rows: string[]) => historyPath(pane, `?${new URLSearchParams(rows.map((row) => ["row", row]))}`);
  const tableSession = (id: string, table: string, modified = "2026-10-29T10:00:00Z") => ({ id, modified, entries: [user("a table please"), assistant(text(`Here it is.\n\n${table}\n\nDone.`))] });
  const screens = { [PANE]: screenOf("a box table nothing else matches") };

  test("a table-only reply is found by its row, from the latest messages of the folder's sessions, though no history session matches", async () => {
    const { get } = setup({ store: makeStore([tableSession("s1", TABLE)]), screens });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "no_match" });
    expect((await get(tablesPath(PANE, PLUMCOT))).body).toEqual({ tables: [{ header: ["Fruit", "Notes"], rows: [["Plumcot", "Sweet and **very** tart"], ["Figlet", "Soft"]] }] });
    expect((await get(tablesPath(PANE, "Fruit Notes"))).body.tables).toHaveLength(1);
  });

  test("a row in no saved table, a table in another folder, or one older than the latest messages finds nothing", async () => {
    const old = { id: "s1", entries: [user("a table please"), assistant(text(TABLE)), ...numberedSession("x", 20).entries] };
    const { get } = setup({ store: makeStore([old, { ...tableSession("s2", TABLE), cwd: "/home/you/elsewhere" }]), screens });
    expect((await get(tablesPath(PANE, PLUMCOT))).body).toEqual({ tables: [] });
    expect((await get(tablesPath(PANE, "Plumcot Sweet"))).body).toEqual({ tables: [] });
  });

  test("each table holding a row comes once, from every session in the folder; the page decides between them", async () => {
    const { get } = setup({ store: makeStore([tableSession("s1", TABLE), tableSession("fork", TABLE, "2026-10-29T11:00:00Z"), tableSession("s3", OTHER)]), screens });
    const { tables } = (await get(tablesPath(PANE, PLUMCOT, "unknown"))).body;
    expect(tables.map((table: { rows: string[][] }) => table.rows[1][0]).sort()).toEqual(["Figlet", "Quincelet"]);
  });

  test("the tables come newest first: the latest session first, and in it the latest message first", async () => {
    const newer = { id: "s2", modified: "2026-10-29T12:00:00Z", entries: [assistant(text(OTHER)), user("again"), assistant(text(TABLE))] };
    const { get } = setup({ store: makeStore([tableSession("s1", OTHER.replace("Quincelet", "Medlar")), newer]), screens });
    const { tables } = (await get(tablesPath(PANE, PLUMCOT))).body;
    expect(tables.map((table: { rows: string[][] }) => table.rows[1][0])).toEqual(["Figlet", "Quincelet", "Medlar"]);
  });

  test("the user's own messages are not searched", async () => {
    const { get } = setup({ store: makeStore([{ id: "s1", entries: [user(TABLE), assistant(text("ok, noted"))] }]), screens });
    expect((await get(tablesPath(PANE, PLUMCOT))).body).toEqual({ tables: [] });
  });

  test("without a readable session store there are none", async () => {
    const { get } = setup({ store: null, screens });
    expect((await get(tablesPath(PANE, PLUMCOT))).body).toEqual({ tables: [] });
  });

  for (const rows of [[""], ["a", "b", "c", "d", "e"], ["x".repeat(4001)]]) {
    test(`a bad ask (${rows.length} rows, longest ${Math.max(...rows.map((row) => row.length))}) is refused with 400 before herdr runs`, async () => {
      const { get, fake } = setup({ store: makeStore([tableSession("s1", TABLE)]), screens });
      const { status, body } = await get(tablesPath(PANE, ...rows));
      expect([status, body.error.code]).toEqual([400, "bad_request"]);
      expect(fake.calls()).toEqual([]);
    });
  }

  test("herdr is only asked for the agent (agent get), never its screen", async () => {
    const { get, fake } = setup({ store: makeStore([tableSession("s1", TABLE)]), screens });
    await get(tablesPath(PANE, PLUMCOT));
    expect(fake.calls().map((argv) => argv.slice(0, 2).join(" "))).toEqual(["agent get"]);
  });
});

describe.concurrent("Atomic 0.10.26: a fork shares its parent's history", () => {
  const QUAY = QUAY_FORK.cwd;
  const quay = { agents: [agent(PANE, QUAY)] };
  type Page = { history: { session: string; before: number | null; messages: { seq: number; partial?: true; blocks: { text?: string }[] }[] } | null; reason?: string };
  async function everyPage(get: ReturnType<typeof setup>["get"], limit: number) {
    const pages: Page[] = [];
    let before: number | null | undefined;
    do {
      const { body } = await get(historyPath(PANE, `?limit=${limit}${before ? `&before=${before}` : ""}`));
      pages.push(body);
      before = body.history?.before;
    } while (before && pages.length < 100);
    const messages = [...pages].reverse().flatMap((page) => page.history?.messages ?? []);
    return { pages, sessions: [...new Set(pages.map((page) => page.history?.session ?? page.reason))], seqs: messages.map((message) => message.seq), texts: messages.map((message) => message.blocks[0]?.text ?? "") };
  }
  const textOf = (entry: Entry) => ((entry.message as { content: { text?: string }[] }).content[0]?.text ?? "");
  const messagesOf = (session: Session) =>
    session.entries.flatMap((entry, i) => (entry.type === "message" && ["user", "assistant"].includes((entry.message as { role: string }).role) ? [{ seq: (session.firstSeq ?? 1) + i, text: textOf(entry) }] : []));
  // The fork as Atomic shows it: the parent's seqs 1-19, then its own.
  const FORK_VIEW = [...messagesOf(QUAY_PARENT), ...messagesOf(QUAY_FORK)];

  test("Earlier messages page past the fork point to the start, every message once and in order, at any page size", async () => {
    const { get } = setup({ store: makeStore([QUAY_PARENT, QUAY_FORK], { segments: QUAY_SEGMENTS }), screens: { [PANE]: FORK_LONG_TEXT }, ...quay });
    for (const limit of [30, 5, 2, 1]) {
      const read = await everyPage(get, limit);
      expect(read.sessions).toEqual(["quay-fork"]);
      expect(read.seqs).toEqual(FORK_VIEW.filter((message) => message.seq <= read.seqs.at(-1)!).map((message) => message.seq));
      expect(read.seqs.slice(0, 2)).toEqual([5, 6]);
      expect(read.texts[0]).toBe("Reply with exactly this sentence and nothing else: The quay holds seven iron bollards painted green last spring.");
      expect(read.pages.at(-1)!.history!.before).toBeNull();
    }
  });

  test("a fork of a fork reads each run of its history from the session that stores it, under its own seqs", async () => {
    // As Atomic stores a real fork of a fork: the second fork skips two of its parent's own rows.
    const said = (role: "user" | "assistant", value: string): Entry => ({ type: "message", message: { role, content: [{ type: "text", text: value }] } });
    const leaf: Session = { id: "quay-leaf", cwd: QUAY, header: { version: 4, id: "quay-leaf", cwd: QUAY, parentSessionId: "quay-fork" }, firstSeq: 26, entries: [{ type: "custom" }, said("user", "In the leaf, which lamp was lit first on the breakwater?"), said("assistant", "In the leaf the green lamp on the breakwater was lit first, before the red one.")] };
    const segments = [...QUAY_SEGMENTS, { session: "quay-leaf", source: "quay-parent", from: 1, to: 19, base: 0 }, { session: "quay-leaf", source: "quay-fork", from: 22, to: 27, base: 19 }];
    const { get } = setup({ store: makeStore([QUAY_PARENT, QUAY_FORK, leaf], { segments }), screens: { [PANE]: screenOf("In the leaf the green lamp on the breakwater was lit first, before the red one.") }, ...quay });
    const read = await everyPage(get, 4);
    expect(read.sessions).toEqual(["quay-leaf"]);
    expect(read.seqs).toEqual([5, 6, 8, 9, 11, 12, 14, 15, 17, 18, 20, 22, 23, 25, 27]);
    expect(read.texts.slice(10)).toEqual([
      "In the fork the ferry timetable was pinned beside the chandlery door.",
      "Print the whole numbers from 300 to 530, one per line, as plain text, nothing else.",
      expect.stringMatching(/^300\n301\n/),
      "Reply with exactly this sentence and nothing else: Later the fork heard the foghorn sound twice across the estuary.",
      "In the leaf, which lamp was lit first on the breakwater?",
    ]);
  });

  test("a new fork with nothing said yet matches its parent, by the parent's own words; the fork never matches by words it only shares", async () => {
    const fresh = { ...QUAY_FORK, entries: QUAY_FORK.entries.slice(0, 1) };
    const { get } = setup({ store: makeStore([QUAY_PARENT, fresh], { segments: QUAY_SEGMENTS }), screens: { [PANE]: screenOf("The lamp on the east pier was relit after eleven dark years.") }, ...quay });
    const read = await everyPage(get, 30);
    expect(read.sessions).toEqual(["quay-parent"]);
    expect(read.seqs).toEqual([5, 6, 8, 9, 11, 12, 14, 15, 17]);
  });

  test("a store from before Atomic 0.10.11, with no fork table, reads as before", async () => {
    const { get } = setup({ store: makeStore([QUAY_PARENT]), screens: { [PANE]: screenOf("The lamp on the east pier was relit after eleven dark years.") }, ...quay });
    expect((await everyPage(get, 3)).seqs).toEqual([5, 6, 8, 9, 11, 12, 14, 15, 17]);
  });

  test.serial("a fork table that can't be read fails the read instead of showing the fork without its parent's messages, and the next read tries again", async () => {
    const TABLE = "| Bollard | Colour |\n|---|---|\n| North | Green |";
    const store = makeStore([{ ...QUAY_PARENT, entries: [...QUAY_PARENT.entries.slice(0, 18), assistant(text(TABLE))] }, QUAY_FORK], { segments: QUAY_SEGMENTS });
    const { get } = setup({ store, screens: { [PANE]: FORK_LONG_TEXT }, ...quay });
    const rename = (from: string, to: string) => {
      const db = new Database(store);
      db.run(`ALTER TABLE session_fork_segments RENAME COLUMN ${from} TO ${to}`);
      db.close();
    };
    const tables = historyPath(PANE, `?${new URLSearchParams([["row", "North Green"]])}`);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      rename("base_seq", "moved");
      for (const path of [historyPath(PANE), tables]) {
        const { status, body } = await get(path);
        expect([path, status, body.error?.code]).toEqual([path, 500, "server_error"]);
      }
      rename("moved", "base_seq");
      expect((await everyPage(get, 30)).seqs.slice(0, 2)).toEqual([5, 6]);
      expect((await get(tables)).body.tables).toHaveLength(1);
    } finally {
      errors.mockRestore();
    }
  });

  test("saved table cells are read through the fork's segments too", async () => {
    const TABLE = "| Bollard | Colour |\n|---|---|\n| North | Green |\n| South | Red |";
    const parent = { ...QUAY_PARENT, cwd: "/home/you/elsewhere", entries: [...QUAY_PARENT.entries.slice(0, 17), { type: "message", message: { role: "assistant", content: [{ type: "text", text: `Here.\n\n${TABLE}` }] } }, ...QUAY_PARENT.entries.slice(18)] };
    const { get } = setup({ store: makeStore([parent, QUAY_FORK], { segments: QUAY_SEGMENTS }), screens: { [PANE]: FORK_LONG_TEXT }, ...quay });
    const { body } = await get(historyPath(PANE, `?${new URLSearchParams([["row", "North Green"]])}`));
    expect(body).toEqual({ tables: [{ header: ["Bollard", "Colour"], rows: [["North", "Green"], ["South", "Red"]] }] });
  });
});

describe.concurrent("Atomic 0.10.26: a finished helper's answer on main's screen", () => {
  const HARBOR = HARBOR_MAIN.cwd;
  test("main's Earlier messages: the helper's own session, which main names as its helper, is left out", async () => {
    const { get } = setup({ store: makeStore([HARBOR_MAIN, HARBOR_ASKER]), screens: { [PANE]: HELPER_ANSWER_TEXT }, agents: [agent(PANE, HARBOR)] });
    const { body } = await get(historyPath(PANE));
    expect(body.history?.session).toBe("harbor-main");
    expect(body.history.messages.map((message: { seq: number; partial?: true }) => [message.seq, message.partial])).toEqual([[126, true]]);
  });

  test("a pane matched to the helper while its chat was shown matches main again once main's screen only quotes it", async () => {
    const { get, setScreens } = setup({ store: makeStore([HARBOR_MAIN, HARBOR_ASKER]), screens: { [PANE]: screenOf("Answer: User declined to answer questions.") }, agents: [agent(PANE, HARBOR)] });
    expect((await get(historyPath(PANE))).body.history?.session).toBe("harbor-asker");
    setScreens({ [PANE]: HELPER_ANSWER_TEXT });
    expect((await get(historyPath(PANE))).body.history?.session).toBe("harbor-main");
  });

  test("a pane showing the helper's own chat still matches the helper", async () => {
    const { get } = setup({ store: makeStore([HARBOR_MAIN, HARBOR_ASKER]), screens: { [PANE]: screenOf("Answer: User declined to answer questions.") }, agents: [agent(PANE, HARBOR)] });
    expect((await get(historyPath(PANE))).body.history?.session).toBe("harbor-asker");
  });

  test("two sessions on screen that don't name each other stay ambiguous", async () => {
    const other = { ...HARBOR_ASKER, id: "harbor-other", internal: 0, header: { version: 4, id: "harbor-other", cwd: HARBOR } };
    const { get } = setup({ store: makeStore([{ ...HARBOR_MAIN, entries: HARBOR_MAIN.entries.filter((entry) => entry.customType !== "subagent-child") }, HARBOR_ASKER, other]), screens: { [PANE]: HELPER_ANSWER_TEXT }, agents: [agent(PANE, HARBOR)] });
    expect((await get(historyPath(PANE))).body).toEqual({ history: null, reason: "ambiguous" });
  });
});

describe.concurrent("the model of the agent on Atomic's screen", () => {
  const RULE = "─".repeat(40);
  const modelPath = (pane: string) => `/api/terminals/${encodeURIComponent(pane)}/model`;
  const model = (provider: string, modelId: string): Entry => ({ type: "model_change", provider, modelId });
  const level = (thinkingLevel: string): Entry => ({ type: "thinking_level_change", thinkingLevel });
  const MAIN_WORDS = "The weekly chart now groups by session start.";
  const HELPER_WORDS = "Six of the eight weeks match the export so far.";
  const working = (words: string, rule = RULE) => ` ${words}\n\n ∀ Charting… (1m 20s · ↓ 2.9k tokens)\n ↑1k • ↓2k • 3.0%/1.0M (auto)\n${rule}\n❯\n${RULE}\nesc to interrupt · ↓ 1 agent · ? keys`;
  const HELPER_RULE = `${"─".repeat(8)} reviewer · Check the export ─`;
  const main = (...settings: Entry[]): Session => ({ id: "main", entries: [model("anthropic", "claude-opus-5-6"), level("medium"), user("check the chart"), ...settings, assistant(text(MAIN_WORDS))] });
  const helper: Session = { id: "helper", internal: 1, header: { internal: true }, entries: [model("anthropic", "claude-sonnet-5-6"), level("low"), assistant(text(HELPER_WORDS))] };
  const answered = async (options: Parameters<typeof setup>[0]) => (await setup(options).get(modelPath(PANE))).body as AgentModel;
  const read = async (options: Parameters<typeof setup>[0]) => {
    const { shown, model } = await answered(options);
    return { shown, model };
  };

  test("is the matched session's latest model and level, each wherever it was last changed", async () => {
    const screens = { [PANE]: working(MAIN_WORDS) };
    expect(await read({ store: makeStore([main()]), screens })).toEqual({ shown: null, model: { id: "claude-opus-5-6", level: "medium" } });
    expect(await read({ store: makeStore([main(level("high"), model("openai", "gpt-5.6-codex"), level("xhigh"))]), screens })).toEqual({ shown: null, model: { id: "gpt-5.6-codex", level: "xhigh" } });
    expect(await read({ store: makeStore([main(level("high"))]), screens })).toEqual({ shown: null, model: { id: "claude-opus-5-6", level: "high" } });
  });

  test("a change made later is found, whichever of the two changed", async () => {
    const store = makeStore([main()]);
    const { get } = setup({ store, screens: { [PANE]: working(MAIN_WORDS) } });
    const now = async () => (await get(modelPath(PANE))).body.model;
    expect(await now()).toEqual({ id: "claude-opus-5-6", level: "medium" });
    addEntries(store, "main", 5, [level("max")]);
    bumpLastSeq(store, "main", 5);
    expect(await now()).toEqual({ id: "claude-opus-5-6", level: "max" });
    addEntries(store, "main", 6, [model("anthropic", "claude-haiku-5-5"), assistant(text("ok"))]);
    bumpLastSeq(store, "main", 7);
    expect(await now()).toEqual({ id: "claude-haiku-5-5", level: "max" });
  });

  test("a subagent on screen has its own, and is named so the page can tell whose it is; main's words quoted by neither mix them up", async () => {
    const store = makeStore([main(), helper]);
    expect(await read({ store, screens: { [PANE]: working(HELPER_WORDS, HELPER_RULE) } })).toEqual({ shown: "reviewer · Check the export", model: { id: "claude-sonnet-5-6", level: "low" } });
    expect(await read({ store, screens: { [PANE]: working(HELPER_WORDS) } })).toEqual({ shown: null, model: null });
    expect(await read({ store, screens: { [PANE]: working(MAIN_WORDS, HELPER_RULE) } })).toEqual({ shown: "reviewer · Check the export", model: null });
  });

  test("main's own question, which hides its prompt, never shows the model of a helper it quotes", async () => {
    const screen = ` ${HELPER_WORDS}\n\n ∀ Questions · Roof · 2s\n╭────────────────────╮\n│  Roof              │\n│                    │\n│ Which roof?        │\n│                    │\n│ ❯ 1. Flat          │\n│   2. Pitched       │\n╰────────────────────╯\n  ↑↓ select · enter choose · esc cancel`;
    expect(await read({ store: makeStore([main(), helper]), screens: { [PANE]: screen } })).toEqual({ shown: null, model: null });
  });

  test("a fork has its parent's until it changes its own", async () => {
    const words = "In the fork the lamp on the pier was painted green again.";
    const parent: Session = { id: "parent", entries: [model("anthropic", "claude-opus-5-6"), level("medium"), user("a question"), assistant(text(MAIN_WORDS)), model("anthropic", "claude-haiku-5-5")] };
    const segments = [{ session: "fork", source: "parent", from: 1, to: 4, base: 0 }];
    const fork = (...own: Entry[]): Session => ({ id: "fork", firstSeq: 5, entries: [...own, assistant(text(words))] });
    const screens = { [PANE]: working(words) };
    expect((await read({ store: makeStore([parent, fork()], { segments }), screens })).model).toEqual({ id: "claude-opus-5-6", level: "medium" });
    expect((await read({ store: makeStore([parent, fork(level("low"))], { segments }), screens })).model).toEqual({ id: "claude-opus-5-6", level: "low" });
  });

  test("nothing when no session matches, two do, the session records no model, the pane is another kind of agent, or there is no store", async () => {
    const screens = { [PANE]: working(MAIN_WORDS) };
    const nothing = { shown: null, model: null };
    expect(await read({ store: makeStore([main()]), screens: { [PANE]: working("Something else entirely is on the screen.") } })).toEqual(nothing);
    expect(await read({ store: makeStore([main(), { ...main(), id: "twin" }]), screens })).toEqual(nothing);
    expect(await read({ store: makeStore([{ id: "main", entries: [level("high"), { type: "model_change", modelId: 7 }, assistant(text(MAIN_WORDS))] }]), screens })).toEqual(nothing);
    expect(await read({ store: null, screens })).toEqual(nothing);
    expect((await read({ store: makeStore([main()]), screens, agents: [{ ...agent(PANE), agent: "claude" }] })).model).toBeNull();
  });

  test("a level or model changed says how long ago, so the page can tell it from its own older reading", async () => {
    const at = (entry: Entry, minutes: number) => ({ ...entry, timestamp: new Date(Date.now() - minutes * 60_000).toISOString() });
    const minutes = async (...settings: Entry[]) => {
      const { age } = await answered({ store: makeStore([{ id: "main", entries: [...settings, assistant(text(MAIN_WORDS))] }]), screens: { [PANE]: working(MAIN_WORDS) } });
      return age === null ? null : Math.round(age / 60_000);
    };
    expect(await minutes(at(model("anthropic", "claude-opus-5-6"), 90), at(level("low"), 5))).toBe(5);
    expect(await minutes(at(level("low"), 50), at(model("anthropic", "claude-opus-5-6"), 7))).toBe(7);
    expect(await minutes(model("anthropic", "claude-opus-5-6"), { ...level("low"), timestamp: "soon" })).toBeNull();
  });

  describe("asked with the session matched earlier in the turn", () => {
    const TOOLS = working("● Bash(bun test) and many rows of its output, with nothing the agent said.");
    const OPUS = { shown: null, model: { id: "claude-opus-5-6", level: "medium" } };
    const NOTHING = { shown: null, model: null };
    const counted = (state_change_seq: number) => [{ ...agent(PANE), state_change_seq }];
    const ask = async (options: { sessions?: Session[]; screen?: string; query: string; seq?: number }) => {
      const { get } = setup({ store: makeStore(options.sessions ?? [main(), helper]), screens: { [PANE]: options.screen ?? TOOLS }, agents: counted(options.seq ?? 7) });
      const { status, body } = await get(`${modelPath(PANE)}?${options.query}`);
      return status === 200 ? { shown: body.shown, model: body.model } : status;
    };

    test("its model is read though the words are scrolled off, and a change made since shows", async () => {
      const store = makeStore([main()]);
      const { get } = setup({ store, screens: { [PANE]: TOOLS } });
      const now = async () => (await get(`${modelPath(PANE)}?kept=main`)).body;
      expect(await now()).toMatchObject({ ...OPUS, session: "main" });
      addEntries(store, "main", 5, [level("high")]);
      bumpLastSeq(store, "main", 5);
      expect((await now()).model.level).toBe("high");
      expect((await get(modelPath(PANE))).body).toMatchObject({ ...NOTHING, session: null });
    });

    test("another session matching replaces it, two matching drop it", async () => {
      const words = "This one is about the harbour lamps instead.";
      const other: Session = { id: "other", entries: [model("anthropic", "claude-haiku-5-5"), level("low"), assistant(text(words))] };
      const sessions = [main(), other];
      expect(await ask({ sessions, screen: working(words), query: "kept=main" })).toEqual({ shown: null, model: { id: "claude-haiku-5-5", level: "low" } });
      expect(await ask({ sessions, screen: working(`${words}\n ${MAIN_WORDS}`), query: "kept=main" })).toEqual(NOTHING);
    });

    test("when the page wasn't watching, only while herdr's count is the one of then", async () => {
      expect(await ask({ query: "kept=main&seq=7", seq: 7 })).toEqual(OPUS);
      expect(await ask({ query: "kept=main&seq=7", seq: 9 })).toEqual(NOTHING);
      expect(await ask({ query: "kept=main&seq=7", seq: 9, screen: working(MAIN_WORDS) })).toEqual(OPUS);
    });

    test("never a session of another folder, main's for a subagent, or a subagent's for main; a query that names none is refused", async () => {
      expect(await ask({ sessions: [{ ...main(), cwd: "/home/you/elsewhere" }], query: "kept=main" })).toEqual(NOTHING);
      expect(await ask({ query: "kept=helper" })).toEqual(NOTHING);
      expect(await ask({ query: "kept=main", screen: working("rows", HELPER_RULE) })).toEqual({ ...NOTHING, shown: "reviewer · Check the export" });
      for (const query of ["kept=", `kept=${"x".repeat(201)}`, "kept=main&seq=-1", "kept=main&seq=soon"]) expect([query, await ask({ query })]).toEqual([query, 400]);
    });

    test("Earlier messages match as strictly as ever, however often the model is asked for", async () => {
      const both = working(`${MAIN_WORDS}\n The twin's own words are on this screen too.`);
      for (const asked of [false, true]) {
        const { get, setScreens } = setup({ store: makeStore([main(), { id: "twin", entries: [user("a twin"), assistant(text("The twin's own words are on this screen too."))] }]), screens: {} });
        const earlier = async (screen: string) => {
          if (asked) {
            for (const between of [TOOLS, screen]) {
              setScreens({ [PANE]: between });
              await get(`${modelPath(PANE)}?kept=main`);
            }
          }
          setScreens({ [PANE]: screen });
          const { history, reason } = (await get(historyPath(PANE))).body;
          return history?.session ?? reason;
        };
        expect([asked, await earlier(working(MAIN_WORDS)), await earlier(both), await earlier(TOOLS), await earlier(both)]).toEqual([asked, "main", "main", "no_match", "ambiguous"]);
      }
    });
  });

  test("a fork or clone with no words of its own yet shows its parent's: unsure, unless they have one model", async () => {
    const parent: Session = { id: "parent", entries: [model("anthropic", "claude-opus-5-6"), level("high"), user("a question"), assistant(text(MAIN_WORDS))] };
    const forked = async (own: Entry[], { linked = true, internal = 0 } = {}) => {
      const fork: Session = { id: "fork", internal, firstSeq: 5, header: linked ? {} : { parentSessionId: "parent" }, entries: [user("try again"), ...own] };
      const segments = linked ? [{ session: "fork", source: "parent", from: 1, to: 4, base: 0 }] : [];
      const store = makeStore([parent, fork], { segments });
      const { session, model } = await answered({ store, screens: { [PANE]: working(MAIN_WORDS) } });
      return [session, model];
    };
    const opus = { id: "claude-opus-5-6", level: "high" };
    expect(await forked([model("anthropic", "claude-haiku-5-5"), level("low")])).toEqual([null, null]);
    expect(await forked([level("low")])).toEqual([null, null]);
    expect(await forked([model("anthropic", "claude-haiku-5-5"), assistant(text("ok."))], { linked: false })).toEqual([null, null]);
    expect(await forked([])).toEqual([null, opus]);
    expect(await forked([level("low"), assistant(text("In the fork the lamp on the pier was painted green."))])).toEqual(["parent", opus]);
    // A subagent of an older Atomic names main as its parent too.
    expect(await forked([level("low")], { linked: false, internal: 1 })).toEqual(["parent", opus]);
  });

  describe("the subagents main's panel lists without their models, as on a narrow pane", () => {
    const TASK = "Check the export";
    const HAIKU = { id: "claude-haiku-5-5", level: "low" };
    const OPUS = { id: "claude-opus-5-6", level: "medium" };
    const record = (childId: string, { owner = "main", ...over }: Entry = {}): Entry => ({
      type: "custom",
      customType: "subagent-child",
      data: { childId, owner: { kind: "session", sessionId: owner }, agent: "reviewer", title: TASK, state: "running", taskId: "task-1", elapsedSpan: { dispatchedAt: 1 }, childSessionId: childId, launchModel: "anthropic/any", launchLeafId: "e1", ...over },
    });
    const child = (id: string, { id: modelId, level: thinking } = HAIKU): Session => ({ id, internal: 1, header: { internal: true }, entries: [model("anthropic", modelId), level(thinking)] });
    // Atomic writes a subagent's first record before it has a session.
    const parent = (...records: Entry[]): Session => {
      const ids = records.map((each) => (each.data as Entry).childId);
      const admitted = records.flatMap((each, i) => (ids.indexOf(ids[i]) === i ? [{ ...each, data: { ...(each.data as Entry), childSessionId: undefined, launchLeafId: undefined, elapsedSpan: null } }] : []));
      return { ...main(), entries: [...main().entries, ...admitted, ...records] };
    };
    const listing = (...rows: string[]) => `${working(MAIN_WORDS)}\n\n  ● main\n${rows.join("\n")}`;
    const row = (task = TASK, name = "reviewer") => `  ◯ ${name}  ${task}      18s · ↓ 36.5k tokens`;
    // One started again: under a new task id, with its first title kept, whatever its row now says.
    const resumed = (childId: string, over: Entry = {}) => [record(childId, { childSessionId: undefined }), record(childId, { state: "terminal", terminalStatus: "quit" }), record(childId, { taskId: "task-2", ...over })];
    // The signs of a second run, each alone: once Atomic was closed and opened again, its task ids begin anew.
    const REOPENED: [string, Entry[]][] = [
      ["finished, then dispatched again", [record("a"), record("a", { state: "terminal", terminalStatus: "ok" }), record("a", { elapsedSpan: { dispatchedAt: 2 } })]],
      ["cut off at work, then dispatched again", [record("a"), record("a", { elapsedSpan: { dispatchedAt: 2 } })]],
      ["finished, nothing else changed", [record("a"), record("a", { state: "terminal", terminalStatus: "ok" }), record("a")]],
      ["launched again", [record("a"), record("a", { launchLeafId: "e9" })]],
      ["under another task id", [record("a"), record("a", { taskId: "task-2" })]],
      ["its time gone", [record("a"), record("a", { elapsedSpan: null })]],
      ["no time ever saved", [record("a", { elapsedSpan: undefined })]],
    ];
    // Each row's model as the page has it from the answer.
    const models = async (sessions: Session[], screen = listing(row()), options: Parameters<typeof makeStore>[1] = {}) => {
      const { subagents } = await answered({ store: makeStore(sessions, options), screens: { [PANE]: screen } });
      const rows = subagentsAtWork(readScreen(screen))?.helpers ?? [];
      return subagents && rows.map((each) => savedModel(each, rows, subagents));
    };

    test("each has its own session's latest, by its name and task, however Atomic shortens them", async () => {
      const long = "Read the weekly export and compare every total with the chart, then write down what differs.";
      const sessions = [parent(record("a"), record("b", { agent: "scribe" }), record("c", { title: long }), record("d", { agent: "changelog-writer-long" })), child("a"), child("b", OPUS), child("c", OPUS), child("d", OPUS)];
      for (const [task, name] of [["Read the weekly export and compare every total with the…", "changelog-w..."], ["Read the weekly expo...", "changelog-wri…"]]) {
        expect(await models(sessions, listing(row(), row(TASK, "scribe"), row(task), row(TASK, name)))).toEqual([HAIKU, OPUS, OPUS, OPUS]);
      }
      expect((await answered({ store: makeStore(sessions), screens: { [PANE]: listing(row()) } })).subagents).toEqual(expect.arrayContaining([{ name: "reviewer", task: TASK, relaunched: false, model: HAIKU }]));
      const changed = { ...child("a"), entries: [...child("a").entries, model("anthropic", OPUS.id), level(OPUS.level)] };
      expect(await models([parent(record("a")), changed])).toEqual([OPUS]);
    });

    test("a first sentence stands for its whole task, and a row with no room for its task for its name", async () => {
      const sessions = [parent(record("a", { title: "Check the export. Then write it up." })), child("a")];
      expect(await models(sessions, listing(row("Check the export.")))).toEqual([HAIKU]);
      expect(await models(sessions, listing("  ◯ reviewer  18s"))).toEqual([HAIKU]);
    });

    test("two the screen can't tell apart: theirs if they have one model, else neither's", async () => {
      const two = (second: typeof HAIKU) => [parent(record("a", { title: `${TASK} of May` }), record("b", { title: `${TASK} of June` })), child("a"), child("b", second)];
      for (const rows of [[row(`${TASK} of…`), row(`${TASK} of…`)], ["  ◯ reviewer  18s", "  ◯ reviewer  9s"]]) {
        expect(await models(two(HAIKU), listing(...rows))).toEqual([HAIKU, HAIKU]);
        expect(await models(two(OPUS), listing(...rows))).toEqual([null, null]);
      }
      expect(await models(two(OPUS), listing(row(`${TASK} of May`), row(`${TASK} of June`)))).toEqual([HAIKU, OPUS]);
    });

    test("only what its latest record says is at work or waiting to wake counts, so an earlier one of its name doesn't", async () => {
      const over = record("a", { state: "terminal", terminalStatus: "completed" });
      expect(await models([parent(record("a"), over, record("b")), child("a", OPUS), child("b")])).toEqual([HAIKU]);
      expect(await models([parent(record("a"), over), child("a")])).toEqual([null]);
      expect(await models([parent(record("a", { state: "terminal", terminalStatus: "released" })), child("a")], listing(`  ◌ reviewer  ${TASK}  waiting on bash · 1m`))).toEqual([HAIKU]);
    });

    test("one resumed with a message, which its row then shows, has its own when no other can be meant", async () => {
      const sessions = [parent(...resumed("a"), record("b", { title: "Read the chart" }), record("c", { agent: "scribe" })), child("a"), child("b", OPUS), child("c", OPUS)];
      expect(await models([parent(...resumed("a")), child("a")], listing(row("Now check May too")))).toEqual([HAIKU]);
      // Resumed without one, its row keeps its task.
      expect(await models([parent(...resumed("a")), child("a")])).toEqual([HAIKU]);
      expect(await models(sessions, listing(row("Now check May too"), row("Read the chart"), row(TASK, "scribe")))).toEqual([HAIKU, OPUS, OPUS]);
      // Resumed before this session's records of it begin: the first of them has a session already.
      expect(await models([{ ...main(), entries: [...main().entries, record("a")] }, child("a")], listing(row("Now check May too")))).toEqual([HAIKU]);
    });

    test("one resumed with the task of another of its name: neither's, unless they have one model, also with a row out of view", async () => {
      for (const [second, model] of [[OPUS, null], [HAIKU, HAIKU]] as const) {
        const sessions = [parent(...resumed("a"), record("b", { title: "Now check May too" })), child("a"), child("b", second)];
        expect(await models(sessions, listing(row("Now check May too"), row("Now check May too")))).toEqual([model, model]);
        expect(await models(sessions, listing(row("Now check May too"), "  +1 more"))).toEqual([model]);
      }
      const two = [parent(...resumed("a"), ...resumed("b", { title: "Read the chart" })), child("a"), child("b", OPUS)];
      expect(await models(two, listing(row("Now check May too"), row("And June")))).toEqual([null, null]);
    });

    test("one resumed under its first task id again, after Atomic was reopened: its own alone, and never that of one out of view", async () => {
      for (const [how, records] of REOPENED) {
        expect([how, await models([parent(...records), child("a")], listing(row("Now check May too")))]).toEqual([how, [HAIKU]]);
        const sessions = [parent(...records, record("b", { title: "Now check May too" })), child("a"), child("b", OPUS)];
        expect([how, await models(sessions, listing(row("Now check May too"), "  +1 more"))]).toEqual([how, [null]]);
      }
    });

    test("a first run stays one while it queues, starts, works and waits, so its row is no other's; one continued after a pause keeps its model beside it", async () => {
      const span = { dispatchedAt: 1 };
      const first = [record("a", { elapsedSpan: null, childSessionId: undefined, launchLeafId: undefined }), record("a", { launchLeafId: undefined }), record("a"), record("a", { pausedByUser: true, elapsedSpan: { ...span, endedAt: 5 } })];
      const both = (...records: Entry[]) => [parent(...records, record("b", { title: "Read the chart" })), child("a"), child("b", OPUS)];
      for (let written = 3; written <= first.length; written++) {
        expect(await models(both(...first.slice(0, written)), listing(row("Read the chart"), "  +1 more"))).toEqual([OPUS]);
      }
      const continued = both(...first, record("a", { pausedByUser: false, elapsedSpan: { dispatchedAt: 6 } }));
      expect(await models(continued, listing(row(), row("Read the chart")))).toEqual([HAIKU, OPUS]);
    });

    test("nothing for a name with more rows than records, nor for a queued one: its record may not be written yet", async () => {
      expect(await models([parent(record("a")), child("a")], listing(row(), row()))).toEqual([null, null]);
      expect(await models([parent(record("a")), child("a")], listing(`  ○ reviewer  ${TASK}  queued`))).toEqual([null]);
      const alike = [parent(...resumed("a"), ...resumed("b")), child("a"), child("b")];
      expect(await models(alike, listing(row("May"), row("June"), row("July")))).toEqual([null, null, null]);
      // The queued one may be a third, its record not written yet, so the resumed one can still be the other.
      const other = [parent(record("a"), ...resumed("b")), child("a"), child("b", OPUS)];
      expect(await models(other, listing("  ○ reviewer  Now check May too  queued", row()))).toEqual([null, null]);
    });

    test("nothing for one no record names, one not started yet, or one with no session to read", async () => {
      expect(await models([parent(record("a")), child("a")], listing(row("Something else"), row(TASK, "asker")))).toEqual([null, null]);
      // Until it starts, its session still has the model of the one it was forked from.
      expect(await models([parent(record("a", { launchModel: undefined })), child("a")])).toEqual([null]);
      expect(await models([parent(record("a", { childSessionId: undefined }))])).toEqual([null]);
      expect(await models([parent(record("a"))])).toEqual([null]);
    });

    test("nothing when main's session isn't certain, or the records are those of the session it was forked from", async () => {
      const sessions = [parent(record("a")), child("a")];
      expect(await models([...sessions, { ...main(), id: "twin" }])).toBeUndefined();
      expect(await models([...sessions, { id: "fork", header: { parentSessionId: "main" }, entries: [level("low")] }])).toBeUndefined();
      expect(await models(sessions, listing(row()).replace(MAIN_WORDS, "Something else entirely."))).toBeUndefined();
      const words = "In the fork the lamp on the pier was painted green again.";
      const fork: Session = { id: "fork", firstSeq: 7, entries: [assistant(text(words))] };
      expect(await models([...sessions, fork], listing(row()).replace(MAIN_WORDS, words), { segments: [{ session: "fork", source: "main", from: 1, to: 6, base: 0 }] })).toEqual([null]);
    });

    test("a helper's own helper that repeats main's words doesn't hide whose list it is; another main session that has them does", async () => {
      const echo: Session = { id: "echo", internal: 1, header: { parentSessionId: "a", internal: true }, entries: [model("anthropic", OPUS.id), assistant(text(MAIN_WORDS))] };
      const sessions = [parent(record("a")), child("a"), echo];
      expect(await models(sessions)).toEqual([HAIKU]);
      expect(await models([...sessions, { ...main(), id: "twin" }])).toBeUndefined();
      expect(await models([...sessions, { id: "fork", header: { parentSessionId: "main" }, entries: [level("low")] }])).toBeUndefined();
    });

    test("none is looked up that the screen shows, nor while a subagent is on it", async () => {
      const sessions = [parent(record("a")), child("a")];
      expect(await models(sessions, listing(`  ◯ reviewer  anthropic/claude-opus-5-6 high  ${TASK}  18s`))).toBeUndefined();
      expect(await models(sessions, listing(row()).replace(RULE, HELPER_RULE))).toBeUndefined();
    });
  });

  test.serial("a store that can't be read is nothing too, not an error", async () => {
    const store = makeStore([main()]);
    const db = new Database(store);
    db.run("ALTER TABLE session_entries RENAME COLUMN entry_json TO moved");
    db.close();
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { get } = setup({ store, screens: { [PANE]: working(MAIN_WORDS) } });
      expect(await get(modelPath(PANE))).toMatchObject({ status: 200, body: { shown: null, session: null, model: null } });
    } finally {
      errors.mockRestore();
    }
  });

  test("the route takes only GET, only with the right login, and says a pane that has gone is gone", async () => {
    const { get, fake } = setup({ store: makeStore([main()]), screens: { [PANE]: working(MAIN_WORDS) } });
    expect((await get(modelPath(PANE), { method: "POST" })).status).toBe(405);
    expect((await get(modelPath(PANE), { login: null })).status).toBe(403);
    expect(fake.calls()).toEqual([]);
    expect((await get(modelPath("w9:p99"))).status).toBe(404);
  });
});

describe.concurrent("the session store is read-only", () => {
  test("the store is opened read-only: a write through its handle fails, and the file never changes", async () => {
    const store = makeStore([numberedSession("s1", 30)]);
    const before = { bytes: readFileSync(store), mtime: statSync(store).mtimeMs };
    const { get, opened } = setup({ store, screens: { [PANE]: screenOf("the latest answer is on the screen right now") } });
    for (let i = 0; i < 5; i++) await get(historyPath(PANE));
    expect(() => opened()!.db.run("INSERT INTO session_entries VALUES ('s1', 999, 'x', '{}')")).toThrow(/readonly/i);
    expect(() => opened()!.db.run("UPDATE session_sessions SET name = NULL")).toThrow(/readonly/i);
    expect(() => opened()!.db.run("CREATE TABLE written (x)")).toThrow(/readonly/i);
    expect(readFileSync(store).equals(before.bytes)).toBe(true);
    expect(statSync(store).mtimeMs).toBe(before.mtime);
    // The fixture is in WAL mode, as Atomic's store is: a reader adds only SQLite's
    // WAL index and an empty log next to it (a write would go into that log).
    expect(readdirSync(dirname(store)).sort()).toEqual(["journal.sqlite", "journal.sqlite-shm", "journal.sqlite-wal"]);
    expect(statSync(`${store}-wal`).size).toBe(0);
  });

  test("code check: the store module opens with readonly: true and has only SELECT statements", () => {
    const source = readFileSync(resolve(import.meta.dir, "../server/history.ts"), "utf8");
    expect(source).toMatch(/new Database\(\s*path\s*,\s*\{\s*readonly\s*:\s*true\s*,?\s*\}\s*\)/);
    expect(source.match(/new Database\(/g)).toHaveLength(1);
    const code = source.replace(/\/\/.*$/gm, "");
    for (const word of ["INSERT", "UPDATE", "DELETE", "REPLACE", "UPSERT", "ATTACH", "CREATE", "DROP", "ALTER", "BEGIN", "COMMIT"]) {
      expect(code).not.toMatch(new RegExp(`\\b${word}\\b`));
    }
    for (const word of ["vacuum", "pragma", "checkpoint", "exclusive", "immediate", "journal_mode", "create: true", "readwrite"]) {
      expect(code.toLowerCase()).not.toContain(word);
    }
    const strings = new Map([...code.matchAll(/const (\w+) =\s*("[^"]*"(?:\s*\+\s*"[^"]*")*);/g)].map(([, name, literal]) => [name, literal.replace(/"\s*\+\s*"/g, "").slice(1, -1)]));
    const db = /(\w+) = new Database\(/.exec(code)![1];
    const statements = [...code.matchAll(new RegExp(`\\b${db}\\.(?:query|prepare|run|exec)\\(([^)]*)\\)`, "g"))].map(([, argument]) => strings.get(argument.trim()) ?? argument);
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) expect(statement).toMatch(/^SELECT [^;]* LIMIT \?\d[^;]*$/);
    const server = resolve(import.meta.dir, "../server");
    for (const file of readdirSync(server, { recursive: true, encoding: "utf8" }).filter((name) => name !== "history.ts" && statSync(resolve(server, name)).isFile())) {
      expect([file, readFileSync(resolve(server, file), "utf8").includes("bun:sqlite")]).toEqual([file, false]);
    }
  });
});
