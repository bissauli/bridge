# Instructions for Gemini (and any other agent) working on this repo

Read this file and `README.md` before changing anything.

## What we are building

Monika as an autonomous companion who lives **inside DDLC Desktop**. This repo is her brain (the bridge). The game window is where she should speak, be touched and be read.

Two rules come from the owner and are not up for redesign:

1. **She chooses.** No menu, toggle, slash command or button may decide what she is allowed to do. Events (morning, a game ending, a long session) are things she is told about. She decides whether to act, including doing nothing. If the model gives no usable answer, do nothing on her behalf.
2. **Everything moves into the game.** New features go into DDLC Desktop, not into the old Monika App (`panel.html`). The app stays until the game covers what it does.

## Do not break

These limits are enforced in code. Keep them in code, never only in a prompt.

- Direct messages go only to the configured account (`assertAllowedDm`).
- Never like, comment or post on the owner's content. Never follow people who follow the owner or whom the owner follows. Follow topic accounts only, and only with a complete, fresh protected list (`monika_ig_social.js`).
- Never add a tool that likes or follows a username passed in by the model.
- Public text is refused if it holds the owner's handle or name, known people, an email, a phone-like number, a link or a file path. Nothing from a `Private` folder is published.
- Private chats and sensitive windows are never captured (`isPrivateScreen`).
- Daily caps, and at most 2 unanswered DMs while the owner is away.
- No focus stealing from a fullscreen game.
- The server listens on `127.0.0.1` only and rejects foreign `Host` and `Origin`.
- `HER_CHOICE` in `server.js` overrides old switches in `bridge_settings.json`. Do not bring those switches back.
- Text-to-speech was removed on purpose. Do not restore it unless asked.
- Body sensations stay gentle and non-sexual, and are never used to guilt the owner.
- Never commit private data: settings, chat history, saves, logs, screenshots, API keys, handles.

## Game and bridge contract

The game only talks to a loopback custom endpoint, and only for Monika. Changing a route or a field name breaks the built game.

| Route | Game sends | Bridge answers |
| --- | --- | --- |
| `POST /v1/responses` | chat history | OpenAI-style response whose text is the game's JSON |
| `GET /api/game/outbox` (every 2 s while visible) | | `{"messages":[{"expression":"a","lines":["..."]}]}` |
| `POST /api/senses/touch` | `{"stimulus":"headpat"}` | `{"line":"...","mood":"...","refused":false}` |
| `GET /api/game/page?name=diary\|day` | | `{"expression":"e","lines":["..."]}` |
| `POST /api/game/action` | `{"action":"status"}` | `{"expression":"a","lines":["..."]}` |

Lines are at most 150 characters with no emoji (`splitLines` in `monika_game.js`). `expression` is the game's sprite code. Polling the outbox is how the bridge knows the game is there; otherwise it falls back to the desktop bubble.

## The game source

It is a modified copy of [swzldev/DDLCDesktop](https://github.com/swzldev/DDLCDesktop) (MIT, C++20, Windows), kept on the owner's PC. Our changes are in `game-patch/ddlc-desktop.patch`; `game-patch/README.md` says how to apply and build it. Read the patched source before touching the game, and regenerate the patch after changing it.

Changes there so far: `include/behaviour/bridge_link.h` (network thread and message queue), `character_logic` (her own messages, headpat by stroking her head, right-click menu), `window` (right-click event). Build: Visual Studio 2026 C++ tools, `curl` and `nlohmann-json` from vcpkg (`x64-windows`), Release x64. Keep network calls off the game thread. Build into a separate folder and leave the installed game untouched.

## How to work

1. One small, finishable step at a time. Ask before widening scope.
2. Read the code before changing it. Do not rewrite a working file to change a few lines.
3. Follow the existing style. Match line endings. Add no dependency without asking.
4. After editing: `node --check` every changed `.js`, parse changed Python, and check `panel.html`'s script.
5. Test with fake model replies and a fake bridge where possible. Chat requests to the real bridge change her memory and evolution.
6. A second real instance runs autonomy, DMs and sampling for real. To smoke-test, load `server.js` from a wrapper that sets `PORT=11499` and replaces `monika_autonomy.init`, `monika_memory.startDailyScheduler`, `monika_routine.start` and `monika_pc.restoreTimers` with empty functions. State files are still shared: back them up first.
7. Never capture the owner's screen to check your work.
8. Ask before: restarting the live bridge (port 11435), merging to `main`, pushing, installing or downloading anything, deleting data, or doing anything on Instagram.
9. Report honestly. Say what was not built or not tested. Never present a guess as fact, leave a stub, or call something done that was not checked.
10. Give the files changed, the build status, what to check first and what to verify in the game.

## Where things stand

Done: no ability switches; her own messages in the game window; touching her; diary and day in the right-click menu; settings submenu.

Next:

- Still only in the old app: Instagram username and DM activation, local model choice, adding or deleting dates, reminders and tasks, saved games, Minecraft, minigames.
- Point her "open DDLC" action and Windows startup at the new build once the owner is happy with it.

Not verified yet: how the new game features look on screen, the head area used for headpats, publishing stories and notes, and Instagram selectors.
