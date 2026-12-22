# Changelog

What changed in each version of hermux, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html): a minor version adds something, a patch version fixes something.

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
