#!/usr/bin/env node
/**
 * The command. Everything the agent can do works here in the terminal; apps reach the same agent
 * through `--serve`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import type { Agent, ApprovalRequest, SetupIO } from '@wawjs/ai-core';
import { buildAgent, config, makeAi, makeProvider, warmUp } from './agent.js';
import { serveAi, type Ai } from './ai.js';
import { HELP, parseOptions, UsageError } from './options.js';
import { loadToken } from './token.js';

async function ask(question: string): Promise<string> {
	if (!process.stdin.isTTY) return '';
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return (await rl.question(question)).trim().toLowerCase();
	} finally {
		rl.close();
	}
}

const setupIO: SetupIO = {
	confirm: async (question) => ['y', 'yes'].includes(await ask(`${question} [y/N] `)),
	info: (message) => console.log(message),
	progress: (label, percent) => process.stdout.write(`\r${label}: ${percent.toFixed(1)}%${percent >= 100 ? '\n' : ''}`),
};

/**
 * The offline speech recogniser for the voice input of VRoom (`stt/`, Whisper). It starts with the agent when its packages
 * are installed (`npm install` in `stt/`), shares the agent's token and stops with it. Without them voice input is simply off.
 */
function startSpeech(token: string): ChildProcess | undefined {
	const folder = fileURLToPath(new URL('../stt/', import.meta.url));

	if (!existsSync(`${folder}node_modules`)) return undefined;
	const child = spawn(process.execPath, ['server.mjs'], { cwd: folder, env: { ...process.env, OPEN_UNITY_TOKEN: token }, stdio: 'inherit', windowsHide: true });

	child.on('error', (error) => console.warn(`Warning: the speech recogniser did not start: ${error.message}`));
	return child;
}

/**
 * Remembers where the agent lives and how it was started (its OPEN_UNITY_* settings), in `agent.json` of its data folder (`~/.open-unity`).
 * VRoom reads it to start the agent by itself when the editor is opened without the launcher.
 */
function rememberLaunch(home: string): void {
	try {
		const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => key.startsWith('OPEN_UNITY_') && value));
		const folder = fileURLToPath(new URL('../', import.meta.url)).replace(/[\\/]$/, '');
		// The data folder of this run: a trial with its own --home must not replace the settings the real agent is started with.
		const file = join(home, 'agent.json');

		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ folder, env }, null, 2), { mode: 0o600 });
	} catch (error) {
		console.warn(`Warning: could not save how the agent was started: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** `--ai`: tells which AI answers, or switches to the other one; for Claude it installs Claude Code and signs in first, if needed. */
async function chooseAi(ai: Ai, use: 'local' | 'claude' | undefined): Promise<void> {
	if (use === 'local') await ai.choose('local');
	if (use === 'claude') {
		let claude = await ai.claude.status(true);
		if (claude.state === 'not_installed') {
			const yes = await setupIO.confirm('Claude Code, the official program of Anthropic, is not on this computer. Download it from npm (about 330 MB on the disk)?');
			if (!yes) throw new Error('Claude Code is needed to use your Claude subscription.');
			await ai.claude.install();
			claude = await ai.claude.status(true);
		}
		if (claude.state !== 'ready') {
			console.log('Sign in to your Claude account in the browser window that opens.');
			claude = await ai.claude.login();
		}
		if (claude.state !== 'ready') throw new Error((await ai.claude.status()).problem ?? 'You are not signed in to Claude.');
		await ai.choose('claude');
	}
	const { use: now, local, claude } = await ai.status();
	console.log(`Answers: ${now === 'claude' ? `your Claude (${[claude.email, claude.plan].filter(Boolean).join(', ') || claude.state})` : `${local.provider}, ${local.model}`}`);
	if (now === 'local') console.log(`Your Claude: ${claude.state === 'ready' ? 'signed in' : claude.state === 'not_installed' ? 'not installed' : 'not signed in'} (switch with --ai claude)`);
}

/** A project by id or name; a name that does not exist yet becomes a new project. */
async function projectId(agent: Agent, ref: string | undefined): Promise<string | undefined> {
	if (!ref) return undefined;
	const projects = await agent.listProjects();
	const found = projects.find((p) => p.id === ref) ?? projects.find((p) => p.name.toLowerCase() === ref.toLowerCase());
	return (found ?? (await agent.createProject(ref))).id;
}

const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');

async function main(args: string[]): Promise<void> {
	const options = parseOptions(args);
	if (options.mode === 'help') return void console.log(HELP);
	if (options.mode === 'version') return void console.log(config.version);
	if (options.mode === 'new-token') {
		await loadToken(options, true);
		return void console.log(`A new token is in ${options.tokenFile}. Apps need it to connect again.`);
	}

	const ai = makeAi(options.home, makeProvider(options.provider, options.model));
	if (options.mode === 'ai') return chooseAi(ai, options.ai);
	const agent = buildAgent({ provider: ai.provider, home: options.home, workspaces: options.workspaces });

	if (options.mode === 'sessions') {
		const sessions = await agent.sessions.list();
		const names = new Map((await agent.listProjects()).map((p) => [p.id, p.name]));
		if (!sessions.length) return void console.log('No sessions yet.');
		for (const s of sessions) {
			const project = s.projectId ? `  [${names.get(s.projectId) ?? s.projectId}]` : '';
			console.log(`${s.id}  ${when(s.updatedAt)}  ${s.title ?? '(untitled)'}${project}  (${s.messageCount} messages)`);
		}
		return;
	}
	if (options.mode === 'projects') {
		const projects = await agent.listProjects();
		if (!projects.length) return void console.log('No projects yet.');
		for (const p of projects) console.log(`${p.id}  ${when(p.updatedAt)}  ${p.name}  (${p.sessionCount} sessions${p.folder ? `, ${p.folder}` : ''})`);
		return;
	}

	if (options.mode === 'setup' || (options.setup && options.mode === 'chat')) await agent.provider.setup?.(setupIO);
	if (options.setup && options.mode === 'serve') {
		// A service must keep running: the API still lists sessions and projects, and turns report the provider error.
		await Promise.resolve(agent.provider.setup?.(setupIO)).catch((error) =>
			console.warn(`Warning: the model provider is not ready: ${error instanceof Error ? error.message : String(error)}`),
		);
	}
	if (options.mode === 'setup') return void console.log('Ready.');

	if (options.mode === 'serve') {
		const token = await loadToken(options);
		const server = await agent.serve({ port: options.port, token, corsOrigins: options.corsOrigins });
		console.log(`${config.name} API: ${server.url}`);
		// The token is printed only to a person at a terminal, never into service logs.
		console.log(process.stdout.isTTY ? `Token: ${server.token}` : `Token: in ${options.tokenFile}`);
		console.log(`Allowed web apps: ${options.corsOrigins.join(', ') || 'none'}`);
		if (options.workspaces) console.log(`Project folders: ${options.workspaces}`);
		rememberLaunch(options.home);
		// The app's switch between this model and the person's own Claude: two ports up, after the speech recogniser. The chat works without it too.
		const choice = await serveAi(ai, { port: options.port ? options.port + 2 : 0, token, corsOrigins: options.corsOrigins }).catch((error: Error) => {
			console.warn(`Warning: the choice of the AI is not available to apps: ${error.message}`);
		});
		if (choice) console.log(`Choice of the AI: ${choice.url}`);
		const warm = () => {
			if (ai.use === 'local' && options.provider === 'ollama' && process.env[`${config.envPrefix}_VROOM_ONLY`] === '1') void warmUp(agent);
		};
		warm();
		// Started with Claude, the agent did not look after its own model yet.
		let ready = !options.setup || ai.use === 'local';
		ai.onUse = async (use) => {
			if (use !== 'local') return;
			if (!ready) await Promise.resolve(ai.local.setup?.(setupIO)).then(() => (ready = true)).catch((error) => console.warn(`Warning: the model provider is not ready: ${error instanceof Error ? error.message : String(error)}`));
			warm();
		};
		const speech = startSpeech(server.token);
		if (speech) console.log('Voice input: starting the speech recogniser (stt) on http://127.0.0.1:53014');
		const stop = () => {
			speech?.kill();
			choice?.close();
			ai.claude.close();
			void server.close().then(() => process.exit(0));
		};
		process.on('SIGINT', stop);
		process.on('SIGTERM', stop);
		return;
	}

	const project = await projectId(agent, options.project);

	if (options.mode === 'chat') {
		if (options.resume && !(await agent.sessions.get(options.resume))) throw new UsageError(`No session ${options.resume}. --sessions lists them.`);
		return agent.chat({ ...(options.resume ? { session: options.resume } : {}), ...(project ? { projectId: project } : {}) });
	}

	const approve = async (request: ApprovalRequest) => {
		const answer = await ask(`${request.summary}\napprove? [y/N] `);
		return { approved: answer === 'y' || answer === 'yes' };
	};
	const session = await agent.createSession(project ? { projectId: project } : {});
	const result = await agent.run(options.task, { approve, session });
	if (result.text) console.log(result.text);
	if (result.stopReason === 'error') {
		const error = result.events.find((e) => e.type === 'error');
		console.error(error && 'message' in error ? error.message : 'The task failed.');
		process.exitCode = 1;
	}
}

main(process.argv.slice(2)).catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = error instanceof UsageError ? 2 : 1;
});
