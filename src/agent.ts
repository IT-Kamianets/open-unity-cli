/**
 * The agent: provider, tools, knowledge and where it keeps its data. Agent settings live in
 * config.ts; add your own tools in tools.ts.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentFolder, createAgent, FileProjectStore, FileSessionStore, type ProjectStore, type Provider, type SessionStore, type Tool } from '@wawjs/ai-core';
import { anthropic } from '@wawjs/ai-anthropic';
import { assetraTools } from '@wawjs/ai-assetra';
import { firebaseTools } from '@wawjs/ai-firebase';
import { ollama } from '@wawjs/ai-ollama';
import { unityTools } from '@wawjs/ai-unity';
import { workspaceTools } from '@wawjs/ai-workspace';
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

/** The model provider: Ollama (local models) or Claude, from the config or <PREFIX>_PROVIDER. */
export function makeProvider(provider: 'ollama' | 'anthropic' = config.provider, model?: string): Provider {
	if (provider === 'anthropic') return anthropic(model ? { model } : {});
	// The tool list and prompts alone take about 4000 tokens, more than Ollama's default window of 4096.
	// <PREFIX>_CONTEXT shrinks it for a bigger model that must fit in a small video memory (for example 8192).
	const context = Number(process.env[`${config.envPrefix}_CONTEXT`]) || config.contextSize;
	return ollama({ model: model ?? 'auto', options: { num_ctx: context }, keepAlive: '10m' });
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
	const agentTools = [...(vroomOnly ? [] : workspaceTools(config.workspace)), ...ownTools, ...domainTools(cwd)];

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
		prompts: config.prompts,
		rules: config.rules,
		skills: config.skills,
		cwd,
		maxSteps: config.maxSteps,
		sessions: options.sessions ?? new FileSessionStore(join(home, 'sessions')),
		projects: options.projects ?? new FileProjectStore(join(home, 'projects')),
		...(options.workspaces ? { workspaces: options.workspaces } : {}),
	});
}
