import { describe, expect, test } from "bun:test";
import { homeLists, memoryStorage } from "../web/home.js";
import { escapeHtml } from "../web/html.js";
import { messageHtml } from "../web/history.js";
import { readerHtml } from "../web/reader.js";
import { allScreenHtml, homeScreenHtml } from "../web/screens.js";
import { sheetRowsHtml, showTerminalName, switcherRows } from "../web/terminals.js";
import { snapshot } from "./support/lists";
import type { Snapshot } from "../web/session.js";
import { asPageElement, fakePage, type FakeElement } from "./support/fake-dom";
import { drawComposer } from "../web/composer.js";
import { keyBarScreen } from "./support/key-bar";

const HOSTILE = [
  `<script>alert("x")</script>`,
  `"><img src=x onerror=alert(1)>`,
  `' onmouseover='alert(1)`,
  "`${alert(1)}`",
  "&lt;b&gt; &amp; &#39; &quot;",
  `</a></span><a href="javascript:alert(1)">`,
];

const ownTags = /<\/?(a|span|small|svg|use|li|ul|header|section|h1|h2|div|p|button|label|textarea)\b(?:[^<>"]|"[^"<>]*")*>/g;
function expectInert(html: string) {
  const text = html.replace(ownTags, "");
  expect(text).not.toMatch(/[<>"]/);
  expect(text.replace(/&(amp|lt|gt|quot|#39);/g, "")).not.toContain("&");
  expect(html).not.toContain("<script");
  expect(html).not.toContain("<img");
  expect(html).not.toContain('href="javascript');
}

describe("escapeHtml", () => {
  test("turns every character that could start markup or end an attribute into an entity", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });

  test("escapes entity-looking text again, so it shows as written", () => {
    expect(escapeHtml("&lt;b&gt; &amp; &#39;")).toBe("&amp;lt;b&amp;gt; &amp;amp; &amp;#39;");
  });

  test("keeps backticks, ${} and other text as they are, and turns non-strings into text", () => {
    expect(escapeHtml("`${alert(1)}` é 🚀")).toBe("`${alert(1)}` é 🚀");
    expect(escapeHtml(42)).toBe("42");
    expect(escapeHtml(null)).toBe("null");
  });

  test("leaves nothing of a hostile string that could be a tag or an attribute", () => {
    for (const value of HOSTILE) {
      const html = escapeHtml(value);
      expect([value, /[<>"']/.test(html)]).toEqual([value, false]);
    }
  });
});

describe("the page's renderers with hostile server text", () => {
  const agent = (value: string) => ({
    pane_id: "w9:pD",
    agent: "atomic",
    agent_status: "working",
    cwd: `/home/you/${value}`,
    terminal_title_stripped: `atomic - ${value} - ${value}`,
    latest_line: value,
  });
  const shell = (value: string) => ({
    pane_id: "w9:p2",
    kind: "shell",
    status: null,
    workspace: { id: "w9", label: value },
    tab: { id: "w9:t2", label: value, number: 2 },
    cwd: `/home/${value}`,
    title: value,
    latest_line: value,
  });
  const lists = (over: Partial<Snapshot>) => {
    const view = snapshot(over);
    const opened = memoryStorage();
    return [homeScreenHtml({ view, home: homeLists(view.agents, opened), keys: "" }), allScreenHtml({ view, opened })];
  };
  const failed = (value: string) => ({ ...shell(value), latest_line: null, latest_line_error: { code: "herdr_failed", message: value } });

  for (const value of HOSTILE) {
    test(`home and All keep ${JSON.stringify(value)} as text, in a folder, session, tab, question, Latest line, path or error`, () => {
      const row = agent(value);
      const tabbed = { ...row, pane_id: "w9:pE", terminal_title_stripped: "", tab: { id: "w9:tE", label: value, number: 4 } };
      const asking = { ...row, pane_id: "w9:pF", agent_status: "blocked", question: value };
      const lined = { ...asking, pane_id: "w9:pG", question: undefined };
      const unread = { ...lined, pane_id: "w9:pH", latest_line: null, latest_line_error: { code: "herdr_failed", message: value } };
      const agents = [row, tabbed, asking, lined, unread];
      const error = { code: "herdr_failed", message: value };
      const inFolder = `sub ${value.replaceAll("/", "")}`;
      const terminals = [shell(value), { ...shell("server"), pane_id: "w9:p3", cwd: "/srv/shop" }, { ...shell("dev"), pane_id: "w9:p4", cwd: `/srv/shop/${inFolder}` }];
      const drawn = [...lists({ agents, terminals, listError: error }), ...lists({ agents, terminals, terminalsError: error })];
      for (const html of drawn) {
        expectInert(html);
        expect(html).toContain(escapeHtml(value));
      }
      expect(drawn[1]).toContain(escapeHtml(inFolder));
    });

    test(`the switcher sheet and a row's line error keep ${JSON.stringify(value)} as text`, () => {
      const html = sheetRowsHtml(switcherRows([shell(value), failed(value), { ...agent(value), kind: "atomic", status: "working", workspace: { id: null, label: null }, tab: { id: "t", label: value, number: 3 }, title: null }], "w9:p2"), (paneId: string) => `#/agent/${encodeURIComponent(paneId)}`);
      expectInert(html);
      expect(html).toContain(escapeHtml(value));
    });

    test(`the screen header shows a tab labelled ${JSON.stringify(value)} as text, with the pane ID only as its title`, () => {
      const { root } = fakePage(`<span class="identity-name"></span>`);
      const name = root.querySelector(".identity-name") as FakeElement;
      showTerminalName(asPageElement(name), shell(value));
      expect(name.textContent).toBe(value);
      expect(name.children).toEqual([]);
      expect(name.textContent).not.toContain(" · ");
      expect(name.textContent).not.toContain("w9:p2");
      expect(asPageElement(name).title).toBe("w9:p2");
    });

    test(`Reader links, copy keys and Earlier messages keep ${JSON.stringify(value)} as text`, () => {
      const text = `See https://example.com/${value} and /tmp/${value} or ~/${value}.`;
      expectInert(readerHtml(` ${text}\n╭ BOX ─╮\n│ ${text} │\n╰──────╯`));
      expectInert(messageHtml({ seq: 1, role: "assistant", blocks: [{ kind: "text", text: `${text} [${value}](https://example.com/${value}) \`${text}\`` }] }));
      expectInert(messageHtml({ seq: 2, role: "user", blocks: [{ kind: "text", text }] }));
    });
  }

  test("the key bar keeps hostile key labels and saved commands as text, and sends the commands as written", () => {
    const shape = (root: FakeElement) => new Set([root, ...root.descendants()].map((element) => [element.localName, ...element.attributes.keys()].join(" ")));
    const clean = keyBarScreen();
    clean.click(clean.button("Add a key"));
    clean.tap(clean.button("Edit Esc"));
    clean.click(clean.root.querySelector("[data-picker-done]")!);
    clean.click(clean.button("Saved commands"));
    clean.click(clean.button("Edit saved commands"));
    const drawn = shape(clean.root);

    const labels = HOSTILE.map((value) => value.slice(0, 12));
    const bar = labels.map((label, index) => ({ key: `f${index + 1}`, label }));
    const storage = memoryStorage();
    storage.setItem("agents.keys", JSON.stringify(bar));
    storage.setItem("agents.commands", JSON.stringify(HOSTILE));
    const screen = keyBarScreen({ storage });
    expect(screen.names("Terminal keys").slice(6, -1)).toEqual(labels.map((label) => `Send ${label}`));
    for (const value of HOSTILE) {
      screen.click(screen.button("Saved commands"));
      screen.click(screen.button(value));
    }
    expect(screen.sentTexts).toEqual(HOSTILE);

    screen.click(screen.button("Add a key"));
    screen.choose(screen.field("Key"), "f12");
    screen.tick(screen.field("Ctrl"), false);
    screen.type(screen.field("Label"), HOSTILE[1]);
    screen.click(screen.button("Add key"));
    screen.tap(screen.button(`Edit ${HOSTILE[1]}`));
    expect(screen.group(`Edit the ${HOSTILE[1]} key`).shown).toBe(true);
    screen.click(screen.root.querySelector("[data-picker-done]")!);
    screen.click(screen.button("Saved commands"));
    screen.click(screen.button("Edit saved commands"));
    expect(HOSTILE.map((_, index) => screen.field(`Command ${index + 1}`).value)).toEqual(HOSTILE);

    expect([...shape(screen.root)].filter((element) => !drawn.has(element))).toEqual([]);
  });

  test("the message box keeps a hostile Terminal name as text where it names the target", () => {
    const shape = (root: FakeElement) => [root, ...root.descendants()].map((element) => [element.localName, ...element.attributes.keys()].join(" "));
    const clean = keyBarScreen();
    drawComposer(asPageElement(clean.root), { target: "weather-app", sending: false, blocked: false });
    for (const value of HOSTILE) {
      const screen = keyBarScreen();
      const page = asPageElement(screen.root);
      drawComposer(page, { target: value, sending: false, blocked: false });
      expect(screen.field("Message").placeholder).toBe(`Message ${value}`);
      expect(screen.root.querySelector('label[for="message"]')?.textContent).toBe(`Message ${value}`);
      expect(screen.button(`Send to ${value}`).getAttribute("aria-label")).toBe(`Send to ${value}`);
      expect(screen.dialog(`Send a saved command to ${value}`).getAttribute("role")).toBe("dialog");
      expect(shape(screen.root)).toEqual(shape(clean.root));
      drawComposer(page, { target: value, sending: true, blocked: false });
      expect(screen.button(`Sending to ${value}`).disabled).toBe(true);
    }
  });

  test("a hostile agent status is an unclear agent, and no part of the page", () => {
    for (const value of HOSTILE) {
      for (const html of lists({ agents: [{ ...agent("folder"), agent_status: value, latest_line: "" }] })) {
        expectInert(html);
        expect(html).not.toContain(escapeHtml(value));
        expect(html).toContain('aria-label="Unclear"');
      }
    }
  });
});
