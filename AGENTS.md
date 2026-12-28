# Agent Guide: ai-constructor-cli

This is the **CLI Agent** constructor of the IT Kamianets AI Framework (AI ITKP): the starter repository
for an AI agent that people run as a command in the terminal. The same agent can also serve the
`ai-core` HTTP API, so apps on other devices can drive it.

- Constructor page: https://ai.itkamianets.com/constructors/cli
- Build an agent: https://ai.itkamianets.com/docs/build-an-agent
- All packages, as Markdown for agents: https://ai.itkamianets.com/packages.md
- Architecture: https://ai.itkamianets.com/docs/architecture
- Security: https://ai.itkamianets.com/docs/security

Status: works end to end on `ai-core` 0.4: first-run setup, chat with session and project commands,
one-shot tasks, `--serve` for apps with a kept token, sessions and projects in `~/.<name>/`, project
folders with `--workspaces`.

**All logic lives in the agent.** Everything the agent can do works in the terminal with no app; apps only
use the agent through `--serve`. Add a feature here (or in a framework package), never only in an app.

## Layout

| Path | Contents |
|---|---|
| `src/config.ts` | Every agent setting: name, version, description, environment prefix, port, CORS origins, provider, workspace tools, folders. `npm run rename` edits it. |
| `src/agent.ts` | `makeProvider()`, `buildAgent()`: tools (ai-workspace plus `src/tools.ts`), knowledge, file stores under the data folder. |
| `src/tools.ts` | The agent's own tools; `system.info` is an example of a read-only tool. |
| `src/options.ts` | Flags and environment variables (`parseOptions`), the help text. The flags are a contract (see below). |
| `src/ai.ts` | Which AI answers: the agent's own model or the person's own Claude; the choice in `<home>/ai.json` and the API for apps (port + 2). |
| `src/claude-code.ts` | The person's own Claude through the official Claude Code: install, sign-in, one run per request, the agent's tools over MCP. |
| `src/token.ts` | `loadToken`: the API token from the environment or `<home>/token` (owner-only file). |
| `src/cli.ts` | The command: chat, one task, `--serve`, lists, setup, new token. |
| `scripts/rename.mjs` | `npm run rename -- <name> ["description"]`. |
| `prompts/` | The system prompt and other prompts, as Markdown with a header. |
| `rules/` | Rules of the agent's domain, one Markdown file each. |
| `skills/<name>/SKILL.md` | One folder per skill, with any files it needs. |
| `test/` | `knowledge.test.js` (Markdown headers), `agent.test.js` (scripted model), `options.test.js` (flags, token), `cli.test.js` (the real command and `--serve`), `ai.test.js` and `claude-code.test.js` (with `fake-claude.mjs` in place of Claude Code). |

Every Markdown file in `prompts/`, `rules/` and `skills/` starts with a header:

```markdown
---
name: scope
description: When this applies, in one line.
---
```

## When you start a new agent from this starter

1. `npm run rename -- <agent> "what it does"`: the command, package (`<agent>-cli`), environment prefix and
   the starter's words in its files. Then set `version`, `port` (a free one, so several agents can run on one
   computer) and `corsOrigins` in `src/config.ts`.
2. Write the system prompt in `prompts/system.md`, then the rules and skills of your domain. Keep them
   about your domain: generic behavior, such as asking before a destructive action, comes from `ai-core`.
   Start with a few and add more as you see what the agent gets wrong.
3. Pick the provider in `config.provider`: `ollama` for local models (default) or `anthropic` for Claude;
   users switch with `<PREFIX>_PROVIDER`. Turn on commands (`workspace.commands`) if the agent needs them. Add the tools the agent needs in `src/tools.ts`, or framework packages
   (`ai-unity`, `ai-assetra`, `ai-firebase`; install them from npm as `@wawjs/<name>`, for example `npm install @wawjs/ai-unity`).
   Test the agent with `scriptedProvider` from `ai-core/testing`, as `test/agent.test.js` does.
4. Done for openUnity: see "What this agent does" below.

## What this agent does

openUnity creates and edits Unity scenes from plain text. Tools: `ai-unity` (scene, objects, materials, save,
undo, through the open Editor), `ai-assetra` (search and download models), `ai-firebase` (read only, on when
`OPEN_UNITY_FIREBASE_CREDENTIALS` is set), `ai-workspace` (files). They are wired in `src/agent.ts`
(`domainTools`); settings are in `src/config.ts`. Skills: `unity-scene`, `assetra-models`, `firebase-data`.
The port is 53013. The openUnity app (`open-unity.itkamianets.com`) talks to it through `--serve`.

**The person's own Claude.** Only the official Claude Code may use a Claude subscription, so keep these: it is run unmodified, every
person signs in on Claude's own page, and the agent never shows a Claude sign-in form, reads or stores a Claude password or token, or
shares one account between people. Claude Code gets the agent's tools only (`--tools ""`, `--strict-mcp-config`, `--setting-sources ""`).

Next: try it on a real Unity project and add rules for what the model gets wrong.

## The command-line contract

These flags are the same in every agent built from this starter; `ai-server` (ai-constructor-server)
starts agents with them, so keep them when you change the command:

`--serve`, `--port <n>`, `--home <folder>` (sessions, projects, token), `--workspaces <folder>` (a folder
per project), `--cors <origins>`, `--token-file <file>`, `--no-setup`, `--sessions`, `--projects`,
`--resume <id>`, `--project <id|name>`, `--setup`, `--new-token`, `--help`, `--version`.

In `--serve` without a terminal the token is never printed (only where its file is), and a provider that
is not ready gives a warning instead of stopping the service.

## Framework rules

- Layers, from generic to specific: schemas, core, providers, integrations, constructors, agent packages.
  Each layer uses only the layers above it. Domain logic never goes into `ai-core`; the agent's rules
  never go into framework packages.
- A package more than one agent could use belongs in the framework as `ai-*`, not in the agent.
- To change a framework package, clone it next to the agent, `npm link` it, work on a branch and open a
  pull request.
- Privileged work runs on the agent host; every tool declares what it touches; the user approves
  privileged actions; secrets never go to the model or to apps; the HTTP API listens on this computer
  only unless the user turns remote access on.

## Stack and commands

- Node.js 24 LTS, TypeScript 7, ESM only, few runtime dependencies.
- `npm start` builds and runs the command (`npm start -- "a task"` for one task); `npm test` builds and runs `node --test` on `test/**/*.test.js`.
- CI runs `npm test` on every push to `master` and on pull requests.

## Writing and commits

- Never use the em dash in any text: code, comments, docs or commit messages.
- Commit messages carry no Co-Authored-By or other AI attribution.
