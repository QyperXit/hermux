import { describe, expect, spyOn, test } from "bun:test";
import { createApp } from "../server/app";
import { createHerdr, isBuiltInKind } from "../server/herdr";
import { makeFakeHerdr, type FakeConfig } from "./fake-herdr";
import { WEB } from "./support/agents";
import { ALLOWED_LOGIN, auditCalls, herdrError, paste } from "./support/http";
import { REFUSED_KEYS, REPRESENTATIVE_KEYS } from "./support/key-grammar";
import * as Q from "./support/atomic-0990-question";
import * as A from "./support/atomic-0100";
import * as A10 from "./support/atomic-01010";
import * as A26 from "./support/atomic-01026";
import * as A122 from "./support/atomic-0122";
import { AGENTS, ATOMIC, CONFIG, BLOCKED_ATOMIC, PI, SHELLS, SHELL_PANE, keys, pane, path, prompt, setup, without } from "./support/terminals";

type Call = string[];

const screenRead = (pane: string) => ["pane", "read", pane, "--source", "recent-unwrapped", "--lines", "200", "--format", "ansi"];

type Target = {
  name: string;
  pane: string;
  // The kind the page saw, sent back with every send.
  kind: string;
  // The re-check just before every send.
  recheck: Call;
  // What herdr runs for a message and for keys.
  message: (text: string) => Call[];
  // What herdr runs between the re-check and the message while the pane is idle:
  // an Atomic-style agent's screen is read for a panel over its prompt.
  before: Call[];
  keys: (list: string[]) => Call[];
  // The same pane now running another kind than the page saw.
  changed: FakeConfig;
};

const TARGETS: Target[] = [
  {
    name: "built-in agent (pi)",
    pane: PI,
    kind: "pi",
    recheck: ["agent", "get", PI],
    message: (text) => [["agent", "prompt", PI, text]],
    before: [],
    keys: (list) => [["agent", "send-keys", PI, ...list]],
    changed: { ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === PI ? { ...agent, agent: "atomic" } : agent)) },
  },
  {
    name: "custom-kind agent (atomic)",
    pane: ATOMIC,
    kind: "atomic",
    recheck: ["agent", "get", ATOMIC],
    message: (text) => [["pane", "send-text", ATOMIC, paste(text)], ["pane", "send-keys", ATOMIC, "enter"]],
    before: [screenRead(ATOMIC)],
    keys: (list) => [["pane", "send-keys", ATOMIC, ...list]],
    changed: { ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === ATOMIC ? { ...agent, agent: "claude" } : agent)) },
  },
  {
    name: "plain shell",
    pane: SHELL_PANE,
    kind: "shell",
    recheck: ["pane", "get", SHELL_PANE],
    message: (text) => [["pane", "send-text", SHELL_PANE, text], ["pane", "send-keys", SHELL_PANE, "enter"]],
    before: [],
    keys: (list) => [["pane", "send-keys", SHELL_PANE, ...list]],
    changed: { ...CONFIG, agents: [...AGENTS, { ...SHELLS[0], agent: "atomic", agent_status: "idle", state_change_seq: 1 }], shells: SHELLS.slice(1) },
  },
];
const [BUILT_IN, CUSTOM, SHELL] = TARGETS;
const AGENT_TARGETS = [BUILT_IN, CUSTOM];

const errorOf = async (response: Response) => [response.status, (await response.json()).error?.code];

describe.concurrent("messages", () => {
  const messages = [
    `He said "don't" and it's fine`,
    "cost is $5 and $HOME and ${PATH} and $(whoami)",
    "run `rm -rf /` please; echo pwned | cat && exit",
    "line one\nline two\n\nline four\n",
    "café, naïve, 日本語, emoji 🚀👍🏽, RTL שלום",
    "-v",
    "--help",
    "--",
    "--wait --timeout 1",
    "  leading and trailing spaces  ",
    "tab\there\r\nwindows line",
    "\\backslash\\ and 'single' quotes",
  ];
  for (const target of TARGETS) {
    for (const text of messages) {
      test(`${target.name}: ${JSON.stringify(text)} is sent once, unchanged, straight after the re-check`, async () => {
        const { request, calls } = setup();
        const response = await request("POST", ...prompt(target.pane, text, target.kind));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
        expect(calls()).toEqual([target.recheck, ...target.before, ...target.message(text)]);
      });
    }
  }

  test("text holding the paste end ESC [201~ is refused with 400 for agents before herdr runs; a shell gets it as typed", async () => {
    const text = "before \x1b[201~ after";
    const { request, calls } = setup();
    for (const target of AGENT_TARGETS) {
      expect([target.name, ...(await errorOf(await request("POST", ...prompt(target.pane, text, target.kind))))]).toEqual([target.name, 400, "bad_request"]);
    }
    expect(calls()).toEqual([]);
    expect((await request("POST", ...prompt(SHELL.pane, text, SHELL.kind))).status).toBe(200);
    expect(calls()).toEqual([SHELL.recheck, ...SHELL.message(text)]);
  });

  const badBodies = [{}, { text: 5 }, { text: null }, { text: ["a"] }, "not json", [1], { text: "a\u0000b" }];
  for (const body of badBodies) {
    test(`body ${JSON.stringify(body)} is refused with 400 before herdr runs, for every kind`, async () => {
      const { request, calls } = setup();
      for (const target of TARGETS) {
        const sent = typeof body === "object" && !Array.isArray(body) ? { ...body, kind: target.kind } : body;
        expect([target.name, ...(await errorOf(await request("POST", path(target.pane, "prompt"), { body: sent })))]).toEqual([target.name, 400, "bad_request"]);
      }
      expect(calls()).toEqual([]);
    });
  }

  test("a custom-kind agent's text is one bracketed paste, then Enter; a shell's is never wrapped (herdr reports no paste mode)", async () => {
    const { request, calls } = setup();
    expect((await request("POST", ...prompt(SHELL.pane, "a\nb", SHELL.kind))).status).toBe(200);
    expect((await request("POST", ...prompt(CUSTOM.pane, "a\nb", CUSTOM.kind))).status).toBe(200);
    expect(calls().filter((call) => call[1] === "send-text").map((call) => call[3])).toEqual(["a\nb", paste("a\nb")]);
  });

  for (const target of [CUSTOM, SHELL]) {
    test(`${target.name}: if Enter fails after the text went out, 502 enter_not_sent says so and the text is not sent again`, async () => {
      const failed = herdrError("pane_not_found", `pane ${target.pane} not found`, "cli:pane:send-keys");
      const { request, calls } = setup({ ...CONFIG, answers: { "pane send-keys": failed } });
      const response = await request("POST", ...prompt(target.pane, "typed once", target.kind));
      expect(response.status).toBe(502);
      const { error } = await response.json();
      expect(error.code).toBe("enter_not_sent");
      expect(error.message).toContain(`pane ${target.pane} not found`);
      expect(calls()).toEqual([target.recheck, ...target.before, ...target.message("typed once")]);
    });

    test(`${target.name}: if the text fails, Enter is not sent`, async () => {
      const { request, calls } = setup({ ...CONFIG, answers: { "pane send-text": herdrError("pane_send_failed", "pty closed") } });
      const response = await request("POST", ...prompt(target.pane, "hi", target.kind));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: { code: "pane_send_failed", message: "pty closed" } });
      expect(calls()).toEqual([target.recheck, ...target.before, target.message("hi")[0]]);
    });
  }

  test.serial("without a submit delay given, the server waits 300 ms between a custom-kind agent's paste and Enter", async () => {
    const fake = makeFakeHerdr(CONFIG);
    const app = createApp({ herdr: createHerdr(fake.bin), allowedLogin: ALLOWED_LOGIN, webRoot: WEB });
    const sleep = spyOn(Bun, "sleep");
    try {
      const started = performance.now();
      const response = await app(new Request(`http://127.0.0.1${path(ATOMIC, "prompt")}`, {
        method: "POST",
        headers: { "Tailscale-User-Login": ALLOWED_LOGIN, "content-type": "application/json" },
        body: JSON.stringify({ text: "waits", kind: "atomic" }),
      }));
      expect(response.status).toBe(200);
      expect(performance.now() - started).toBeGreaterThanOrEqual(300);
      expect(sleep.mock.calls).toEqual([[300]]);
    } finally {
      sleep.mockRestore();
    }
    expect(fake.calls()).toEqual([["agent", "get", ATOMIC], screenRead(ATOMIC), ["pane", "send-text", ATOMIC, paste("waits")], ["pane", "send-keys", ATOMIC, "enter"]]);
    auditCalls(fake.calls());
    fake.dispose();
  });
});

describe.concurrent("keys", () => {
  for (const target of TARGETS) {
    // One key of each family; every key of the grammar is checked in key-grammar.test.ts.
    test(`${target.name}: a key of each family goes in one call straight after the re-check`, async () => {
      const { request, calls } = setup();
      for (const key of REPRESENTATIVE_KEYS) {
        expect([key, (await request("POST", ...keys(target.pane, [key], target.kind))).status]).toEqual([key, 200]);
      }
      expect(calls()).toEqual(REPRESENTATIVE_KEYS.flatMap((key) => [target.recheck, ...target.keys([key])]));
    });

    test(`${target.name}: several keys go in one call, in order`, async () => {
      const { request, calls } = setup();
      const list = ["ctrl+x", "f5", "shift+tab", "2", "enter"];
      expect((await request("POST", ...keys(target.pane, list, target.kind))).status).toBe(200);
      expect(calls()).toEqual([target.recheck, ...target.keys(list)]);
    });
  }

  // A list of strings outside the grammar (or an empty list) is key_not_allowed;
  // anything that isn't a list of strings is bad_request.
  const refused: [unknown, string][] = [
    ...REFUSED_KEYS.map((key): [unknown, string] => [[key], "key_not_allowed"]),
    [["enter", "pageup"], "key_not_allowed"],
    [["ctrl+x", "ctrl+"], "key_not_allowed"],
    [[], "key_not_allowed"],
    ["enter", "bad_request"],
    [[1], "bad_request"],
    [[null], "bad_request"],
    [null, "bad_request"],
  ];
  for (const [list, code] of refused) {
    test(`keys ${JSON.stringify(list)} are refused with 400 ${code} before herdr runs, for every kind`, async () => {
      const { request, calls } = setup();
      for (const target of TARGETS) {
        expect([target.name, ...(await errorOf(await request("POST", ...keys(target.pane, list, target.kind))))]).toEqual([target.name, 400, code]);
      }
      expect(calls()).toEqual([]);
    });
  }
});

describe.concurrent("the kind the page saw", () => {
  test("a send without it (`kind`) is refused with 400 before herdr runs, for every kind", async () => {
    const { request, calls } = setup();
    for (const kind of [undefined, "", 5, null]) {
      for (const target of TARGETS) {
        for (const [route, init] of [prompt(target.pane, "hi"), keys(target.pane, ["enter"])]) {
          const body = kind === undefined ? init.body : { ...init.body, kind };
          expect([target.name, String(kind), ...(await errorOf(await request("POST", route, { body })))]).toEqual([target.name, String(kind), 400, "bad_request"]);
        }
      }
    }
    expect(calls()).toEqual([]);
  });

  test("herdr 0.9.5's built-in kinds are its 24 kinds and their aliases, matched as its parse_agent_label matches them", () => {
    const kinds = ["pi", "claude", "codex", "gemini", "cursor", "devin", "agy", "cline", "omp", "mastracode", "opencode", "copilot", "kimi", "kiro", "droid", "amp", "grok", "hermes", "kilo", "qodercli", "qwen", "letta", "maki", "muse"];
    expect(kinds).toHaveLength(24);
    for (const kind of [...kinds, "claude-code", "cursor-agent", "antigravity", "github-copilot", "kiro-cli", "Claude", " pi ", "codex.exe", "/usr/local/bin/claude", "muse-bin-0.1.0"]) {
      expect([kind, isBuiltInKind(kind)]).toEqual([kind, true]);
    }
    for (const kind of ["atomic", "Atomic", "", "custom:atomic", "pi-atomic", "muse-binary", "muse-bin", undefined, null, 5]) {
      expect([kind, isBuiltInKind(kind)]).toEqual([kind, false]);
    }
  });
});

describe.concurrent("the pane is re-checked just before every send", () => {
  const sendBoth = async (request: ReturnType<typeof setup>["request"], paneId: string, kind: string) => {
    const out = [];
    for (const [route, init] of [prompt(paneId, "echo must-not-run", kind), keys(paneId, ["ctrl+c"], kind)]) out.push(await errorOf(await request("POST", route, init)));
    return out;
  };

  for (const target of TARGETS) {
    test(`${target.name}: the re-check follows the pane between sends; once it runs another kind, 409 terminal_changed and nothing is sent`, async () => {
      const { request, calls, fake } = setup();
      expect((await request("POST", ...prompt(target.pane, "first", target.kind))).status).toBe(200);
      fake.setConfig(target.changed);
      expect(await sendBoth(request, target.pane, target.kind)).toEqual([[409, "terminal_changed"], [409, "terminal_changed"]]);
      expect(calls()).toEqual([target.recheck, ...target.before, ...target.message("first"), target.recheck, target.recheck]);
    });

    for (const other of TARGETS.filter((candidate) => candidate.kind !== target.kind)) {
      test(`${target.name}, sent to as ${other.name}: 409 terminal_changed and nothing is sent`, async () => {
        const { request, calls } = setup();
        expect(await sendBoth(request, target.pane, other.kind)).toEqual([[409, "terminal_changed"], [409, "terminal_changed"]]);
        // An agent kind is re-checked with `agent get`, and a pane with no agent then with `pane get`.
        const recheck = other === SHELL ? [["pane", "get", target.pane]] : target === SHELL ? [["agent", "get", target.pane], ["pane", "get", target.pane]] : [["agent", "get", target.pane]];
        expect(calls()).toEqual([...recheck, ...recheck]);
      });
    }

    test(`${target.name}: a pane that vanished is 404 pane_not_found; nothing is sent`, async () => {
      const { request, calls } = setup({ ...CONFIG, agents: without(target.pane), shells: SHELLS.filter((shell) => shell.pane_id !== target.pane) });
      expect(await sendBoth(request, target.pane, target.kind)).toEqual([[404, "pane_not_found"], [404, "pane_not_found"]]);
      expect(calls().every((call) => call[1] === "get")).toBe(true);
    });
  }

  for (const target of AGENT_TARGETS) {
    test(`${target.name}: a pane that is now a plain shell is 409 terminal_changed after \`agent get\` and \`pane get\`; nothing is sent`, async () => {
      const { request, calls, fake } = setup();
      const { agent, agent_status, state_change_seq, completion_seq, ...shellNow } = AGENTS.find((row) => row.pane_id === target.pane)!;
      fake.setConfig({ ...CONFIG, agents: without(target.pane), shells: [...SHELLS, shellNow] });
      expect(await sendBoth(request, target.pane, target.kind)).toEqual([[409, "terminal_changed"], [409, "terminal_changed"]]);
      expect(calls()).toEqual([target.recheck, ["pane", "get", target.pane], target.recheck, ["pane", "get", target.pane]]);
    });
  }

  test("an agent with no named kind, sent to as an agent kind, is 409 terminal_changed naming no agent; nothing is sent", async () => {
    const unnamed = { ...pane("w9:pU", "w9", "w9:tU"), agent_status: "idle", state_change_seq: 5 };
    const { request, calls } = setup({ ...CONFIG, agents: [...AGENTS, unnamed] });
    for (const kind of ["atomic", "pi"]) {
      for (const [route, init] of [prompt(unnamed.pane_id, "hi", kind), keys(unnamed.pane_id, ["esc"], kind)]) {
        const response = await request("POST", route, init);
        expect([route, response.status, await response.json()]).toEqual([
          route,
          409,
          { error: { code: "terminal_changed", message: `Pane w9:pU now runs no named agent, not ${kind}. Nothing was sent.` } },
        ]);
      }
    }
    expect(calls()).toEqual(Array.from({ length: 4 }, () => ["agent", "get", unnamed.pane_id]));
  });
});

describe.concurrent("blocked agents", () => {
  test("custom-kind agent: a message is refused with 409 agent_blocked and nothing is sent", async () => {
    const { request, calls } = setup();
    expect(await errorOf(await request("POST", ...prompt(BLOCKED_ATOMIC, "should not arrive", "atomic")))).toEqual([409, "agent_blocked"]);
    expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], screenRead(BLOCKED_ATOMIC)]);
  });

  test("custom-kind agent: the re-check catches a block between sends", async () => {
    const { request, calls, fake } = setup();
    expect((await request("POST", ...prompt(ATOMIC, "first", "atomic"))).status).toBe(200);
    fake.setConfig({ ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === ATOMIC ? { ...agent, agent_status: "blocked" } : agent)) });
    expect(await errorOf(await request("POST", ...prompt(ATOMIC, "second", "atomic")))).toEqual([409, "agent_blocked"]);
    expect(calls()).toEqual([CUSTOM.recheck, ...CUSTOM.before, ...CUSTOM.message("first"), CUSTOM.recheck, screenRead(ATOMIC)]);
  });

  test("built-in agent: herdr's own `agent prompt` refusal is answered as 409 agent_blocked with herdr's message", async () => {
    const blocked = { ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === PI ? { ...agent, agent_status: "blocked" } : agent)), answers: { prompt: herdrError("agent_blocked", `agent ${PI} is blocked`, "cli:agent:prompt") } };
    const { request, calls } = setup(blocked);
    const response = await request("POST", ...prompt(PI, "hello", "pi"));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: { code: "agent_blocked", message: `agent ${PI} is blocked` } });
    expect(calls()).toEqual([BUILT_IN.recheck, ...BUILT_IN.message("hello")]);
  });

  test("keys still reach a blocked agent of either kind, so its question can be answered", async () => {
    const blocked = { ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === PI ? { ...agent, agent_status: "blocked" } : agent)) };
    const { request, calls } = setup(blocked);
    expect((await request("POST", ...keys(BLOCKED_ATOMIC, ["2", "enter"], "atomic"))).status).toBe(200);
    expect((await request("POST", ...keys(PI, ["2", "enter"], "pi"))).status).toBe(200);
    expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], ["pane", "send-keys", BLOCKED_ATOMIC, "2", "enter"], BUILT_IN.recheck, ...BUILT_IN.keys(["2", "enter"])]);
  });
});

describe.concurrent("typed answers to a blocked agent", () => {
  const READ = screenRead(BLOCKED_ATOMIC);
  const showing = (screen: string): FakeConfig => ({ ...CONFIG, ansiOutputs: { [BLOCKED_ATOMIC]: screen } });
  const typed = (text: string) => [["pane", "send-text", BLOCKED_ATOMIC, paste(text)], ["pane", "send-keys", BLOCKED_ATOMIC, "enter"]];

  const open: [string, string][] = [
    ["Type something., empty", Q.ASK_TYPE_FOCUSED_SCREEN],
    ["Type something., typed into", Q.ASK_TYPED_SCREEN],
    ["Chat about this", Q.ASK_CHAT_TYPED_SCREEN],
    ["Chat about this, row 6", Q.ASK_SIX_SCREEN],
    ["the notes field", Q.NOTES_SCREEN],
  ];
  for (const [name, screen] of open) {
    test(`with ${name} open, the text is pasted and Enter pressed, after the re-check and a read of the screen`, async () => {
      const { request, calls } = setup(showing(screen));
      const response = await request("POST", ...prompt(BLOCKED_ATOMIC, "purple, please", "atomic"));
      expect(response.status).toBe(200);
      expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ, ...typed("purple, please")]);
    });
  }

  const closed: [string, string][] = [
    ["the cursor on an option row", Q.ASK_SCREEN],
    ["a caret left on the cursor's option row", Q.ASK_SCREEN.replace("❯ 1. Red\u001b[0m ", "❯ 1. Red\u001b[0m\u001b[7m \u001b[0m")],
    ["the cursor on Submit", Q.MULTI_SUBMIT_SCREEN],
    ["a questionnaire's Review", Q.REVIEW_SCREEN],
    ["the trust prompt", Q.TRUST_SCREEN],
    ["no question at all", "Which port should it use?"],
  ];
  for (const [name, screen] of closed) {
    test(`with ${name} on screen, the text is refused with 409 agent_blocked as before and nothing is sent`, async () => {
      const { request, calls } = setup(showing(screen));
      const response = await request("POST", ...prompt(BLOCKED_ATOMIC, "purple, please", "atomic"));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: { code: "agent_blocked", message: `agent ${BLOCKED_ATOMIC} is blocked and requires interactive input` } });
      expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ]);
    });
  }

  test("a screen that can't be read is a closed field: refused, nothing sent", async () => {
    const { request, calls } = setup({ ...showing(Q.ASK_TYPED_SCREEN), answers: { "pane read --format ansi": herdrError("pane_not_found", "pane gone", "cli:pane:read") } });
    expect(await errorOf(await request("POST", ...prompt(BLOCKED_ATOMIC, "purple, please", "atomic")))).toEqual([409, "agent_blocked"]);
    expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ]);
  });

  test("an idle agent is read only for a panel over its prompt: a question on its screen, field open or not, doesn't refuse it", async () => {
    const { request, calls } = setup({ ...CONFIG, ansiOutputs: { [ATOMIC]: Q.ASK_SCREEN } });
    expect((await request("POST", ...prompt(ATOMIC, "hello", "atomic"))).status).toBe(200);
    expect(calls()).toEqual([CUSTOM.recheck, ...CUSTOM.before, ...CUSTOM.message("hello")]);
  });

  test("a built-in agent is still left to herdr's own refusal", async () => {
    const blocked = { ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === PI ? { ...agent, agent_status: "blocked" } : agent)), ansiOutputs: { [PI]: Q.ASK_TYPED_SCREEN }, answers: { prompt: herdrError("agent_blocked", `agent ${PI} is blocked`, "cli:agent:prompt") } };
    const { request, calls } = setup(blocked);
    expect(await errorOf(await request("POST", ...prompt(PI, "hello", "pi")))).toEqual([409, "agent_blocked"]);
    expect(calls()).toEqual([BUILT_IN.recheck, ...BUILT_IN.message("hello")]);
  });
});

describe.concurrent("typed answers on Atomic 0.10.10, its cursor ∀", () => {
  const READ = screenRead(BLOCKED_ATOMIC);
  const showing = (status: string, screen: string): FakeConfig => ({ ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === BLOCKED_ATOMIC ? { ...agent, agent_status: status } : agent)), ansiOutputs: { [BLOCKED_ATOMIC]: screen } });
  const typed = (text: string) => [["pane", "send-text", BLOCKED_ATOMIC, paste(text)], ["pane", "send-keys", BLOCKED_ATOMIC, "enter"]];

  const open: [string, string, string][] = [
    ["Type something. open, empty", "blocked", A10.TYPE_OPEN_SCREEN],
    ["Type something. typed into", "blocked", A10.TYPE_PASTED_SCREEN],
    ["Chat about this open, empty", "blocked", A10.CHAT_OPEN_SCREEN],
    ["Chat about this typed into", "blocked", A10.CHAT_PASTED_SCREEN],
    ["a helper's Chat about this open", "working", A10.HELPER_CHAT_OPEN_SCREEN],
  ];
  for (const [name, status, screen] of open) {
    test(`${name} (herdr ${status}): the text is pasted and Enter pressed, after the re-check and a read of the screen`, async () => {
      const { request, calls } = setup(showing(status, screen));
      expect((await request("POST", ...prompt(BLOCKED_ATOMIC, "Thatched roof", "atomic"))).status).toBe(200);
      expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ, ...typed("Thatched roof")]);
    });
  }

  const closed: [string, string, string][] = [
    ["the cursor on an answer row", "blocked", A10.QUESTION_SCREEN],
    ["the cursor on row 3", "blocked", A10.QUESTION_ROW3_SCREEN],
    ["a caret left on the cursor's answer row", "blocked", A10.QUESTION_SCREEN.replace("∀ 1. Flat\u001b[0m", "∀ 1. Flat\u001b[0m\u001b[7m \u001b[0m")],
    ["a question with descriptions", "blocked", A10.DESCRIBED_QUESTION_SCREEN],
    ["the cursor on Submit", "blocked", A10.MULTI_SUBMIT_SCREEN],
    ["a questionnaire's Review", "blocked", A10.REVIEW_SCREEN],
    ["the trust prompt", "blocked", A10.TRUST_SCREEN],
    ["a helper's question", "working", A10.HELPER_QUESTION_SCREEN],
  ];
  for (const [name, status, screen] of closed) {
    test(`${name} (herdr ${status}): refused with 409 agent_blocked, nothing sent`, async () => {
      const { request, calls } = setup(showing(status, screen));
      expect(await errorOf(await request("POST", ...prompt(BLOCKED_ATOMIC, "Thatched roof", "atomic")))).toEqual([409, "agent_blocked"]);
      expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ]);
    });
  }

  test("Chat about this sent empty: herdr says done, and a message goes as any other", async () => {
    const { request, calls } = setup(showing("done", A10.CHAT_SENT_EMPTY_SCREEN));
    expect((await request("POST", ...prompt(BLOCKED_ATOMIC, "Would green hide moss better?", "atomic"))).status).toBe(200);
    expect(calls()).toEqual([["agent", "get", BLOCKED_ATOMIC], READ, ...typed("Would green hide moss better?")]);
  });
});

describe.concurrent("text to an agent herdr calls working, as Atomic 0.10 is while a subagent runs", () => {
  const READ = screenRead(ATOMIC);
  const working = (screen: string): FakeConfig => ({ ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === ATOMIC ? { ...agent, agent_status: "working" } : agent)), ansiOutputs: { [ATOMIC]: screen } });

  const asked: [string, string][] = [
    ["the main agent's own question (\"hello there\" once answered Roof → Flat this way)", A.MAIN_QUESTION_SCREEN],
    ["a subagent's question", A.QUESTION_SCREEN],
    ["a subagent's question on a narrow pane", A.NARROWER_QUESTION_SCREEN],
    ["an older Atomic's question", Q.ASK_SCREEN],
    ["the trust prompt", Q.TRUST_SCREEN],
    ["Atomic 0.12.2's main question while a helper still runs", A122.MAIN_QUESTION_HELPER_RUNNING_SCREEN],
  ];
  for (const [name, screen] of asked) {
    test(`with ${name} on screen, its typing field closed, the text is refused with 409 agent_blocked and nothing is sent`, async () => {
      const { request, calls } = setup(working(screen));
      expect(await errorOf(await request("POST", ...prompt(ATOMIC, "hello there", "atomic")))).toEqual([409, "agent_blocked"]);
      expect(calls()).toEqual([CUSTOM.recheck, READ]);
    });
  }

  const free: [string, string][] = [
    ["a subagent's question with its typing field open", A.TYPE_FOCUSED_SCREEN],
    ["a subagent waiting, its question not on screen", A.WAITING_SCREEN],
    ["a subagent on screen, working", A.SHOWN_WORKING_SCREEN],
    ["no question", A.RETRY_SCREEN],
  ];
  for (const [name, screen] of free) {
    test(`with ${name}, the text is pasted and Enter pressed after the re-check and a read of the screen`, async () => {
      const { request, calls } = setup(working(screen));
      expect((await request("POST", ...prompt(ATOMIC, "hello there", "atomic"))).status).toBe(200);
      expect(calls()).toEqual([CUSTOM.recheck, READ, ...CUSTOM.message("hello there")]);
    });
  }

  test("a screen that can't be read is not sent to: herdr's error is answered and nothing is sent", async () => {
    const { request, calls } = setup({ ...working(A.RETRY_SCREEN), answers: { "pane read --format ansi": herdrError("pane_not_found", "pane gone", "cli:pane:read") } });
    expect(await errorOf(await request("POST", ...prompt(ATOMIC, "hello there", "atomic")))).toEqual([404, "pane_not_found"]);
    expect(calls()).toEqual([CUSTOM.recheck, READ]);
  });

  test("keys still go to a working agent with a question on screen, unread", async () => {
    const { request, calls } = setup(working(A.QUESTION_SCREEN));
    expect((await request("POST", ...keys(ATOMIC, ["down"], "atomic"))).status).toBe(200);
    expect(calls()).toEqual([CUSTOM.recheck, ...CUSTOM.keys(["down"])]);
  });
});

describe.concurrent("text while a panel covers Atomic's prompt (Atomic 0.10.26)", () => {
  const READ = screenRead(ATOMIC);
  const showing = (status: string, screen: string): FakeConfig => ({ ...CONFIG, agents: AGENTS.map((agent) => (agent.pane_id === ATOMIC ? { ...agent, agent_status: status } : agent)), ansiOutputs: { [ATOMIC]: screen } });
  const REFUSED = { error: { code: "prompt_not_on_screen", message: `Atomic's prompt isn't on screen in ${ATOMIC}: a panel is open in its place.` } };

  const panels: [string, string, string][] = [
    ["/usage", "done", A26.USAGE_SCREEN],
    ["/usage", "idle", A26.USAGE_SCREEN],
    ["/usage", "working", A26.USAGE_SCREEN],
    ["/model", "done", A26.MODEL_SCREEN],
    ["/settings", "done", A26.SETTINGS_SCREEN],
    ["/resume", "done", A26.RESUME_SCREEN],
  ];
  for (const [name, status, screen] of panels) {
    test(`${name} open (herdr ${status}): refused with 409 after the re-check and a read of the screen, nothing sent`, async () => {
      const { request, calls } = setup(showing(status, screen));
      const response = await request("POST", ...prompt(ATOMIC, "Reply with exactly: ok", "atomic"));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual(REFUSED);
      expect(calls()).toEqual([CUSTOM.recheck, READ]);
    });
  }

  const free: [string, string, string][] = [
    ["/usage closed", "done", A26.USAGE_CLOSED_SCREEN],
    ["a command typed, Atomic's completions under the prompt", "done", A26.COMMAND_TYPED_SCREEN],
    ["a restarted session, a helper paused", "working", A26.RESTARTED_PAUSED_SCREEN],
  ];
  for (const [name, status, screen] of free) {
    test(`${name} (herdr ${status}): sent as before`, async () => {
      const { request, calls } = setup(showing(status, screen));
      expect((await request("POST", ...prompt(ATOMIC, "hello there", "atomic"))).status).toBe(200);
      expect(calls()).toEqual([CUSTOM.recheck, READ, ...CUSTOM.message("hello there")]);
    });
  }

  test("an idle agent whose screen can't be read is sent to as before", async () => {
    const { request, calls } = setup({ ...showing("idle", A26.USAGE_SCREEN), answers: { "pane read --format ansi": herdrError("pane_not_found", "pane gone", "cli:pane:read") } });
    expect((await request("POST", ...prompt(ATOMIC, "hello there", "atomic"))).status).toBe(200);
    expect(calls()).toEqual([CUSTOM.recheck, READ, ...CUSTOM.message("hello there")]);
  });

  test("a question's typing field open still takes the answer; a question without it is still agent_blocked", async () => {
    const open = setup({ ...CONFIG, ansiOutputs: { [BLOCKED_ATOMIC]: A10.TYPE_OPEN_SCREEN } });
    expect((await open.request("POST", ...prompt(BLOCKED_ATOMIC, "Thatched roof", "atomic"))).status).toBe(200);
    const closed = setup({ ...CONFIG, ansiOutputs: { [BLOCKED_ATOMIC]: A26.HEADING_NO_CLOCK_SCREEN } });
    expect(await errorOf(await closed.request("POST", ...prompt(BLOCKED_ATOMIC, "Thatched roof", "atomic")))).toEqual([409, "agent_blocked"]);
  });

  test("a shell and a built-in agent are never read for it", async () => {
    const { request, calls } = setup({ ...CONFIG, ansiOutputs: { [SHELL_PANE]: A26.USAGE_SCREEN, [PI]: A26.USAGE_SCREEN } });
    expect((await request("POST", ...prompt(SHELL_PANE, "ls", "shell"))).status).toBe(200);
    expect((await request("POST", ...prompt(PI, "hello", "pi"))).status).toBe(200);
    expect(calls()).toEqual([SHELL.recheck, ...SHELL.message("ls"), BUILT_IN.recheck, ...BUILT_IN.message("hello")]);
  });

  test("keys still go, unread, so Esc can close the panel", async () => {
    const { request, calls } = setup(showing("done", A26.USAGE_SCREEN));
    expect((await request("POST", ...keys(ATOMIC, ["esc"], "atomic"))).status).toBe(200);
    expect(calls()).toEqual([CUSTOM.recheck, ...CUSTOM.keys(["esc"])]);
  });
});
