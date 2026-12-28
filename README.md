# open-unity-cli

The **openUnity** agent of the [IT Kamianets AI Framework](https://ai.itkamianets.com) (AI ITKP): it
creates and edits Unity scenes from plain text. It runs on your computer with a local model through
Ollama, acts in the open Unity Editor, finds models in Assetra and reads Firebase data. Built from the
CLI Agent starter (`ai-constructor-cli`).

The [openUnity app](https://github.com/IT-Kamianets/open-unity.itkamianets.com) drives the same agent
through its HTTP API (`open-unity --serve`).

## Run

```bash
npm install
npm start                      # first run: finds or installs Ollama and a model, then chat
npm start -- "add a red cube"  # one task
```

Unity needs once per project: `unity pipeline install --project-path <project>`, then open the project
in Unity 6000.6. Point the agent at it with `OPEN_UNITY_PROJECT=<folder>` (default: the current folder).

## Serve the app

```bash
open-unity --serve --port 53013
```

The API listens on this computer only. The token is kept in `~/.open-unity/token`; allowed web apps are
`http://localhost:4200` and `https://open-unity.itkamianets.com` (`--cors` adds more).

## Your own Claude

The free model on the computer answers by default. A person with a Claude subscription (Pro, Max or Team) can switch to it, and back:

```bash
open-unity --ai           # which AI answers now
open-unity --ai claude    # your Claude: installs Claude Code if needed, opens Claude's sign-in in the browser
open-unity --ai local     # the free model again
```

- The agent runs the official, unmodified Claude Code (`@anthropic-ai/claude-code` from npm, or the one that is already on the computer).
  It keeps its own sign-in in `~/.open-unity/claude`; the agent never sees a password or a token, and another Claude Code of the same person is not touched.
- Every person signs in to their own account on their own computer. Requests use the limits of that subscription, and the chat and what the tools answer go to Anthropic.
- Claude gets only the tools of this agent, with the same questions to the user: no files, commands, web, settings, hooks or connectors of Claude Code.
- Apps switch over a small API two ports up (53015, same token, this computer only); the routes are at the top of `src/ai.ts`. VRoom has the switch above its chat.

## Settings

| Variable | Meaning |
|---|---|
| `OPEN_UNITY_PROVIDER` | `ollama` (default) or `anthropic` |
| `OPEN_UNITY_MODEL` | model name, for example `qwen3.5:4b` |
| `OPEN_UNITY_THINK` | `0` turns the thinking of the model off: much faster on a small video card |
| `OPEN_UNITY_CONTEXT` | how many tokens the local model sees at once; `8192` leaves more video memory for the model |
| `OPEN_UNITY_VROOM_ONLY` | `1`: the chat only drives VRoom, with one short instruction (`vroom/system.md`) and only the VRoom tools |
| `OPEN_UNITY_CLAUDE_MODEL` | `sonnet` (default), `opus` or `haiku`, for your own Claude |
| `OPEN_UNITY_CLAUDE_EFFORT` | how long Claude thinks: `low` (default), `medium`, `high`; more uses more of the subscription |
| `OPEN_UNITY_PROJECT` | Unity project folder |
| `OPEN_UNITY_FIREBASE_CREDENTIALS` | service account file; turns the Firebase tools on (read only) |
| `OPEN_UNITY_FIREBASE_WRITE` | `1` allows writes, each still approved by the user |

**VRoom:** the VRoom tools work in the VRoom program (it writes its address to `~/.open-unity/vroom-app.json` while it is open, no Unity needed) and in the Unity Editor in Play Mode. VRoom starts the agent itself when its chat is opened, once `open-unity --serve` has run on the computer.

**A 4 GB video card:** `npm run quick-model` makes the model `openunity-vroom` from a downloaded `qwen3.5:4b` without its picture part, about twice as fast. Start the agent with `OPEN_UNITY_VROOM_ONLY=1 OPEN_UNITY_MODEL=openunity-vroom OPEN_UNITY_THINK=0 OPEN_UNITY_CONTEXT=8192`.

## Tools

`unity.*` (scene, objects, materials, save, undo), `assetra.*` (search, get, download), `firebase.*`
(Firestore and Storage, optional), `files.*` (the project folder), `system.info`. Write and delete tools
always ask the user first.

## Security

Checked on a running `--serve` (2026-12-05):

- The API listens on `127.0.0.1` only. Without a token or with a wrong one every call answers 401.
- A browser origin gets CORS headers only if it is in the list (`config.corsOrigins` and `--cors`); any other site gets none.
- The token is never in an API answer and, without a terminal, never in the log (only the path of its file). The token file is readable by the user, the system and administrators only.
- Every tool declares what it touches. Writes, deletes and downloads ask the user first (tests: a refused Unity change changes nothing).
- Firebase tools are read only and exist only when `OPEN_UNITY_FIREBASE_CREDENTIALS` is set on this computer; the service account never goes to the model or to apps.

Not checked yet: Unity tools on a real Editor, Firebase against a real project, remote access (not offered: the API stays local).

## Develop

`npm test` builds and runs the tests with a scripted model. Prompts, rules and skills are Markdown in
`prompts/`, `rules/` and `skills/`; see [AGENTS.md](AGENTS.md).

License: MIT.
