import { describe, expect, test } from "bun:test";
import { homeLists, memoryStorage, recordOpened } from "../web/home.js";
import { askingSentence } from "../web/rows.js";
import { allScreenHtml, homeScreenHtml } from "../web/screens.js";
import type { Snapshot } from "../web/session.js";
import type { Agent } from "../web/types.js";
import { declarations } from "./support/css";
import { fakePage, type FakeElement } from "./support/fake-dom";
import { listAgent as agent, listShell as shell, snapshot } from "./support/lists";

const KEYS = '<button class="bell-key"></button><button class="theme-key"></button>';

// What a screen reader hears of an element: its text, each mark by its label.
const heard = (element: FakeElement) => {
  const words = (node: FakeElement): string => node.getAttribute("aria-label") ?? node.childNodes.map((each) => ("text" in each ? each.text : words(each))).join("");
  return words(element).replace(/\s+/g, " ").trim();
};
// Each link's words, in order, with a space between its parts.
const linksIn = (root: FakeElement) => root.querySelectorAll("a[href]").map((link) => [link.children.map(heard).filter(Boolean).join(" ") || heard(link), decodeURIComponent(link.getAttribute("href")!)]);

function home(view: Partial<Snapshot>, opened = memoryStorage()) {
  const shown = snapshot(view);
  return fakePage(homeScreenHtml({ view: shown, home: homeLists(shown.agents, opened), keys: KEYS })).root;
}
const rows = (root: FakeElement) => linksIn(root).filter(([, href]) => href.startsWith("#/agent/")).map(([words]) => words);

function all(view: Partial<Snapshot>, opened = memoryStorage()) {
  return fakePage(allScreenHtml({ view: snapshot(view), opened })).root;
}

describe("home", () => {
  test("lists who needs you first, with each question, then every other agent by its state and name only", () => {
    const opened = memoryStorage();
    recordOpened(opened, { pane_id: "w1:p7", completion_seq: 5 });
    recordOpened(opened, { pane_id: "w1:p3", completion_seq: 1 });
    const root = home(
      {
        agents: [
          agent("w1:p7", "idle", "garden", { completion_seq: 5, latest_line: "Ready." }),
          agent("w1:p6", "unknown", "shed"),
          agent("w1:p5", "working", "hermux", { latest_line: "Reading web/home.js", since: Date.now() - 60_000 }),
          agent("w1:p4", "paused", "kitchen", { latest_line: "asker is paused · send to continue" }),
          agent("w1:p3", "done", "library", { completion_seq: 5, latest_line: "All done." }),
          agent("w1:p2", "blocked", "weather-app", { state_change_seq: 1, question: "Which roof?", latest_line: "Roof: Which roof?" }),
          agent("w1:p1", "blocked", "garage", { state_change_seq: 2, question: "Do you approve the plan? It adds a page.", latest_line: "asker needs you: Do you approve the plan? It adds a page." }),
        ],
      },
      opened,
    );
    expect(rows(root)).toEqual([
      "Needs you garage Do you approve the plan?",
      "Needs you weather-app Which roof?",
      "Finished library",
      "Paused kitchen",
      "Working hermux",
      "Unclear shed",
      "Idle garden",
    ]);
    expect(root.textContent).not.toContain("Nothing needs you");
    expect(root.querySelectorAll("h1").concat(root.querySelectorAll("h2")).map(heard)).toEqual(["Agents", "Needs you", "Other agents"]);
  });

  test("with nobody waiting it says so; All terminals, the bell and the theme key are there whatever the list holds", () => {
    for (const view of [{ agents: [agent("w1:p1", "working", "hermux")] }, { agents: [] }, { loaded: false }]) {
      const root = home(view);
      expect(root.textContent.includes("Nothing needs you")).toBe(Boolean(view.agents?.length));
      expect(linksIn(root).at(-1)).toEqual(["All terminals", "#/all"]);
      expect(root.querySelector(".dock")!.querySelectorAll("button")).toHaveLength(2);
    }
  });

  test("the question is its first sentence, however it is punctuated; without one, the Latest line, then why it can't be read", () => {
    const failed = { latest_line: null, latest_line_error: { code: "herdr_failed", message: "boom" } };
    const cases: [Partial<Agent>, string][] = [
      [{ question: "Approve the roof plan" }, "Approve the roof plan"],
      [{ question: "Ship v1.2.3 of web/app.css now? It is tested." }, "Ship v1.2.3 of web/app.css now?"],
      [{ question: "Use a tool, e.g. Bun, for it? Or not?" }, "Use a tool, e.g. Bun, for it?"],
      [{ question: "1. Which roof? 2. Which door?" }, "1. Which roof?"],
      [{ question: "The plan is ready. Do you approve? It adds a page." }, "Do you approve?"],
      [{ question: "The plan is ready. Say so when it suits you." }, "The plan is ready."],
      [{ question: 'The page says "Ready?" now. Keep it?' }, "Keep it?"],
      [{ question: "Rename 'why now?' to “Why? Because.” or `ok?` first? I can do both." }, "Rename 'why now?' to “Why? Because.” or `ok?` first?"],
      [{ question: "It's the users' page. Don't ask \"why?\" again." }, "It's the users' page."],
      [{ question: "I read https://example.com/find?q=a. Use it?" }, "Use it?"],
      [{ question: "I read https://example.com/?q=a and notes/what?.md today. Then I stopped." }, "I read https://example.com/?q=a and notes/what?.md today."],
      [{ question: "Open https://example.com/find?q=a&b=c now? It is long." }, "Open https://example.com/find?q=a&b=c now?"],
      [{ question: "It is ready. Proceed?(y/n)" }, "Proceed?(y/n)"],
      [{ question: "I saved what?(1).md today. Keep it?" }, "Keep it?"],
      [{ question: "Should I merge (yes?) now? Or wait?" }, "Should I merge (yes?) now?"],
      [{ question: "Should I merge [a (or b?) c? ] now (this (one?) too?) then? Or wait?" }, "Should I merge [a (or b?) c? ] now (this (one?) too?) then?"],
      [{ question: "**Approve?**" }, "Approve?"],
      [{ question: "**The plan is ready.** _Do you approve?_ It adds a page." }, "Do you approve?"],
      [{ question: "Should I **merge** src/*/a_b.js and __init__.py, or `*x*`?" }, "Should I merge src/*/a_b.js and __init__.py, or `*x*`?"],
      [{ question: "  ", latest_line: "Which port should it use? Say so." }, "Which port should it use? Say so."],
      [{ latest_line: "Which port should it use? Say so." }, "Which port should it use? Say so."],
      [failed, "Couldn't read its latest line. herdr said: boom (herdr_failed)."],
      [{ latest_line: null }, "Needs you"],
    ];
    for (const [over, shown] of cases) {
      const root = home({ agents: [agent("w1:p1", "blocked", "a", { state_change_seq: 2, ...over }), agent("w1:p2", "blocked", "b", { state_change_seq: 1, ...over })] });
      expect(rows(root)).toEqual([`Needs you a ${shown}`, `Needs you b ${shown}`]);
    }
  });

  test("an odd, very long question takes no longer than its length", () => {
    for (const odd of ["?.", "?)", "“", "‘a", "(", "?(", " *a", " _a.", "a. ", "' ", "[(", "https://a?"]) {
      const question = `${odd.repeat(100_000)} x`;
      const began = performance.now();
      askingSentence(question);
      expect({ odd, slow: performance.now() - began > 500 }).toEqual({ odd, slow: false });
    }
  });

  test("agents in folders of one name are told apart by the shortest session or tab name; the others show none", () => {
    const tab = (label: string, number: number) => ({ tab: { id: null, label, number } });
    const root = home({
      agents: [
        agent("w1:p1", "blocked", "x/shop", { question: "Red?", ...tab("main", 1), terminal_title_stripped: "atomic - Fix the login - shop" }),
        agent("w1:p2", "working", "y/shop", { ...tab("7", 2) }),
        agent("w1:p3", "idle", "x/shop", { ...tab("docs", 3), state_change_seq: 3 }),
        agent("w1:p4", "idle", "x/shop", { ...tab("docs", 4), state_change_seq: 2 }),
        agent("w1:p5", "idle", "garden", { ...tab("notes", 5), state_change_seq: 1 }),
      ],
    });
    expect(rows(root)).toEqual(["Needs you shop main Red?", "Working shop 7", "Idle shop 3", "Idle shop 4", "Idle garden"]);
  });
});

describe("All terminals", () => {
  // Each project as its heading and its Terminals' words.
  const projects = (root: FakeElement) =>
    root.querySelectorAll("li").map((project) => {
      const heading = heard(project.querySelector("h2")!);
      const inside = project.querySelectorAll("a").map((link) => link.children.map(heard).join(" "));
      return inside.length > 1 ? [heading, ...inside] : inside;
    });

  test("groups Terminals by project folder: those needing you first, then by latest activity, then only Shells", () => {
    const root = all({
      agents: [
        agent("w1:p1", "idle", "garden", { state_change_seq: 9 }),
        agent("w1:p2", "blocked", "shop/api", { state_change_seq: 1, tab: { id: null, label: "api", number: 1 } }),
        agent("w1:p3", "working", "shop", { state_change_seq: 2, tab: { id: null, label: "2", number: 2 } }),
        agent("w1:p4", "idle", "shopping", { state_change_seq: 10 }),
        agent("w1:p9", "idle", "attic"),
      ],
      terminals: [shell("w2:p1", "tools"), shell("w2:p2", "bench"), shell("w1:p5", "shop/api/src/db"), shell("w1:p6", "shop", "server"), shell("w1:p7", "shop/docs", "docs"), shell("w1:p8", "shop/web", "dev")],
    });
    expect(projects(root)).toEqual([
      ["shop", "Needs you api", "Working 2", "Shell src/db", "Shell server", "Shell docs", "Shell dev web"],
      ["Idle shopping"],
      ["Idle garden"],
      ["Idle attic"],
      ["Shell tools"],
      ["Shell bench"],
    ]);
    expect(root.textContent).not.toContain("you@laptop");
  });

  test("a Terminal in the home folder or at the root takes no project in; same-named projects show where each one is", () => {
    for (const at of ["/", "/home", "/home/you", "/home/you/", "/root", "/Users/you", "/var/home/you"]) {
      const under = at.replace(/\/$/, "");
      const root = all({ terminals: [{ ...shell("w1:p1", ""), cwd: at }, { ...shell("w1:p2", ""), cwd: `${under}/a/web` }, { ...shell("w1:p3", ""), cwd: `${under}/b/web/` }] });
      expect(projects(root)).toHaveLength(3);
      expect(projects(root).slice(1)).toEqual([["Shell a/web"], ["Shell b/web"]]);
    }
  });

  test("a Terminal whose folder herdr doesn't know is a project of its own", () => {
    const lost = (pane_id: string) => ({ ...shell(pane_id, ""), cwd: null });
    expect(projects(all({ terminals: [lost("w1:p1"), lost("w1:p2")] }))).toEqual([["Shell w1:p1"], ["Shell w1:p2"]]);
  });

  test("shows no list until both the agents and the Shells have come, so none is pushed aside by the rest", () => {
    const agents = [agent("w1:p1", "idle", "shop")];
    for (const view of [{ agents, terminalsLoaded: false }, { terminals: [shell("w1:p2", "shop")], loaded: false }]) {
      const root = all(view);
      expect(projects(root)).toEqual([]);
      expect(root.querySelector(".list")!.textContent).toBe("Looking for terminals…");
    }
  });

  test("when the Shells can't be read, it lists the agents and says why the Shells are missing", () => {
    const root = all({ agents: [agent("w1:p1", "idle", "shop")], terminalsLoaded: false, terminalsError: { code: "unreachable", message: "" } });
    expect(projects(root)).toEqual([["Idle shop"]]);
    expect(root.querySelector('[role="status"]')!.textContent).toBe("Couldn't read the shells. Can't reach the laptop. Retrying…");
  });

  test("an agent that finished is marked so until it is opened", () => {
    const opened = memoryStorage();
    recordOpened(opened, { pane_id: "w1:p1" });
    const agents = [agent("w1:p1", "done", "shop", { completion_seq: 3 })];
    expect(projects(all({ agents }, opened))).toEqual([["Finished shop"]]);
    recordOpened(opened, agents[0]);
    expect(projects(all({ agents }, opened))).toEqual([["Idle shop"]]);
  });

  test("Back goes home", () => {
    expect(all({}).querySelector(".back")!.getAttribute("href")).toBe("#/");
  });
});

describe("a list that can't be read", () => {
  const listError = { code: "unreachable", message: "" };
  test("says why on both screens and that it retries; what it last knew stays, its marks still", () => {
    for (const draw of [home, all]) {
      const root = draw({ listError, agents: [agent("w1:p1", "working", "hermux")] });
      expect(root.querySelector('[role="status"]')!.textContent).toBe("Can't reach the laptop. Retrying…");
      expect(root.textContent).toContain("hermux");
      expect(root.querySelector(".mark-working")!.closest(".is-stale")).not.toBeNull();
      expect(declarations(".is-stale .mark-working .icon").animation).toBe("none");
      expect(draw({ agents: [agent("w1:p1", "working", "hermux")] }).querySelector(".is-stale")).toBeNull();
    }
  });

  test("before the first answer, after a failed one and with no agents, both say so, and never that nothing needs you", () => {
    for (const draw of [home, all]) {
      expect(draw({ loaded: false }).textContent).toContain(draw === home ? "Looking for agents…" : "Looking for terminals…");
      expect(draw({ loaded: false, listError }).textContent).toContain("No agent list yet. This page retries every few seconds.");
      expect(draw({}).textContent).toContain("No agents are running.");
      for (const view of [{ loaded: false }, { loaded: false, listError }, {}]) expect(draw(view).textContent).not.toContain("Nothing needs you");
    }
  });
});
