/**
 * The agent: provider, tools, knowledge and where it keeps its data. Agent settings live in
 * config.ts; add your own tools in tools.ts.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentFolder, createAgent, defineProvider, FileProjectStore, FileSessionStore, type ProjectStore, type Provider, type SessionStore, type Tool } from '@wawjs/ai-core';
import { anthropic } from '@wawjs/ai-anthropic';
import { assetraTools } from '@wawjs/ai-assetra';
import { firebaseTools } from '@wawjs/ai-firebase';
import { ollama } from '@wawjs/ai-ollama';
import { unityTools } from '@wawjs/ai-unity';
import { workspaceTools } from '@wawjs/ai-workspace';
import { Ai } from './ai.js';
import { ClaudeCode, UKRAINIAN } from './claude-code.js';
import { config } from './config.js';
import { tools as ownTools } from './tools.js';
import { vroomTools } from './vroom.js';

export { config };

/** The package root: prompts/, rules/ and skills/ live next to dist/. */
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The Unity, Assetra and Firebase tools, set up from the config and OPEN_UNITY_* variables. */
export function domainTools(cwd: string, env: NodeJS.ProcessEnv = process.env): Tool[] {
	const variable = (name: string) => env[`${config.envPrefix}_${name}`] || undefined;
	// VROOM_ONLY=1: the chat only drives the game, so it gets the VRoom tools and no general Unity scene or asset tools.
	const vroomOnly = variable('VROOM_ONLY') === '1';
	const tools: Tool[] = [
		...(vroomOnly ? [] : unityTools({ project: resolve(variable('PROJECT') ?? cwd), ...config.unity })),
		...vroomTools({ project: resolve(variable('PROJECT') ?? cwd), ...config.unity }),
		...(vroomOnly ? [] : assetraTools({ downloadFolder: config.assetra.downloadFolder })),
	];
	const credentials = variable('FIREBASE_CREDENTIALS');
	if (credentials) {
		tools.push(...firebaseTools({ credentials, services: config.firebase.services, readOnly: variable('FIREBASE_WRITE') !== '1' }));
	}
	return tools;
}

/**
 * The end of a long chat: the current request and the two before it (enough for "так" and "перемісти його"). VRoom tells the state of the
 * apartment through its tools, so older messages help nothing, and a local model needs a minute or more to read a long chat again.
 */
export function lastTurns<T extends { role: string }>(messages: T[], turns = 3): T[] {
	const starts = messages.flatMap((message, i) => (message.role === 'user' ? [i] : []));
	return starts.length > turns ? messages.slice(starts[starts.length - turns]) : messages;
}

/** The model provider: Ollama (local models) or Claude, from the config or <PREFIX>_PROVIDER. */
export function makeProvider(provider: 'ollama' | 'anthropic' = config.provider, model?: string): Provider {
	if (provider === 'anthropic') return anthropic(model ? { model } : {});
	// The tool list and prompts alone take about 4000 tokens, more than Ollama's default window of 4096.
	// <PREFIX>_CONTEXT shrinks it for a bigger model that must fit in a small video memory (for example 8192).
	const context = Number(process.env[`${config.envPrefix}_CONTEXT`]) || config.contextSize;
	// <PREFIX>_THINK=0 answers at once: on a small video card a thinking model spends minutes before the first tool call.
	const quick = process.env[`${config.envPrefix}_THINK`] === '0';
	const vroomOnly = process.env[`${config.envPrefix}_VROOM_ONLY`] === '1';
	const local = ollama({ model: model ?? 'auto', options: { num_ctx: context }, keepAlive: vroomOnly ? '30m' : '10m', ...(quick ? { think: false } : {}) });
	if (!vroomOnly) return local;
	// A chat remembers the model it was started with. Here the settings choose: otherwise an old chat would go on with a slow model.
	return defineProvider({
		name: local.name,
		model: local.model,
		models: () => local.models!(),
		setup: (io) => local.setup!(io),
		chat: (request) => local.chat({ ...request, messages: lastTurns(request.messages), ...(model ? { model } : {}) }),
	});
}

/**
 * The agent's own model together with the person's own Claude (`claude-code.ts`): the person chooses in the app or with `--ai`.
 * <PREFIX>_CLAUDE_MODEL (sonnet, opus or haiku) and <PREFIX>_CLAUDE_EFFORT change what Claude uses of the subscription.
 */
export function makeAi(home: string, local: Provider, env: NodeJS.ProcessEnv = process.env): Ai {
	const variable = (name: string) => env[`${config.envPrefix}_${name}`] || undefined;
	const claude = new ClaudeCode({
		home,
		model: variable('CLAUDE_MODEL'),
		effort: variable('CLAUDE_EFFORT'),
		command: variable('CLAUDE_COMMAND'),
		// What Claude cannot do is told in the chat of VRoom, which is in Ukrainian.
		...(variable('VROOM_ONLY') === '1' ? { texts: UKRAINIAN } : { turns: 12 }),
	});
	return new Ai(local, claude, home);
}

/**
 * Lets the local model read the instruction and the tools before the first message comes. That reading takes most of the first answer
 * (half a minute on a 4 GB video card); Ollama keeps what it has read, so the user does not wait for it.
 */
export async function warmUp(agent: ReturnType<typeof buildAgent>): Promise<void> {
	const stop = new AbortController();
	try {
		const { system, specs } = await agent.ready();
		const messages = [{ id: 'warm-up', role: 'user' as const, content: [{ type: 'text' as const, text: 'ok' }], createdAt: new Date().toISOString() }];
		for await (const _chunk of agent.provider.chat({ system, messages, tools: specs, signal: stop.signal })) break;
	} catch {
		// The first message will tell what is wrong with the model.
	} finally {
		stop.abort();
	}
}

export interface BuildOptions {
	provider?: Provider;
	/** The data folder; sessions and projects go in its sessions/ and projects/ folders. */
	home?: string;
	sessions?: SessionStore;
	projects?: ProjectStore;
	/** Where sessions outside a project work. Default: the current folder. */
	cwd?: string;
	/** The root of project folders (servers). */
	workspaces?: string;
}

export function buildAgent(options: BuildOptions = {}) {
	const home = options.home ?? agentFolder(config.name);
	const cwd = resolve(options.cwd ?? process.cwd());
	const vroomOnly = process.env[`${config.envPrefix}_VROOM_ONLY`] === '1';
	const agentTools = [...(vroomOnly ? [] : [...workspaceTools(config.workspace), ...ownTools]), ...domainTools(cwd)];

	return createAgent({
		name: config.name,
		version: config.version,
		description: config.description,
		provider: options.provider ?? makeProvider(),
		// No root: the tools work in each session's folder (its project's folder, or cwd).
		// OPEN_UNITY_VROOM_ONLY=1: the chat only drives the game (Unity and VRoom tools), with no terminal or file tools.
		tools: agentTools,
		// In the chat that only drives the game, placing, moving and removing furniture is the whole job: no question for every piece.
		...(vroomOnly ? { permissions: { trustedTools: agentTools.map((tool) => tool.name).filter((name) => name.startsWith('vroom.')) } } : {}),
		baseDir: packageRoot,
		// The chat that only drives the game has one short instruction: nothing about Unity scenes, Firebase or files.
		...(vroomOnly ? { prompts: config.vroom } : { prompts: config.prompts, rules: config.rules, skills: config.skills }),
		cwd,
		maxSteps: config.maxSteps,
		sessions: options.sessions ?? new FileSessionStore(join(home, 'sessions')),
		projects: options.projects ?? new FileProjectStore(join(home, 'projects')),
		...(options.workspaces ? { workspaces: options.workspaces } : {}),
	});
}
