# hermux

hermux is a phone web app for watching and steering coding agents that run in [Herdr](https://herdr.dev) panes. You reach it privately over [Tailscale](https://tailscale.com). It shows which agents need you and what they did, and lets you answer them or send new instructions from a normal text box. You don't need a terminal app on your phone.

It installs to your home screen as "Agents".

| | | |
|:---:|:---:|:---:|
| <img src="docs/screenshots/home.png" alt="Home: the agent that needs you fills the top with its question, then the other agents, one quiet line each" width="240"> | <img src="docs/screenshots/question.png" alt="An agent asking a question, shown as answers to tap" width="240"> | <img src="docs/screenshots/attach.png" alt="The clip menu: take a photo or choose pictures, with a row of attached pictures running off the screen's edge" width="240"> |
| **Home**: who needs you, what finished, what's working | **Answer questions** by tapping an answer | **Send pictures**: camera or gallery |
| <img src="docs/screenshots/picture-paths.png" alt="An agent's screen in the Reader, with view and copy keys after picture paths" width="240"> | <img src="docs/screenshots/viewer.png" alt="A picture from the computer opened full screen, 1 of 3" width="240"> | <img src="docs/screenshots/switcher.png" alt="The switcher listing every terminal in the agent's workspace" width="240"> |
| **Reader**: picture paths get a view key | **Open computer pictures** full screen | **Switcher**: every terminal in the workspace |
| <img src="docs/screenshots/subagents.png" alt="An agent's screen with its model at the top right and the list of its two working subagents open" width="240"> | <img src="docs/screenshots/all-terminals.png" alt="All terminals: every agent and shell, grouped by project" width="240"> | <img src="docs/screenshots/dark.png" alt="Home in the dark theme" width="240"> |
| **Model and subagents**: who's working on what | **All terminals**, by project | **Dark theme** |

The screenshots use the built-in sample data.

## Features

- **Home.** The agent that needs you fills the top with its question, one tap from the answer. Below it, one line each: what finished, what's paused or working, and the last few idle agents.
- **All terminals.** Every agent and shell, grouped by project, one tap from home.
- **Reader.** An agent's screen as readable text. Scroll up to load its earlier messages. Links open in a new tab.
- **Answer questions.** An agent's question shows as big answers to tap, including pick-several questions and sets of questions. "Type something" and "Chat about this" open the message box for your own words.
- **Subagent questions.** When a subagent is waiting on you, its agent shows "Needs you" and a card opens the subagent's question in one tap; a strip names the subagent on screen and takes you back to the main chat.
- **Model and subagents at a glance.** Under an agent's state you see its model and thinking level, also while it works. While its subagents run, one line says how many are working or which one needs you; tap it for each one's task, time and model.
- **Keys.** Esc, Tab, arrows and Enter, number keys while an agent is asking, and a Ctrl+C you hold to send. You can add your own keys.
- **Saved commands.** One-tap replies you write yourself, behind the "/" button in the message bar.
- **Send pictures.** Attach screenshots, photos from your gallery or new ones from the camera, up to 10 in one message. The pictures are saved on the computer and their paths go into your message, so the agent can open them.
- **Open computer pictures.** A picture path in an agent's output gets a view key. It opens full screen, with zoom and swipe between pictures. Only pictures in your home folder or `/tmp`, outside hidden folders, can be opened.
- **Get computer files.** A file path with an extension, such as a PDF or a zip, gets a file key. It shows the file's name, size and age, and opens it in the phone's viewer, saves it to Downloads, shares it or copies its path. Files up to 100 MB in your home folder or `/tmp`, outside hidden folders.
- **Notifications.** Optional push notifications when an agent needs you or finishes, turned on from the bell.
- **Switcher.** Every terminal in a Herdr workspace, agents and plain shells, one tap apart.
- **Live updates.** Status changes and new output stream from Herdr as they happen. If the stream drops, the app polls until it's back.
- **Instant open.** The app's files are cached on the phone, so it opens before the network answers.
- **Light and dark.** Follows the phone, or pick one. Readable in sunlight.

## Requirements

- [Bun](https://bun.sh) 1.x
- [Herdr](https://herdr.dev), tested with 0.9.5, running your agents
- [Tailscale](https://tailscale.com) on the computer and the phone

## Quick start

```bash
git clone <this repository> hermux
cd hermux
bun install
echo 'AGENTS_ALLOWED_LOGIN=<you@example.com>' > .env.local
scripts/start.sh
```

Run `scripts/start.sh` inside a Herdr pane. The server won't start anywhere else, and it listens only on `127.0.0.1:8787`. Then publish it to your tailnet once, with HTTPS and without Funnel:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

Open `https://<your-machine>.<your-tailnet>.ts.net` on your phone and add it to the home screen. [docs/setup.md](docs/setup.md) has the full guide.

To try the app without real agents, open it with `?demo`.

## Updating

```bash
cd hermux
git pull
bun install
```

Then restart the server: press Ctrl+C in its Herdr pane and run `scripts/start.sh` again. Your `.env.local` stays as it is.

To hear about new versions, watch the repository's releases on GitHub (Watch, then Custom, then Releases). [CHANGELOG.md](CHANGELOG.md) says what each version changed.

## Security model

- **Tailnet only.** The server binds to `127.0.0.1`, and `tailscale serve` is the only way in, so only devices on your tailnet reach it. Don't use `tailscale funnel` with it. Funnel would put it on the public internet.
- **Login check.** Every request must carry the `Tailscale-User-Login` header that `tailscale serve` adds, and it must match `AGENTS_ALLOWED_LOGIN`. Anything else gets `403`. The server refuses to start without this setting, and nothing lets a request in without it.
- **Same-page requests only.** The app's own page must send JSON. The server refuses cross-site requests.
- **Narrow reach into Herdr.** The server runs a fixed set of Herdr commands, sends only allowed keys, and checks the pane again just before each send. It only reads Herdr's events and terminal streams.

## Development

```bash
bun run test        # the test suite
bun run typecheck   # strict type check of the server, the page and the tests
```

There's no build step. The page is plain HTML, CSS and JavaScript, served as is. `DESIGN.md` describes the design system, and `GLOSSARY.md` the words the app uses.

## Licence

[MIT](LICENSE)
