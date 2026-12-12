import { describe, expect, test } from "bun:test";
import { latestLine, readLook } from "../server/latest-line";
import { readScreen } from "../web/screen.js";
import { agentPanel, waitingSubagent } from "../web/subagents.js";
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
