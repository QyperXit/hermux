// Atomic 0.12.11 draws the usage line of the helper on screen, and a queued helper has none yet. From the D59
// survey, 2026-12-18 (Atomic 0.12.11, 88 columns): two scribes launched with concurrency 1. Each screen is
// `herdr agent read --source recent-unwrapped --lines 200 --format ansi`, cut to its last rows; the folder is
// made up, same length.

// The queued scribe's own screen, opened from the agent panel: Atomic's placeholder for a chat with nothing
// in it yet, an empty row where the usage line would be, and "no-model" in the footer.
export const QUEUED_HELPER_SCREEN = [
  "\u001b[0m\u001b[38;5;240mTranscript unavailable\u001b[0m\r",
  "\r",
  "\u001b[0m\u001b[38;2;0;255;255m────────────────────────── \u001b[0m\u001b[38;5;242mscribe · Run the shell command: sleep 5; echo two · running\u001b[0m\u001b[38;2;0;255;255m ─\u001b[0m\r",
  "❯ \u001b[0m\u001b[7m \u001b[0m\u001b[38;5;242mMessage @scribe…\u001b[0m                                                                     \r",
  "\u001b[0m\u001b[38;2;0;255;255m────────────────────────────────────────────────────────────────────────────────────────\u001b[0m\r",
  "\u001b[0m\u001b[38;5;240mno-model\u001b[0m \u001b[0m\u001b[38;5;240m•\u001b[0m \u001b[0m\u001b[38;5;242m~/projects/canal/lock-12\u001b[0m\u001b[38;5;240m · \u001b[0m\u001b[38;5;242m← main chat\u001b[0m\u001b[38;5;240m · \u001b[0m\u001b[38;5;242m↓ 2 agents\u001b[0m\u001b[38;5;240m · \u001b[0m\u001b[38;5;242m? keys\u001b[0m\r",
  "\r",
  "  \u001b[0m\u001b[38;5;242m◯\u001b[0m \u001b[0m\u001b[38;5;242mmain  \u001b[0m                                                                              \r",
  "  \u001b[0m\u001b[38;5;242m◯\u001b[0m \u001b[0m\u001b[38;5;242mscribe\u001b[0m  \u001b[0m\u001b[38;5;242mRun the shell command: sleep 100; echo one\u001b[0m                \u001b[0m\u001b[38;5;242m5s · ↓ 6.3k tokens\u001b[0m\r",
  "  \u001b[0m\u001b[1m\u001b[38;5;240m○\u001b[0m \u001b[0m\u001b[1mscribe\u001b[0m  \u001b[0m\u001b[1mRun the shell command: sleep 5; echo two\u001b[0m                              \u001b[0m\u001b[1mqueued\u001b[0m",
].join("\n");

// The same screen after one ↓ (the first send of Back to main): the agent panel focused in the prompt box's
// place, under that empty row.
export const QUEUED_HELPER_PANEL_SCREEN = [
  "\u001b[0m\u001b[38;5;240mTranscript unavailable\u001b[0m\r",
  "\r",
  "  \u001b[0m\u001b[38;5;242m◯\u001b[0m \u001b[0m\u001b[38;5;242mmain   \u001b[0m                                                                             \r",
  "  \u001b[0m\u001b[38;5;242m◯\u001b[0m \u001b[0m\u001b[38;5;242mscribe \u001b[0m  \u001b[0m\u001b[38;5;242mRun the shell command: sleep 100; echo one\u001b[0m              \u001b[0m\u001b[38;5;242m13s · ↓ 6.5k tokens\u001b[0m\r",
  "    \u001b[0m\u001b[38;2;255;102;0m⧗\u001b[0m \u001b[0m\u001b[38;5;242mshell\u001b[0m  \u001b[0m\u001b[38;5;242msleep 100; echo one\u001b[0m                                                     \u001b[0m\u001b[38;5;242m12s\u001b[0m\r",
  "\u001b[0m\u001b[1m\u001b[38;2;255;102;0m∀ \u001b[0m\u001b[1m\u001b[38;5;240m○\u001b[0m \u001b[0m\u001b[1mscribe \u001b[0m  \u001b[0m\u001b[1mRun the shell command: sleep 5; echo two\u001b[0m                             \u001b[0m\u001b[1mqueued\u001b[0m\r",
  "\u001b[0m\u001b[38;5;240m  ↑↓ select · enter/→ to open · x stop · esc/← back to prompt · ? keys\u001b[0m\r",
  "\u001b[0m\u001b[38;5;240mno-model\u001b[0m \u001b[0m\u001b[38;5;240m•\u001b[0m \u001b[0m\u001b[38;5;242m~/projects/canal/lock-12\u001b[0m",
].join("\n");
