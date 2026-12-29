# Changelog

What changed in each version of hermux, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html): a minor version adds something, a patch version fixes something.

## [1.3.3] - 2026-12-29

After updating, restart the server, so it can send the lighter live updates.

### Fixed

- An open agent uses far less data. The live screen is now sent compressed: a typical busy screen takes under a tenth of the data it did. Very large, colourful screens save less.
- New output shows a little sooner. The first change after a quiet moment is sent at once, and further changes follow about ten times a second.
- A phone that falls behind on a slow connection no longer has to be sent every screen it missed: where the server can tell, it sends only the newest one. On a connection too slow for the live screen, the page can still run behind.
- Opening the app again no longer downloads files that haven't changed.

## [1.3.2] - 2026-12-29

After updating, restart the server, so it can read each subagent's model.

### Fixed

- The list of an agent's subagents now shows each one's model and thinking level when the agent's terminal is less than 100 columns wide. Atomic leaves them out there, so the list had none. hermux now reads them from Atomic's saved session, without changing it. A model can take up to about 10 seconds to appear, and when hermux can't be sure which model is a subagent's, such as with two of the same name, it shows nothing.

## [1.3.1] - 2026-12-24

After updating, restart the server, so the page can tell when its live updates have stopped.

### Fixed

- An open agent's screen no longer stays frozen when live updates stop without the connection closing, for example after a network change. Before, new output, and even a message you had just sent, could stay hidden until you left the app and came back. Now hermux reconnects by itself after 15 seconds of silence, and also reads the open agent's screen again every 10 seconds. The home screen recovers the same way.

## [1.3.0] - 2026-12-24

After updating, restart the server, so it can read an agent's model while the agent works.

### Added

- An Atomic agent's screen shows its model and thinking level at the top right, such as "Opus 5.6 · medium", even while it works and Atomic hides them. When hermux can't be sure which model it is, it shows nothing. That can happen when you open an agent in the middle of its work, until it next writes something.
- While an agent has subagents working, waiting or paused, a line under the top bar says so, such as "2 subagents working" or "reviewer needs you". Tap it to see each one's name, task, state and time, and its model when Atomic shows it.

### Changed

- An agent's question and its answers sit on the same warm background as on the home screen.
- The top bar, the strip for a subagent on screen and the card for a subagent's question use the home screen's state shapes.

## [1.2.0] - 2026-12-23

After updating, restart the server: the new home screen needs it to show agents' questions.

### Changed

- The home screen is new. The agent that needs you fills the top with its question, and one tap opens it. Other agents that need you follow with theirs, and every other agent is one quiet line. The Inbox and Activity headings, the previews and the times are gone from it.
- "All terminals" replaces the older sessions button. It lists every agent and shell, grouped by project.
- On both of these screens each state has its own shape, not just its own shade: a speech bubble for needs you, a pulsing dot for working, a tick for finished, two bars for paused, a dash for idle and a dotted ring for unclear.
- Opening an agent grows out of its row, going back shrinks into it, and rows slide to their new places. Nothing moves if your phone is set to remove animations.
- The bell and theme buttons are now at the bottom of the home screen, and no longer on the list of all terminals.
- The installed app no longer asks Android for a fixed pale bar at the bottom of the screen, which clashed with the dark theme. Android updates installed apps in its own time, so this may not show at once.

### Fixed

- When a notification can't be prepared or sent, the server's terminal now says why.
- An agent forked from another gets its earlier messages back by itself after a failed read, without a server restart.
- A few small texts on an agent's screen are slightly bigger.

## [1.1.0] - 2026-12-22

### Added

- You can attach pictures while typing an answer to an agent's question. The paperclip now shows there too, and the pictures' paths go in after your answer, as they do in a message.

### Changed

- Short notes such as "Sent Ctrl C" now float just above the keys and go away after a few seconds. A problem, such as a message that wasn't sent, stays until the next note or until you tap it.
- The keys hide only while the on-screen keyboard is open. On a computer, or with a separate keyboard, they now stay visible while you type.

### Fixed

- The keys no longer disappear after you press Ctrl+C. The note that appeared used to push the controls up under your finger, so letting go could tap the message box, which hid the keys, or open the saved commands.
- The keys come back when you close the on-screen keyboard. Before, they could stay hidden until you tapped somewhere else.

## [1.0.4] - 2026-12-22

### Fixed

- If you leave an agent while "Back to main", opening a question or opening a subagent is still running, then come back and tap one of them again, hermux no longer presses the same key twice. It waits until the agent's screen shows the first press worked. Before, a second Enter could have chosen the highlighted answer to a question.

## [1.0.3] - 2026-12-22

### Fixed

- If you switch to another agent while "Back to main", opening a question or opening a subagent is still running, the rest of its key presses no longer go to the agent you switched to. They stop, and the same buttons work straight away on the agent you opened.
- If the screen changes while you're holding Ctrl+C, Ctrl+D, Ctrl+Z or Ctrl+\, the key is no longer sent to the terminal that opened.
- If the screen changes while your finger is down, lifting it no longer taps whatever is now under it, such as Enter on the agent that opened or a row on the list.

## [1.0.2] - 2026-12-18

### Fixed

- With Atomic 0.12.11, "Back to main" from a subagent that is still waiting its turn to start now goes all the way back to the main chat, instead of stopping on Atomic's list of agents. That subagent's latest line on the home screen no longer shows the list's rows or Atomic's "Transcript unavailable" placeholder.

## [1.0.1] - 2026-12-18

### Fixed

- A long file path that an agent's pane wraps onto a second row now shows whole in that agent's latest line on the home screen and in its notifications, instead of with a space where it wrapped.

## [1.0.0] - 2026-12-16

The first numbered version. hermux worked before this, without version numbers; if you installed an earlier copy, updating brings you to this one. It's what hermux does today:

### Added

- A phone web app for watching and steering coding agents that run in Herdr panes. You reach it privately over Tailscale, and it installs to your home screen.
- An Inbox of agents waiting on a question or an approval, and of agents that finished since you last opened them. Below it, Activity: working agents first, then the others.
- A Reader that shows an agent's screen as readable text, with its earlier messages as you scroll up.
- Answering questions by tapping an answer, including pick-several questions, sets of questions, and questions from an agent's subagents.
- A message box for your own instructions, keys such as Esc, Tab, arrows, Enter and a held Ctrl+C, keys of your own, and one-tap saved commands.
- Sending pictures from the phone's camera or gallery, up to 10 in one message. They're saved on the computer and their paths go into your message.
- Opening pictures and getting files from the computer when their paths appear in an agent's output, limited to your home folder and `/tmp`.
- Optional push notifications when an agent needs you or finishes.
- A switcher for every terminal in a Herdr workspace.
- Live updates from Herdr, falling back to polling when the stream drops, and an app that opens at once from the phone's cache.
- Light and dark themes.
- A server that listens only on `127.0.0.1`, is reached only through `tailscale serve`, and lets in only the Tailscale login you set in `.env.local`.
