import { afterEach, describe, expect, test } from "bun:test";
import { Terminal } from "@xterm/headless";
import { HerdrError, createHerdr, type Herdr, type ObserveHandlers } from "../server/herdr";
import { OBSERVE_COLS, OBSERVE_ROWS, createWatcher, screenText, type WatchEvent, type Watcher } from "../server/watch";
import { makeFakeHerdr } from "./fake-herdr";
import { decoded, fullFrame, partialFrame } from "./support/frames";
import { alive, until } from "./support/fake-events";
import { settle as flush } from "./support/fake-dom";
import { fakeClock } from "./support/fake-clock";
import { auditCalls } from "./support/http";

const ESC = "\x1b";
const watchers: Watcher[] = [];
afterEach(() => watchers.splice(0).forEach((watcher) => watcher.stop()));

describe("herdr's observe stream through the emulator", () => {
  test("scripted full and partial frames give the screen, styles and all; stop ends the stream's own process", async () => {
    const fake = makeFakeHerdr({
      shells: [{ pane_id: "w1:p1" }],
      observe: {
        "w1:p1": {
          frames: [
            fullFrame(["$ make", `${ESC}[0;1;39;49mbuilding${ESC}[0;39;49m 3 files`, `${ESC}[0;38;5;208;49mwarning${ESC}[0;39;49m: old`]),
            { type: "something.else" },
            partialFrame([[3, 1, `${ESC}[0;38;2;0;200;0;49mok${ESC}[0;39;49m${ESC}[K`], [4, 1, "$ "]]),
            partialFrame([[2, 10, `${ESC}[0;3;4;39;49m4${ESC}[0;39;49m`]], { seq: 3 }),
          ],
        },
      },
    });
    const herdr = createHerdr(fake.bin);
    const term = new Terminal({ cols: 30, rows: 4, scrollback: 0, allowProposedApi: true });
    const seqs: number[] = [];
    const ends: HerdrError[] = [];
    const observation = herdr.observe("w1:p1", { cols: 30, rows: 4 }, { frame: (frame) => (seqs.push(frame.seq), term.write(frame.bytes)), end: (error) => ends.push(error) });
    await until(() => seqs.length === 3 && fake.observers().length === 1, 3_000, "three frames");
    await new Promise<void>((done) => term.write("", done));
    expect(screenText(term)).toBe(
      [
        `${ESC}[0m$ make${ESC}[0m`,
        `${ESC}[0m${ESC}[1mbuilding${ESC}[0m ${ESC}[0m${ESC}[3;4m4${ESC}[0m files${ESC}[0m`,
        `${ESC}[0m${ESC}[38;2;0;200;0mok${ESC}[0m`,
        `${ESC}[0m$${ESC}[0m`,
      ].join("\n"),
    );
    const [pid] = fake.observers();
    expect(alive(pid)).toBe(true);
    observation.stop();
    await until(() => !alive(pid), 3_000, "the observe process to end");
    await Bun.sleep(30);
    // Stopped on purpose: no end is reported.
    expect(ends).toEqual([]);
    expect(fake.calls()).toEqual([["terminal", "session", "observe", "w1:p1", "--cols", "30", "--rows", "4"]]);
    auditCalls(fake.calls());
  });

  test("a stream that ends by itself, or a pane that has gone, is reported with herdr's error", async () => {
    const fake = makeFakeHerdr({
      shells: [{ pane_id: "w1:p1" }, { pane_id: "w1:p2" }],
      observe: { "w1:p1": { frames: [fullFrame(["x"])], exit: 1, stderr: JSON.stringify({ error: { code: "server_unreachable", message: "down" } }) }, "w1:p2": "gone" },
    });
    const herdr = createHerdr(fake.bin);
    for (const [paneId, code] of [["w1:p1", "server_unreachable"], ["w1:p2", "pane_not_found"], ["w1:p9", "pane_not_found"]]) {
      const ends: string[] = [];
      herdr.observe(paneId, { cols: 30, rows: 4 }, { frame: () => {}, end: (error) => ends.push(error.code) });
      await until(() => ends.length === 1, 3_000, "the end");
      expect(ends).toEqual([code]);
    }
    expect(() => herdr.observe("--help", { cols: 30, rows: 4 }, { frame: () => {}, end: () => {} })).toThrow("Not a herdr pane ID");
    auditCalls(fake.calls());
  });
});

test("screenText on the tall canvas keeps a styled blank row far below the text, and drops the blank rows under it", async () => {
  const term = new Terminal({ cols: 30, rows: OBSERVE_ROWS, scrollback: 0, allowProposedApi: true });
  await new Promise<void>((done) => term.write(`$ make\r\nbuilding${ESC}[250;1H${ESC}[44m${ESC}[K${ESC}[0m`, done));
  expect(screenText(term)).toBe([`${ESC}[0m$ make${ESC}[0m`, `${ESC}[0mbuilding${ESC}[0m`, ...Array(247).fill(""), `${ESC}[0m${ESC}[48;5;4m${" ".repeat(30)}${ESC}[0m`].join("\n"));
  term.dispose();
});

function setup({ graceMs = 60, retryMs = { first: 20, max: 80 }, minRows = undefined as number | undefined } = {}) {
  const observations: { paneId: string; size: { cols: number; rows: number }; handlers: ObserveHandlers; stopped: boolean; at: number }[] = [];
  const reads: string[] = [];
  const texts = new Map<string, string>();
  let readFailure: HerdrError | null = null;
  let paneFailure: HerdrError | null = null;
  let readGate = Promise.resolve();
  const clock = fakeClock();
  const herdr: Pick<Herdr, "pane" | "observe" | "readStyled"> = {
    pane: async (paneId) => {
      if (paneFailure) throw paneFailure;
      return { pane_id: paneId, scroll: { viewport_rows: 4 } };
    },
    observe: (paneId, size, handlers) => {
      const observation = { paneId, size, handlers, stopped: false, at: clock.timers.now() };
      observations.push(observation);
      return { stop: () => void (observation.stopped = true) };
    },
    readStyled: async (paneId) => {
      reads.push(paneId);
      await readGate;
      if (readFailure) throw readFailure;
      return texts.get(paneId) ?? `text of ${paneId}`;
    },
  };
  const watcher = createWatcher({ herdr, cols: 30, minRows, graceMs, retryMs, timers: clock.timers });
  watchers.push(watcher);
  const viewer = () => {
    const heard: WatchEvent[] = [];
    return Object.assign((event: WatchEvent) => heard.push(event), { heard });
  };
  const current = (paneId: string) => observations.filter((observation) => observation.paneId === paneId && !observation.stopped);
  return {
    watcher,
    clock,
    observations,
    reads,
    texts,
    viewer,
    current,
    // Reads wait, and then give the text there is when they are let go.
    holdReads() {
      const { promise, resolve } = Promise.withResolvers<void>();
      readGate = promise;
      return resolve;
    },
    failReads: (error: HerdrError | null) => (readFailure = error),
    failPane: (error: HerdrError | null) => (paneFailure = error),
    frame(paneId: string, frame: ReturnType<typeof fullFrame>) {
      const [observation] = current(paneId);
      if (!observation) throw new Error(`No open stream of ${paneId}`);
      observation.handlers.frame(decoded(frame));
    },
    // Lets the emulator take the frames, then passes the pace and the read it may start.
    async settle() {
      await flush();
      clock.advance(100);
      await flush();
    },
  };
}

const SCREEN = ["$ make", "building", "", ""];

describe("the watcher", () => {
  test("a stream starts with the first viewer, on the wide and tall canvas; a second viewer shares it", async () => {
    const world = setup();
    const first = world.viewer();
    const second = world.viewer();
    world.watcher.watch(first, "w1:p1");
    await until(() => world.observations.length === 1);
    expect(world.observations[0].size).toEqual({ cols: 30, rows: OBSERVE_ROWS });
    world.watcher.watch(second, "w1:p1");
    await flush();
    expect(world.observations).toHaveLength(1);
    expect(world.watcher.watched()).toEqual(["w1:p1"]);
    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    expect(world.reads).toEqual(["w1:p1"]);
    for (const viewer of [first, second]) {
      expect(viewer.heard).toEqual([
        { type: "watch", pane_id: "w1:p1", streaming: true },
        { type: "output", pane_id: "w1:p1", text: "text of w1:p1" },
      ]);
    }
    const third = world.viewer();
    world.watcher.watch(third, "w1:p1");
    expect(third.heard).toEqual(first.heard);
    expect(world.reads).toEqual(["w1:p1"]);
  });

  test("viewed says whether a page views the pane now: not before, not another pane, and not during the grace period after the last one leaves", async () => {
    const world = setup({ graceMs: 80 });
    const first = world.viewer();
    const second = world.viewer();
    expect(world.watcher.viewed("w1:p1")).toBe(false);
    world.watcher.watch(first, "w1:p1");
    world.watcher.watch(second, "w1:p1");
    expect([world.watcher.viewed("w1:p1"), world.watcher.viewed("w1:p2")]).toEqual([true, false]);
    world.watcher.unwatch(first);
    expect(world.watcher.viewed("w1:p1")).toBe(true);
    world.watcher.unwatch(second);
    expect(world.watcher.watched()).toEqual(["w1:p1"]);
    expect(world.watcher.viewed("w1:p1")).toBe(false);
    world.watcher.watch(first, "w1:p1");
    world.watcher.watch(first, "w1:p2");
    expect([world.watcher.viewed("w1:p1"), world.watcher.viewed("w1:p2")]).toEqual([false, true]);
  });

  test("the real default canvas is the wide and tall one; a pane taller than it is observed on its own rows", async () => {
    expect([OBSERVE_COLS, OBSERVE_ROWS]).toEqual([400, 300]);
    const world = setup({ minRows: 2 });
    world.watcher.watch(world.viewer(), "w1:p1");
    await until(() => world.observations.length === 1);
    expect(world.observations[0].size).toEqual({ cols: 30, rows: 4 });
  });

  test("the tall canvas changes nothing for a pane that didn't grow: the same screen, reads and pushes as on the pane's own rows", async () => {
    const runs = [];
    for (const minRows of [1, OBSERVE_ROWS]) {
      const world = setup({ minRows });
      const viewer = world.viewer();
      world.watcher.watch(viewer, "w1:p1");
      await until(() => world.observations.length === 1);
      const height = world.observations[0].size.rows;
      world.frame("w1:p1", fullFrame(SCREEN, { height }));
      await world.settle();
      world.texts.set("w1:p1", "text two");
      world.frame("w1:p1", partialFrame([[3, 1, "done"]], { height }));
      await world.settle();
      world.frame("w1:p1", partialFrame([[4, 3, ""]], { height }));
      await world.settle();
      runs.push({ height, reads: [...world.reads], heard: [...viewer.heard] });
    }
    expect(runs.map(({ height }) => height)).toEqual([4, OBSERVE_ROWS]);
    expect(runs[1].reads).toEqual(runs[0].reads);
    expect(runs[1].heard).toEqual(runs[0].heard);

    const screens = [4, OBSERVE_ROWS].map((rows) => {
      const term = new Terminal({ cols: 30, rows, scrollback: 0, allowProposedApi: true });
      term.write(decoded(fullFrame(SCREEN, { height: rows })).bytes);
      return new Promise<string>((done) => term.write("", () => done(screenText(term))));
    });
    const [short, tall] = await Promise.all(screens);
    expect(tall).toBe(short);
  });

  test("a change gives one read and one push; frames that change nothing read nothing; a burst reads at its start and its end; the same text pushes nothing", async () => {
    const world = setup();
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    world.reads.length = 0;
    viewer.heard.length = 0;

    world.texts.set("w1:p1", "text two");
    world.frame("w1:p1", partialFrame([[3, 1, "done"]]));
    await world.settle();
    expect(world.reads).toEqual(["w1:p1"]);
    expect(viewer.heard).toEqual([{ type: "output", pane_id: "w1:p1", text: "text two" }]);

    world.frame("w1:p1", fullFrame(["$ make", "building", "done", ""]));
    world.frame("w1:p1", partialFrame([[1, 1, "$ make"]]));
    world.frame("w1:p1", partialFrame([[4, 3, ""]]));
    await world.settle();
    expect(world.reads).toEqual(["w1:p1"]);

    world.texts.set("w1:p1", "text three");
    for (const [index, word] of ["a", "ab", "abc", "abcd"].entries()) world.frame("w1:p1", partialFrame([[4, 1, word]], { seq: 3 + index }));
    await world.settle();
    expect(world.reads).toHaveLength(3);
    expect(viewer.heard).toEqual([
      { type: "output", pane_id: "w1:p1", text: "text two" },
      { type: "output", pane_id: "w1:p1", text: "text three" },
    ]);

    world.frame("w1:p1", partialFrame([[4, 1, "abcde"]]));
    await world.settle();
    expect(world.reads).toHaveLength(4);
    expect(viewer.heard).toHaveLength(2);
  });

  test("the first change after a quiet spell is read at once, later ones every 100 ms, and the last of a burst is always shown", async () => {
    const world = setup();
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(SCREEN));
    await flush();
    const pushes: [ms: number, text: string][] = [];
    for (const quietMs of [100, 5_000]) {
      world.clock.advance(quietMs);
      world.frame("w1:p1", partialFrame([[1, 1, "$ make"]]));
      await flush();
      const start = world.clock.timers.now();
      const heard = viewer.heard.length;
      pushes.length = 0;
      for (let ms = 0; ms <= 600; ms += 10) {
        if (ms <= 250) {
          world.texts.set("w1:p1", `${quietMs} drawn at ${ms}`);
          world.frame("w1:p1", partialFrame([[4, 1, `${quietMs} ${ms}`]]));
          await flush();
        }
        for (const event of viewer.heard.slice(heard + pushes.length)) if (event.type === "output") pushes.push([world.clock.timers.now() - start, event.text]);
        world.clock.advance(10);
        await flush();
      }
      expect(pushes).toEqual([
        [0, `${quietMs} drawn at 0`],
        [100, `${quietMs} drawn at 90`],
        [200, `${quietMs} drawn at 190`],
        [300, `${quietMs} drawn at 250`],
      ]);
    }
  });

  test("a read that caught a passing screen is made good, though the screen is back as it was when the read began", async () => {
    const world = setup();
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    const letGo = world.holdReads();
    world.frame("w1:p1", partialFrame([[3, 1, "done"]]));
    await flush();
    world.texts.set("w1:p1", "passing");
    world.frame("w1:p1", partialFrame([[3, 1, "    "]]));
    await flush();
    letGo();
    await flush();
    world.texts.set("w1:p1", "make, building, done");
    world.frame("w1:p1", partialFrame([[3, 1, "done"]]));
    await world.settle();
    expect(viewer.heard.at(-1)).toEqual({ type: "output", pane_id: "w1:p1", text: "make, building, done" });
  });

  test("a frame of another size resizes the emulator, so a change beyond the old edge is seen", async () => {
    const world = setup();
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(["", "", "", `${" ".repeat(29)}x`]));
    await world.settle();
    world.reads.length = 0;
    world.frame("w1:p1", partialFrame([[4, 35, "x"]], { width: 40 }));
    await world.settle();
    expect(world.reads).toEqual(["w1:p1"]);
  });

  test("a pane that grew after the watch began still streams what lands on its new rows", async () => {
    let screen = ["$ make", "building", "", ""];
    const world = setup();
    const viewer = world.viewer();
    world.texts.set("w1:p1", "make, building");
    // herdr as probed on 0.9.5: it draws the pane's screen on the canvas the stream asked for, cuts off the
    // rows past it, redraws in full when the pane is resized, and a frame's height is the canvas, never the pane.
    const herdrRedraws = async () => {
      const [{ size }] = world.current("w1:p1");
      world.frame("w1:p1", fullFrame(screen.slice(0, size.rows), { width: size.cols, height: size.rows }));
      await world.settle();
    };
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    await herdrRedraws();
    expect(viewer.heard).toEqual([
      { type: "watch", pane_id: "w1:p1", streaming: true },
      { type: "output", pane_id: "w1:p1", text: "make, building" },
    ]);

    screen = [...screen, "", "", "", ""];
    await herdrRedraws();
    screen[6] = "done";
    world.texts.set("w1:p1", "make, building, done");
    await herdrRedraws();

    expect(viewer.heard.at(-1)).toEqual({ type: "output", pane_id: "w1:p1", text: "make, building, done" });
  });

  test("the last viewer leaving stops the stream only after the grace period; a viewer back within it keeps the same stream", async () => {
    const world = setup({ graceMs: 80 });
    const first = world.viewer();
    const second = world.viewer();
    world.watcher.watch(first, "w1:p1");
    world.watcher.watch(second, "w1:p1");
    await until(() => world.observations.length === 1);
    world.watcher.unwatch(first);
    world.watcher.unwatch(second);
    world.clock.advance(40);
    expect(world.observations[0].stopped).toBe(false);
    world.watcher.watch(first, "w1:p1");
    world.clock.advance(120);
    await flush();
    expect(world.observations).toHaveLength(1);
    expect(world.observations[0].stopped).toBe(false);
    world.watcher.unwatch(first, "w1:p2");
    world.clock.advance(120);
    expect(world.observations[0].stopped).toBe(false);
    world.watcher.unwatch(first, "w1:p1");
    world.clock.advance(79);
    expect(world.observations[0].stopped).toBe(false);
    world.clock.advance(1);
    expect(world.observations[0].stopped).toBe(true);
    expect(world.watcher.watched()).toEqual([]);
    world.watcher.watch(second, "w1:p1");
    await until(() => world.observations.length === 2);
  });

  test("a viewer watches one pane at a time: moving to another leaves the first, which stops after the grace period", async () => {
    const world = setup({ graceMs: 30 });
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.watcher.watch(viewer, "w1:p2");
    await until(() => world.observations.length === 2);
    world.clock.advance(29);
    expect(world.observations[0].stopped).toBe(false);
    world.clock.advance(1);
    expect(world.observations[0].stopped).toBe(true);
    expect(world.watcher.watched()).toEqual(["w1:p2"]);
    world.frame("w1:p2", fullFrame(SCREEN));
    await world.settle();
    expect(viewer.heard.map((event) => event.pane_id)).toEqual(["w1:p2", "w1:p2"]);
  });

  test("a stream that fails tells the viewers to poll, and opens again with back-off; streaming resumes with the text", async () => {
    const world = setup({ retryMs: { first: 30, max: 60 } });
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    viewer.heard.length = 0;

    const failedAt = world.clock.timers.now();
    world.observations[0].handlers.end(new HerdrError("herdr_failed", "herdr exited with status 1"));
    expect(viewer.heard).toEqual([{ type: "watch", pane_id: "w1:p1", streaming: false }]);
    world.clock.advance(30);
    await flush();
    expect(world.observations).toHaveLength(2);
    world.observations[1].handlers.end(new HerdrError("herdr_failed", "again"));
    world.clock.advance(60);
    await flush();
    expect(world.observations).toHaveLength(3);
    world.observations[2].handlers.end(new HerdrError("herdr_failed", "again"));
    world.clock.advance(59);
    await flush();
    expect(world.observations).toHaveLength(3);
    world.clock.advance(1);
    await flush();
    expect(world.observations).toHaveLength(4);
    const gaps = [1, 2, 3].map((index) => world.observations[index].at - (index === 1 ? failedAt : world.observations[index - 1].at));
    expect(gaps).toEqual([30, 60, 60]);
    world.observations[0].handlers.end(new HerdrError("herdr_failed", "late"));
    expect(viewer.heard).toEqual([{ type: "watch", pane_id: "w1:p1", streaming: false }]);

    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    expect(viewer.heard).toEqual([
      { type: "watch", pane_id: "w1:p1", streaming: false },
      { type: "watch", pane_id: "w1:p1", streaming: true },
      { type: "output", pane_id: "w1:p1", text: "text of w1:p1" },
    ]);
  });

  test("a pane that can't be looked up counts as a failed stream and is retried", async () => {
    const world = setup({ retryMs: { first: 20, max: 20 } });
    world.failPane(new HerdrError("pane_not_found", "pane w1:p1 not found"));
    world.watcher.watch(world.viewer(), "w1:p1");
    for (let tries = 0; tries < 4; tries++) {
      await flush();
      world.clock.advance(20);
    }
    await flush();
    expect(world.observations).toEqual([]);
    world.failPane(null);
    world.clock.advance(20);
    await flush();
    expect(world.observations).toHaveLength(1);
  });

  test("a read that fails is like a failed poll: the viewers poll (and show its error); the next change reads again and streams", async () => {
    const world = setup();
    const viewer = world.viewer();
    world.watcher.watch(viewer, "w1:p1");
    await until(() => world.observations.length === 1);
    world.frame("w1:p1", fullFrame(SCREEN));
    await world.settle();
    viewer.heard.length = 0;
    world.failReads(new HerdrError("server_unreachable", "down"));
    world.frame("w1:p1", partialFrame([[3, 1, "x"]]));
    await world.settle();
    expect(viewer.heard).toEqual([{ type: "watch", pane_id: "w1:p1", streaming: false }]);
    world.failReads(null);
    world.frame("w1:p1", partialFrame([[3, 1, "y"]]));
    await world.settle();
    expect(viewer.heard).toEqual([
      { type: "watch", pane_id: "w1:p1", streaming: false },
      { type: "watch", pane_id: "w1:p1", streaming: true },
      { type: "output", pane_id: "w1:p1", text: "text of w1:p1" },
    ]);
  });

  test("stop ends every stream", async () => {
    const world = setup();
    world.watcher.watch(world.viewer(), "w1:p1");
    world.watcher.watch(world.viewer(), "w1:p2");
    await until(() => world.observations.length === 2);
    world.watcher.stop();
    expect(world.observations.map((observation) => observation.stopped)).toEqual([true, true]);
    expect(world.watcher.watched()).toEqual([]);
  });
});
