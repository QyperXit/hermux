export function fakeClock() {
  let now = 1_000_000;
  let nextId = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  let frames: (() => void)[] = [];
  return {
    timers: {
      setTimeout: (run: () => void, ms: number) => {
        pending.set(nextId, { at: now + ms, run });
        return nextId++;
      },
      clearTimeout: (id: number) => void pending.delete(id),
      now: () => now,
      requestAnimationFrame: (run: () => void) => void frames.push(run),
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...pending].filter(([, timer]) => timer.at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = end;
      const ready = frames;
      frames = [];
      for (const run of ready) run();
    },
  };
}
