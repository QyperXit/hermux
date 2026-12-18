import { describe, expect, test } from "bun:test";
import { createHerdr } from "../server/herdr";
import { latestLine, readLook } from "../server/latest-line";
import { createRoster } from "../server/roster";
import { readerParts } from "../web/reader.js";
import { plainText, readScreen } from "../web/screen.js";
import { agentPanel, waitingSubagent } from "../web/subagents.js";
import { makeFakeHerdr } from "./fake-herdr";
import * as A from "./support/atomic-0125";

describe("Atomic 0.12.4: a woken helper's notices are never the Latest line", () => {
  test("the folded notice that names one woken helper and who woke it", () => {
    expect(latestLine(A.RESUMED_ONE_FOLDED_SCREEN)).toBe("The envoy is on its way to the scribe.");
  });

  test("the folded notice that counts two woken helpers", () => {
    expect(latestLine(A.RESUMED_TWO_FOLDED_SCREEN)).toBe("The envoy is on its way to both scribes.");
  });

  test("the wake notice on its own, before the next notice folds it", () => {
    expect(latestLine(A.WOKE_NOTICE_SCREEN)).toBe("The envoy is on its way to the scribe.");
  });

  test("the resumed notice on its own, with its expand hint", () => {
    expect(latestLine(A.RESUMED_NOTICE_SCREEN)).toBe("The ask is queued. The scribe was resumed to receive it, and its reply will arrive as a message. I'm not calling any other tool while I wait.");
  });

  test("its other wordings, as Atomic's source draws them (not seen live)", () => {
    const folded = "scribe-d72c15cb-1\u001b[0m \u001b[0m\u001b[38;5;242mresumed";
    expect(A.RESUMED_ONE_FOLDED_SCREEN).toContain(folded);
    for (const counts of ["1 subagent resumed", "scribe d72c15cb:0 resumed", "builder-6cdcd805-1 resumed"]) {
      expect(latestLine(A.RESUMED_ONE_FOLDED_SCREEN.replace(folded, counts))).toBe("The envoy is on its way to the scribe.");
    }
  });

  test("a finished and a resumed helper folded together read as before", () => {
    expect(latestLine(A.MIXED_FOLDED_SCREEN)).toBe("The envoy is on its way to the scribe.");
  });

  test("an agent's own line that only mentions a resume is still its Latest line", () => {
    const words = " The envoy is on its way to the scribe.";
    expect(A.RESUMED_ONE_FOLDED_SCREEN).toContain(words);
    expect(latestLine(A.RESUMED_ONE_FOLDED_SCREEN.replace(words, " The scribe resumed · message arrived, so I will wait."))).toBe("The scribe resumed · message arrived, so I will wait.");
  });
});

describe("Atomic 0.12.4: Intercom outcome blocks and a woken helper's question read as tool rows and cards do", () => {
  test("a send that went on in the background: its outcome row is the Latest line, as any tool's output row is", () => {
    expect(latestLine(A.INTERCOM_OUTCOME_SCREEN)).toBe("⎿  Queued · it had finished, so the session that launched it i…");
    expect(readLook(A.INTERCOM_OUTCOME_SCREEN).waiting).toBe(false);
  });

  test("a woken helper asking: its new question, under the task it was launched with", () => {
    const screen = readScreen(A.WOKEN_ASKER_SCREEN);
    expect(waitingSubagent(screen)).toEqual({ name: "asker", task: 'Ask the user "Which colour should the gate be?" with header…', question: "Which hinge should the gate use?" });
    expect(latestLine(A.WOKEN_ASKER_SCREEN)).toBe("asker needs you: Which hinge should the gate use?");
    expect(agentPanel(screen)?.rows.map((row) => `${row.mark} ${row.name}`)).toEqual(["● main", "◆ asker"]);
  });
});

describe("Atomic 0.12.5: a task heartbeat's card is never the Latest line", () => {
  test("the card last on screen, while main starts the turn it woke", () => {
    expect(latestLine(A.HEARTBEAT_SCREEN)).toBe("Two sleepers are running with heartbeats.");
    expect(readLook(A.HEARTBEAT_SCREEN).waiting).toBe(false);
  });

  test("its row for tasks past the fifth and its hint on two rows, as Atomic's source draws them (not seen live)", () => {
    const hint = "/tasks to inspect · ctrl+o";
    const task = "shell task-1-1-15\u001b[0m sleep 150; echo second\u001b[0m\u001b[38;5;240m · 49s";
    expect(A.HEARTBEAT_SCREEN).toContain(hint);
    expect(A.HEARTBEAT_SCREEN).toContain(task);
    const narrow = A.HEARTBEAT_SCREEN.replace(hint, "/tasks to inspect\u001b[0m\r\n \u001b[0m\u001b[38;5;240m     ctrl+o").replace(task, "… +3 more");
    expect(latestLine(narrow)).toBe("Two sleepers are running with heartbeats.");
  });
});

describe("Atomic 0.12.5: a path broken across rows keeps its keys (D55)", () => {
  // The copy, file and view keys on the Live screen, in order, as [key, path].
  const keys = (text: string) => [...readerParts(text).join("").matchAll(/<button class="(copy|file|view)-key" type="button" data-(?:copy|file|view)="([^"]*)"/g)].map(([, key, path]) => [key, path]);
  const bubble = "/home/you/Desktop/Workbench/main/extensions/idea-board/bubble";

  test("broken mid-name, as in the reply of TODO-f435f1a7: the whole path has its copy and file keys, in the Message band and the reply", () => {
    const path = `${bubble}/parallel-subagents-visual.html`;
    expect(A.PATH_BROKEN_MID_NAME_SCREEN).toContain("parallel-subagents-visu \u001b[0m\r\n\u001b[0m\u001b[48;2;45;45;48m al.html");
    expect(keys(A.PATH_BROKEN_MID_NAME_SCREEN)).toEqual([["copy", path], ["file", path], ["copy", path], ["file", path]]);
    expect(latestLine(A.PATH_BROKEN_MID_NAME_SCREEN)).toBe(path);
  });

  test("broken on a \"/\": the next row's \"/parallel-subagents-visual.html\" goes on the path", () => {
    const path = `${bubble}/visual-drafts-round-two/parallel-subagents-visual.html`;
    expect(A.PATH_BROKEN_AT_SLASH_SCREEN).toContain("round-two \r\n /parallel-subagents-visual.html");
    expect(keys(A.PATH_BROKEN_AT_SLASH_SCREEN)).toEqual([["copy", path], ["file", path]]);
  });

  test("a picture path broken mid-name gets its view key, and the words after it on the row stay words", () => {
    const path = "/tmp/hermux-build/d55/lab/screens/phone-capture-of-the-live-screen-showing-a-wrapped-path.png";
    expect(keys(A.PICTURE_PATH_BROKEN_SCREEN)).toEqual([["copy", path], ["view", path]]);
    expect(readerParts(A.PICTURE_PATH_BROKEN_SCREEN).join("")).toContain(" and it opens in the viewer.");
  });

  test("in a list item, broken twice, and in the code colour", () => {
    const listed = `${bubble}/parallel-subagents-visual.html`;
    expect(keys(A.LIST_PATH_BROKEN_SCREEN)).toEqual([["copy", listed], ["file", listed]]);
    const long = "/tmp/hermux-build/d55/lab/archive/2026/december/twelfth/morning-session/agents/subagents/parallel/visual-drafts/round-three/final-pick/owner-approved/phone-and-laptop/bubble-layout-notes-with-every-wrapped-path-case.md";
    expect(keys(A.PATH_BROKEN_TWICE_SCREEN)).toEqual([["copy", long], ["file", long]]);
    expect(keys(A.CODE_PATH_BROKEN_SCREEN)).toEqual([["copy", listed], ["file", listed]]);
  });

  test("a path that ends a row, the next row ordinary words, still joins them with a space, the row filled to its margin or not", () => {
    const notes = "/tmp/hermux-build/d55/lab/notes.md";
    expect(A.PATH_THEN_WORDS_SCREEN).toContain(`filed at ${notes} \r`);
    expect(keys(A.PATH_THEN_WORDS_SCREEN)).toEqual(Array.from({ length: 4 }, () => [["copy", notes], ["file", notes]]).flat());
    expect(latestLine(A.PATH_THEN_WORDS_SCREEN)).toBe(`Before you start, please read the notes at ${notes} beforehand, then message me.`);
  });

  test("a row of emoji on the same screen, longer as a string than the pane is wide, doesn't stop a path joining", () => {
    const emoji = "⚠️ Note 🖼️ the picture is done 👨‍👩‍👧.";
    expect(A.EMOJI_ROW_PATH_BROKEN_SCREEN).toContain(emoji);
    const path = `${bubble}/parallel-subagents-visual.html`;
    expect(keys(A.EMOJI_ROW_PATH_BROKEN_SCREEN)).toEqual([["copy", path], ["file", path]]);
    expect(latestLine(A.EMOJI_ROW_PATH_BROKEN_SCREEN)).toBe(path);
  });

  test("broken right after a \"/\": the next row's plain name goes on the path, so the folder isn't what is copied", () => {
    const folder = "/home/you/Desktop/Workbench/main/extensions/idea-board/drafts-from-the-long-weekends/bubble";
    const readme = `${bubble}/visual-drafts-round-12/README`;
    expect(A.PATH_BROKEN_AFTER_SLASH_SCREEN).toContain("long-weekends/ \r\n bubble ");
    expect(keys(A.PATH_BROKEN_AFTER_SLASH_SCREEN)).toEqual([["copy", folder], ["copy", readme]]);
    expect(latestLine(A.PATH_BROKEN_AFTER_SLASH_SCREEN)).toBe(readme);
  });

  test("a whole path exactly as wide as its row, the next row starting with \"e.g.\", still joins with a space", () => {
    const notes = "/tmp/hermux-build/d55/lab/drafts/v2/notes/a/bb/ccc/dddd/eeeee/drafts/xxxxxxx/notes.md";
    expect(A.PATH_THEN_ABBREVIATION_SCREEN).toContain(`${notes} \r\n e.g. with`);
    expect(keys(A.PATH_THEN_ABBREVIATION_SCREEN)).toEqual([["copy", notes], ["file", notes]]);
    expect(latestLine(A.PATH_THEN_ABBREVIATION_SCREEN)).toBe(`${notes} e.g. with the other one.`);
  });

  test("rows not filled to the margin (no padding read) join with a space, as before", () => {
    const unpadded = A.PATH_BROKEN_MID_NAME_SCREEN.replace(/ +((?:\u001b\[0m)?\r)/g, "$1");
    expect(unpadded).toContain("parallel-subagents-visu\u001b[0m\r");
    expect(keys(unpadded)).toEqual([["copy", `${bubble}/parallel-subagents-visu`], ["copy", `${bubble}/parallel-subagents-visu`]]);
  });
});

describe("Atomic 0.12.5: the home list's Latest line keeps a wrapped path whole (D58)", () => {
  const PANE = "w8:p1";
  const bubble = "/home/you/Desktop/Workbench/main/extensions/idea-board/bubble";
  // herdr's plain read of the same screen: no styling, and no padding after a row.
  const plainRead = (screen: string) =>
    plainText(screen)
      .split("\n")
      .map((row) => row.trimEnd())
      .join("\n");
  // The Latest line in the agent list and in the terminal a notification is written from.
  const latestLines = async (screen: string) => {
    const agent = { pane_id: PANE, workspace_id: "w8", tab_id: "w8:t1", agent: "atomic", agent_status: "done", state_change_seq: 5 };
    const roster = createRoster(createHerdr(makeFakeHerdr({ agents: [agent], outputs: { [PANE]: plainRead(screen) }, ansiOutputs: { [PANE]: screen } }).bin), () => 1_000);
    return [(await roster.agents([]))[0].latest_line, (await roster.terminal(PANE))?.latest_line];
  };

  test("a path broken mid-name, at a \"/\" or twice joins with no space", async () => {
    expect(plainRead(A.PATH_BROKEN_MID_NAME_SCREEN)).toContain("parallel-subagents-visu\n al.html\n");
    expect(await latestLines(A.PATH_BROKEN_MID_NAME_SCREEN)).toEqual(Array(2).fill(`${bubble}/parallel-subagents-visual.html`));
    expect(await latestLines(A.PATH_BROKEN_AFTER_SLASH_SCREEN)).toEqual(Array(2).fill(`${bubble}/visual-drafts-round-12/README`));
    const long = "/tmp/hermux-build/d55/lab/archive/2026/december/twelfth/morning-session/agents/subagents/parallel/visual-drafts/round-three/final-pick/owner-approved/phone-and-laptop/bubble-layout-notes-with-every-wrapped-path-case.md";
    expect(await latestLines(A.PATH_BROKEN_TWICE_SCREEN)).toEqual(Array(2).fill(`${long} today.`));
  });

  test("a row of ordinary words after a path still joins with a space", async () => {
    const notes = "/tmp/hermux-build/d55/lab/notes.md";
    expect(await latestLines(A.PATH_THEN_WORDS_SCREEN)).toEqual(Array(2).fill(`Before you start, please read the notes at ${notes} beforehand, then message me.`));
    const drafts = "/tmp/hermux-build/d55/lab/drafts/v2/notes/a/bb/ccc/dddd/eeeee/drafts/xxxxxxx/notes.md";
    expect(await latestLines(A.PATH_THEN_ABBREVIATION_SCREEN)).toEqual(Array(2).fill(`${drafts} e.g. with the other one.`));
  });
});
