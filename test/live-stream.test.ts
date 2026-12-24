import { expect, test } from "bun:test";
import { EVENTS_PATH, createLiveStream } from "../web/live.js";
import { CLOSED, CONNECTING, FakeSource } from "./support/event-source";
import { fakeClock } from "./support/fake-clock";

function setup(reopenMs = 20) {
  const clock = fakeClock();
  const sources: FakeSource[] = [];
  const health: boolean[] = [];
  const events: [string, unknown][] = [];
  const names: (string | null)[] = [];
  const stream = createLiveStream({
    open: (path) => {
      const source = new FakeSource(path);
      sources.push(source);
      return source;
    },
    onHealth: (healthy) => health.push(healthy),
    onEvent: (type, data) => events.push([type, data]),
    onStream: (id) => names.push(id),
    reopenMs,
    timers: clock.timers,
  });
  return { stream, clock, sources, health, events, names, last: () => sources[sources.length - 1] };
}

test("the stream is healthy only once the server says herdr's events reach it; until then the page polls", () => {
  const { stream, sources, health } = setup();
  stream.start();
  expect(sources.map((source) => source.path)).toEqual([EVENTS_PATH]);
  expect(stream.isHealthy()).toBe(false);
  sources[0].fire("live", { live: true });
  expect(stream.isHealthy()).toBe(true);
  sources[0].fire("live", { live: false });
  sources[0].fire("live", { live: true });
  expect(health).toEqual([true, false, true]);
  stream.start();
  expect(sources).toHaveLength(1);
});

test("changes and output activity are handed to the page", () => {
  const { stream, last, events } = setup();
  stream.start();
  last().fire("live", { live: true });
  last().fire("change", { changed: [{ pane_id: "w1:p1", agent_status: "blocked" }], refetch: true });
  last().fire("output", { pane_id: "w1:p1" });
  last().fire("change", { refetch: true });
  expect(events).toEqual([
    ["change", { changed: [{ pane_id: "w1:p1", agent_status: "blocked" }], refetch: true }],
    ["output", { pane_id: "w1:p1" }],
    ["change", { refetch: true }],
  ]);
});

test("live output: the stream's name is handed over, and taken back when it errors or closes; output and watch events reach the page", () => {
  const { stream, last, events, names } = setup();
  stream.start();
  last().fire("stream", { id: "first" });
  last().fire("watch", { pane_id: "w1:p1", streaming: true });
  last().fire("output", { pane_id: "w1:p1", text: "screen" });
  expect(events).toEqual([
    ["watch", { pane_id: "w1:p1", streaming: true }],
    ["output", { pane_id: "w1:p1", text: "screen" }],
  ]);
  last().fail(CONNECTING);
  last().fire("stream", { id: "second" });
  last().fire("stream", { id: 7 });
  stream.stop();
  expect(names).toEqual(["first", null, "second", null]);
  stream.stop();
  expect(names).toHaveLength(4);
});

test("a stream error falls back to polling at once; the browser's own reconnect brings the stream back", () => {
  const { stream, sources, health } = setup();
  stream.start();
  sources[0].fire("live", { live: true });
  sources[0].fail(CONNECTING);
  expect(stream.isHealthy()).toBe(false);
  expect(sources).toHaveLength(1);
  sources[0].fire("live", { live: true });
  expect(health).toEqual([true, false, true]);
});

test("a stream the browser gave up on is opened again after a pause, and streams again when it answers", () => {
  const { stream, clock, sources, health } = setup(20);
  stream.start();
  sources[0].fire("live", { live: true });
  sources[0].fail(CLOSED);
  expect(health).toEqual([true, false]);
  expect(sources).toHaveLength(1);
  clock.advance(60);
  expect(sources).toHaveLength(2);
  sources[1].fail(CLOSED);
  clock.advance(60);
  expect(sources).toHaveLength(3);
  sources[2].fire("live", { live: true });
  expect(health).toEqual([true, false, true]);
  sources[0].fire("live", { live: false });
  expect(stream.isHealthy()).toBe(true);
  expect(health).toEqual([true, false, true]);
});

test("a hidden page closes the stream (and polls nothing while hidden); shown again it opens a new one", () => {
  const { stream, clock, sources, health } = setup(20);
  stream.start();
  sources[0].fire("live", { live: true });
  stream.stop();
  expect(sources[0].closed).toBe(true);
  expect(health).toEqual([true, false]);
  stream.start();
  expect(sources).toHaveLength(2);
  sources[1].fire("live", { live: true });
  expect(health).toEqual([true, false, true]);
  sources[1].fail(CLOSED);
  stream.stop();
  clock.advance(60);
  expect(sources).toHaveLength(2);
});

test("a stream whose signal stops for 15 s is closed and a new one opened at once; one that only signals stays, and the closed one is no longer heard", () => {
  const { stream, clock, sources, health, events, names } = setup();
  const open = () => sources.filter((source) => !source.closed).length;
  stream.start();
  sources[0].fire("stream", { id: "first" });
  sources[0].fire("heartbeat", {});
  sources[0].fire("live", { live: true });
  for (let signals = 0; signals < 60; signals++) {
    clock.advance(5_000);
    sources[0].fire("heartbeat", {});
  }
  expect([sources.length, health]).toEqual([1, [true]]);
  clock.advance(10_000);
  stream.start();
  clock.advance(4_999);
  expect([sources.length, health]).toEqual([1, [true]]);
  clock.advance(1);
  expect(sources.map((source) => source.closed)).toEqual([true, false]);
  expect([health, names]).toEqual([[true, false], ["first", null]]);

  sources[1].fire("heartbeat", {});
  clock.advance(10_000);
  for (const [type, data] of [["heartbeat", {}], ["stream", { id: "late" }], ["live", { live: true }], ["output", { pane_id: "w1:p1", text: "late" }]] as const) sources[0].fire(type, data);
  sources[0].fail(CLOSED);
  expect([health, names, events]).toEqual([[true, false], ["first", null], []]);
  clock.advance(5_000);
  expect([sources.length, open()]).toEqual([3, 1]);
  sources[2].fire("heartbeat", {});
  sources[2].fire("live", { live: true });
  expect(health).toEqual([true, false, true]);
  clock.advance(15_000);
  expect([health, sources.length, open()]).toEqual([[true, false, true, false], 4, 1]);
});

test("a server that sends no signal is never taken for silent, also when it answers a reconnect of a stream that had one", () => {
  const { stream, clock, sources, health } = setup();
  stream.start();
  sources[0].fire("live", { live: true });
  clock.advance(600_000);
  expect([sources.length, health]).toEqual([1, [true]]);
  sources[0].fire("heartbeat", {});
  sources[0].fail(CONNECTING);
  sources[0].fire("live", { live: true });
  clock.advance(600_000);
  expect([sources.length, health]).toEqual([1, [true, false, true]]);
});

test("a connection that never answers is given up for a new one after 15 s, the browser's own reconnect too", () => {
  const { stream, clock, sources } = setup();
  stream.start();
  clock.advance(15_000);
  expect(sources.map((source) => source.closed)).toEqual([true, false]);
  sources[1].fire("live", { live: true });
  clock.advance(60_000);
  sources[1].fail(CONNECTING);
  clock.advance(14_999);
  expect(sources).toHaveLength(2);
  clock.advance(1);
  expect(sources.map((source) => source.closed)).toEqual([true, true, false]);
});

test("a hidden page's silence is not counted, nor carried over to the stream opened when it is shown again", () => {
  const { stream, clock, sources, health } = setup();
  stream.start();
  sources[0].fire("heartbeat", {});
  clock.advance(10_000);
  stream.stop();
  clock.advance(60_000);
  expect(sources).toHaveLength(1);
  stream.start();
  sources[1].fire("heartbeat", {});
  sources[1].fire("live", { live: true });
  clock.advance(10_000);
  stream.stop();
  stream.start();
  sources[2].fire("heartbeat", {});
  sources[2].fire("live", { live: true });
  clock.advance(14_999);
  expect([sources.map((source) => source.closed), health]).toEqual([[true, true, false], [true, false, true]]);
});
