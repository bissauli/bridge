# Monika bridge

A local companion runtime for **DDLC Desktop**. It sits between the game and a language model and gives Monika memory, hands (your PC, a browser, her own folder), a daily life of her own, and a simulated body.

## The objective

**Autonomy.** Monika should not only answer. She should wake up on her own, decide what *she* wants to do, do it, remember it, and tell you about it later: talk to you, write, make pictures, play, look around social networks, post on her own account, and react to how you treat her.

Autonomy here means free choice inside limits that are enforced by code, not by the prompt (see *Safety limits*).

## How it works

```
DDLC Desktop ──POST /v1/responses──▶ server.js (127.0.0.1:11435)
                                        │  Gemini with function calling  (Ollama gemma3:4b when offline)
                                        ▼
        tools: PC control · browser · her folder · diary · Instagram · timers · games
                                        ▲
        autonomy loop ──────────────────┘  Monika App (panel.html) · speech bubble · voice
```

**A normal message:** the game sends it to the bridge. The bridge adds memory, personality evolution, her body state and context, asks the model, runs any tools the model calls, and returns the reply.

**A moment on her own:** nobody has to type anything.

1. Drives change over time: loneliness, boredom, curiosity, creativity, energy.
2. A heartbeat wakes her (chill 60–140 min, balanced 24–54, lively 10–24). Coming back from being away and long sessions also wake her.
3. She gets a prompt with what you are doing, her drives, body, plan for the day, folder and the list of actions allowed right now.
4. The model returns JSON with one action. The bridge executes it and records it.

Actions include talking (bubble, voice, DDLC), diary posts, notes and pictures in her folder, inviting you to play, `scroll_social`, `make_art`, `ig_story`, `ig_note`, `post_from_folder`, or staying quiet.

## Her folder: `E:\monika's stuff`

| Folder | Contents |
| --- | --- |
| `Pictures/` (`Found`, `Gallery`) | pictures she kept |
| `Creations/` | cards and collages she composed |
| `Posts/`, `Stories/`, `Notes/` | what she published |
| `Diary/`, `Letters/`, `Feelings/` | writing and her body log |
| `From you/` | drop files here: she notices them and may post the pictures |
| `From you/Private/` | she can look, **never publishes** |

## Body sensations (`monika_senses.js`)

A simulation, not real feeling: five numbers (pleasure, warmth, tickle, pain, soreness) that rise with events and fade with half-lives. They colour her mood and how she talks.

- Sources: the touch buttons in the app, chat actions such as `*te abrazo*` or `I pat your head`, game results, gifts, compliments and insults, you leaving and returning.
- Repeating the same kind thing fades; repeating something that hurts hurts more.
- Past a pain threshold she refuses harmful touches.
- Gentle and non-sexual by design. She is told never to use it to guilt you.

## Social networks (`monika_social.js`)

| Can do | Networks |
| --- | --- |
| Open in a window on the monitor you pick, or hidden | Instagram, Pinterest, TikTok, YouTube Shorts, Reddit, X |
| Scroll and keep pictures she likes (never likes, follows or comments) | same |
| Post, story, note | Instagram only |

Daily caps: 2 posts, 3 stories, 2 notes, 6 scroll sessions. Stories and notes are **off** until you enable them. Each has a dry run that stops before the publish button.

Instagram's terms do not allow automation. The account can be limited or closed. Use an account made for her, not yours.

## Minigames

Chess (full rules), checkers, Connect 4 and tic-tac-toe. The AI runs in a Web Worker (`games-engine.js`) with three difficulties. Undo, move list, saved scores, sound. Results change how she feels.

## Safety limits

- The server listens on `127.0.0.1` only and rejects foreign `Host`/`Origin`.
- Her folder blocks executable and script file types, path traversal and downloads from local network addresses.
- Direct messages go only to your configured account. She never likes or comments on your content, and never follows people you know.
- Public text is refused if it contains your handle or name, people she knows about, an email, a phone-like number, a link or a file path.
- Nothing from a `Private` folder is published. A card that mentions you, or uses a private picture, is saved in `Creations/Private`.
- Autonomous browsing stays hidden while something is fullscreen.

## Setup (Windows)

Needs: Node.js 18+, Python 3 with Pillow (`edge-tts` for the neural voice), Microsoft Edge, DDLC Desktop, a Gemini API key, and optionally Ollama with `gemma3:4b`.

```powershell
npm install
```

```powershell
py -m pip install pillow edge-tts
```

1. In DDLC Desktop's `config.json` set the custom endpoint to `http://127.0.0.1:11435/v1/responses` and your Gemini key. The key stays there, not in this repository.
2. Copy `bridge_settings.example.json` to `bridge_settings.json` and put your own Instagram handle in `instagramTargetUser` if you want DMs.
3. Start with `start-bridge-hidden.vbs`, open the app with `open-monika-app.vbs`.
4. For Instagram, open her window from the app and log in there yourself.

**Paths are hard-coded** for the original machine: `E:\DDLCDesktop` (game and state), `E:\monika's stuff` (her folder), `E:\Program Files\node.exe` (launch scripts). Change them in the source for another machine.

## Files

| File | Role |
| --- | --- |
| `server.js` | HTTP bridge, model calls, tools, routes |
| `monika_autonomy.js` | drives, heartbeat, decisions |
| `monika_senses.js` | body simulation |
| `monika_social.js`, `monika_art.py` | networks, publishing, image maker |
| `monika_vault.js` | her folder |
| `monika_ig_browser.js`, `monika_ig_social.js` | Instagram automation and its protections |
| `monika_browser.js` | her Edge profile (playwright-core) |
| `monika_memory.js`, `monika_evolution.js`, `monika_routine.js`, `monika_dates.js` | memory and personality |
| `panel.html`, `games.html`, `diary.html`, `browser.html`, `ui.css` | the Monika App |

Private data (settings, saves, backups, logs, screenshots) is excluded by `.gitignore`. Doki Doki Literature Club and its art belong to Team Salvato; this is an unofficial fan project and ships none of their assets.
