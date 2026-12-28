/**
 * Claude with the person's own subscription (Pro, Max, Team), instead of the model on this computer.
 *
 * Anthropic does not let another program offer a Claude sign-in or keep somebody's Claude login. So the official, unmodified Claude Code
 * runs here, each person signs in to it on Claude's own page in the browser, and it keeps the sign-in itself, in a folder of its own
 * (CLAUDE_CONFIG_DIR). The agent never sees a password or a token, and the person's other Claude Code, if any, is not touched.
 *
 * Claude Code gets only the agent's tools: none of its own (no files, no commands, no web) and none of the person's settings, hooks or
 * connectors. A tool Claude calls is run by the agent like any other, with the same questions to the user: Claude Code asks for it over MCP
 * on this computer, `chat()` gives the call to the agent, and the next `chat()` brings the answer back to the waiting Claude Code.
 */
import { exec, execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { decodeToolName, defineProvider, encodeToolName, newId, type Message, type Provider, type ProviderChunk, type ProviderRequest } from '@wawjs/ai-core';

/** `problem` is what went wrong the last time, in Claude Code's own words. */
export interface ClaudeStatus {
	state: 'not_installed' | 'installing' | 'signed_out' | 'signing_in' | 'ready';
	email?: string;
	/** The subscription as Claude Code names it: `pro`, `max`. */
	plan?: string;
	problem?: string;
}

export interface ClaudeCodeOptions {
	/** The agent's data folder; Claude Code gets the folder `claude` in it. */
	home: string;
	/** The names Claude Code keeps for its newest models: sonnet, opus, haiku. */
	model?: string;
	effort?: string;
	/** Another Claude Code (tests use their own): an executable, or a script for Node.js. */
	command?: string;
	/** Earlier requests of the chat that Claude is told about. */
	turns?: number;
	/** How long Claude waits for a tool, or for the user who is asked about it. */
	toolMs?: number;
	/** What the person reads when Claude cannot answer. */
	texts?: ClaudeTexts;
}

export interface ClaudeTexts {
	notInstalled: string;
	signIn: string;
	notFinished: string;
	tooLong: string;
	limit: (said: string) => string;
	stopped: (said: string) => string;
}

const ENGLISH: ClaudeTexts = {
	notInstalled: 'Claude Code is not installed on this computer yet.',
	signIn: 'Claude asks you to sign in again.',
	notFinished: 'the sign-in was not finished',
	tooLong: 'It waited for the answer too long. Send the message again.',
	limit: (said) => `The limit of your Claude subscription is used up. ${said}`,
	stopped: (said) => `Claude did not finish the answer. ${said}`,
};

export const UKRAINIAN: ClaudeTexts = {
	notInstalled: 'Claude Code на цьому комп\'ютері ще не встановлено. Натисніть «ШІ» над чатом.',
	signIn: 'Claude просить увійти ще раз. Натисніть «ШІ» над чатом і увійдіть у свій акаунт.',
	notFinished: 'вхід не завершено',
	tooLong: 'Відповіді довелося чекати надто довго. Надішліть повідомлення ще раз.',
	limit: (said) => `Ліміт вашої підписки Claude вичерпано (${said}). Зачекайте або перемкніться на безплатний ШІ: кнопка «ШІ» над чатом.`,
	stopped: (said) => `Claude не завершив відповідь. ${said}`,
};

const PACKAGE = '@anthropic-ai/claude-code';
const MODELS = [
	{ id: 'sonnet', label: 'Claude Sonnet' },
	{ id: 'opus', label: 'Claude Opus' },
	{ id: 'haiku', label: 'Claude Haiku' },
];
/** The name of the agent's tools inside Claude Code: `mcp__agent__vroom__furniture__place`. */
const SERVER = 'agent';
const NOT_SIGNED_IN = /not logged in|login (has )?expired|please run \/login|invalid api key|oauth token|authentication/i;
const LIMIT = /(hit|reached) your .*limit|usage limit/i;
const LOGIN_MS = 10 * 60_000;
/** A tool may ask the user first, and the user may be away; after that Claude Code is closed. */
const TOOL_MS = 15 * 60_000;
const KEEP_ALIVE_MS = 15_000;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_RESULT = 2000;

interface Command {
	file: string;
	args: string[];
}

/** The environment of Claude Code: the agent's own, without keys and settings of another sign-in, which would silently win over the subscription. */
export function claudeEnv(set: Record<string, string>, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(ANTHROPIC|CLAUDE|CLAUDECODE|OPEN_UNITY)(_|$)/i.test(key)));
	return { ...clean, ...set };
}

/** Ends a process and what it started. */
function killTree(child: ChildProcess): void {
	if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
	if (process.platform === 'win32') {
		spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
		return;
	}
	try {
		process.kill(-child.pid, 'SIGTERM');
	} catch {
		child.kill('SIGTERM');
	}
}

const lastLine = (text: string) => text.trim().split(/\r?\n/).at(-1)?.trim() ?? '';
const words = (message: Message) => message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
/** Claude Code puts the file into the message where it reads `@path`. What tools answered earlier must never do that. */
const quiet = (text: string) => text.replaceAll('@', '@\u200b');

/** The message for Claude: the request, after the end of the chat before it. The chat may have been held with another model. */
export function promptOf(messages: Message[], turns: number): string {
	const starts = messages.flatMap((message, i) => (message.role === 'user' ? [i] : []));
	const now = starts.at(-1);
	if (now === undefined) return '';
	const first = starts.at(-1 - turns) ?? starts[0];
	const before = messages.slice(first, now).flatMap((message) =>
		message.content.map((part) => {
			if (part.type === 'tool_call') return `You called ${encodeToolName(part.tool)} ${JSON.stringify(part.input)}`;
			if (part.type === 'tool_result') return `${part.isError ? 'It failed' : 'It answered'}: ${part.output.slice(0, MAX_RESULT)}`;
			return `${message.role === 'user' ? 'User' : 'You'}: ${part.text}`;
		}),
	);
	const request = words(messages[now]);
	return before.length ? `<earlier_chat>\n${quiet(before.join('\n'))}\n</earlier_chat>\n\nThe new message of the user:\n${request}` : `The message of the user:\n${request}`;
}

type Item = ProviderChunk | { type: 'error'; message: string } | { type: 'end' };
interface ToolAnswer {
	output: string;
	isError: boolean;
}

/** One request of the user: Claude Code from its start to its last word, over as many `chat()` calls as there are tool calls. */
class Turn {
	readonly key = randomBytes(24).toString('base64url');
	readonly tools: ProviderRequest['tools'];
	over = false;
	#items: Item[] = [];
	#wake?: () => void;
	#calls = new Map<string, (answer: ToolAnswer) => void>();
	#idle?: NodeJS.Timeout;

	/** `stop(true)`: Claude has said everything, so its program closes by itself. */
	constructor(
		request: ProviderRequest,
		readonly stop: (finished?: boolean) => void,
		readonly expire: () => void,
		readonly toolMs: number,
	) {
		this.tools = request.tools;
	}

	push(item: Item): void {
		if (this.over) return;
		if (item.type === 'end' || item.type === 'error') this.over = true;
		this.#items.push(item);
		this.#wake?.();
	}

	/** Claude Code called a tool: the agent runs it and `answer` brings the result. */
	call(name: string, input: unknown): Promise<ToolAnswer> {
		const callId = newId('c');
		return new Promise((resolve) => {
			this.#calls.set(callId, resolve);
			this.push({ type: 'tool_call', callId, tool: decodeToolName(name), input });
		});
	}

	answer(message: Message): void {
		clearTimeout(this.#idle);
		for (const part of message.content) {
			if (part.type !== 'tool_result') continue;
			this.#calls.get(part.callId)?.({ output: part.output, isError: part.isError });
			this.#calls.delete(part.callId);
		}
	}

	/** Nobody waits for the calls any more. */
	close(): void {
		clearTimeout(this.#idle);
		for (const resolve of this.#calls.values()) resolve({ output: 'The turn is over.', isError: true });
		this.#calls.clear();
		this.over = true;
		this.#wake?.();
	}

	/** Until the next tool call, or to the end. */
	async *read(): AsyncGenerator<ProviderChunk, 'tool' | 'end'> {
		for (;;) {
			const item = this.#items.shift();
			if (!item) {
				if (this.over) return 'end';
				await new Promise<void>((resolve) => (this.#wake = resolve));
				continue;
			}
			if (item.type === 'error') throw new Error(item.message);
			if (item.type === 'end') return 'end';
			yield item;
			if (item.type === 'tool_call') {
				// The agent may never come back with the answer, for example after its last allowed step.
				this.#idle = setTimeout(this.expire, this.toolMs);
				this.#idle.unref();
				return 'tool';
			}
		}
	}
}

/** Reads what Claude Code prints (`--output-format stream-json`). */
export class ClaudeOutput {
	#streamed = new Set<string>();
	#message = '';
	#said = false;

	constructor(
		readonly push: (item: Item) => void,
		readonly texts: ClaudeTexts,
		readonly onRefused?: () => void,
	) {}

	line(line: string): void {
		let m: any;
		try {
			m = JSON.parse(line);
		} catch {
			return;
		}
		if (m.parent_tool_use_id) return;
		if (m.type === 'stream_event') {
			const event = m.event ?? {};
			if (event.type === 'message_start') this.#message = event.message?.id ?? '';
			else if (event.type === 'content_block_start' && event.content_block?.type === 'text') this.#paragraph();
			else if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') this.#said = false;
			else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
				this.#streamed.add(this.#message);
				this.#say(event.delta.text);
			}
		} else if (m.type === 'assistant') {
			// The text normally came in pieces already. A message made by Claude Code itself is an error: the result tells it.
			if (m.error || m.is_api_error_message || this.#streamed.has(m.message?.id)) return;
			for (const part of m.message?.content ?? []) {
				if (part.type !== 'text') continue;
				this.#paragraph();
				this.#say(part.text);
			}
		} else if (m.type === 'result') {
			const usage = m.usage;
			if (usage) {
				const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
				this.push({ type: 'usage', inputTokens: input, outputTokens: usage.output_tokens ?? 0 });
			}
			const failed = m.is_error || m.subtype !== 'success';
			this.push(failed ? { type: 'error', message: this.problem(String(m.result || m.errors?.[0] || m.subtype || '')) } : { type: 'end' });
		}
	}

	problem(said: string): string {
		if (NOT_SIGNED_IN.test(said)) {
			this.onRefused?.();
			return this.texts.signIn;
		}
		if (LIMIT.test(said)) return this.texts.limit(said);
		return this.texts.stopped(said).trim();
	}

	#paragraph(): void {
		if (this.#said) this.push({ type: 'text', delta: '\n\n' });
	}

	#say(delta: string): void {
		if (!delta) return;
		this.#said = true;
		this.push({ type: 'text', delta });
	}
}

/** The tools of the running turns, for Claude Code: an MCP server on this computer only, each turn at an address nobody can guess. */
class ToolServer {
	#server?: Server;
	#starting?: Promise<number>;

	constructor(readonly turns: Map<string, Turn>) {}

	/** The MCP settings of a turn, for `--mcp-config`. */
	async config(turn: Turn): Promise<string> {
		this.#starting ??= this.#start();
		const port = await this.#starting;
		return JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url: `http://127.0.0.1:${port}/${turn.key}`, timeout: TOOL_MS, alwaysLoad: true } } });
	}

	close(): void {
		this.#server?.closeAllConnections();
		this.#server?.close();
		this.#server = this.#starting = undefined;
	}

	async #start(): Promise<number> {
		const server = createServer((req, res) => {
			this.#handle(req, res).catch(() => (res.headersSent ? res.end() : res.writeHead(400).end()));
		});
		server.requestTimeout = 0;
		// The agent may end while this waits for the next turn.
		server.unref();
		this.#server = server;
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		return (server.address() as AddressInfo).port;
	}

	async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const turn = [...this.turns.values()].find((t) => `/${t.key}` === req.url);
		if (!turn) return void res.writeHead(404).end();
		if (req.method !== 'POST') return void res.writeHead(405).end();
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > MAX_BODY) return void res.writeHead(413).end();
			chunks.push(chunk);
		}
		const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		if (id === undefined) return void res.writeHead(202).end();
		const send = (body: object) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));

		if (method === 'initialize') {
			return send({ result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1' } } });
		}
		if (method === 'ping') return send({ result: {} });
		if (method === 'tools/list') {
			return send({ result: { tools: turn.tools.map((t) => ({ name: encodeToolName(t.name), description: t.description, inputSchema: t.input })) } });
		}
		if (method !== 'tools/call') return send({ error: { code: -32601, message: 'Not supported.' } });

		// A stream, so the connection stays open while VRoom works or the user decides.
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		res.write(': working\n\n');
		const alive = setInterval(() => res.write(': working\n\n'), KEEP_ALIVE_MS);
		try {
			const { output, isError } = await turn.call(String(params?.name ?? ''), params?.arguments ?? {});
			res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: output }], isError } })}\n\n`);
		} finally {
			clearInterval(alive);
		}
	}
}

export class ClaudeCode {
	readonly provider: Provider;
	/** Told when the person has just signed in. */
	onSignedIn?: () => void;
	readonly #o: Required<Pick<ClaudeCodeOptions, 'home' | 'model' | 'effort' | 'turns' | 'toolMs' | 'texts'>> & ClaudeCodeOptions;
	readonly #folder: string;
	/** By the message of the user that started them. */
	readonly #turns = new Map<string, Turn>();
	readonly #server = new ToolServer(this.#turns);
	#account?: { at: number; status: ClaudeStatus };
	#installing?: Promise<void>;
	#login?: Promise<ClaudeStatus>;
	#signing?: ChildProcess;
	#problem?: string;
	/** Claude refused the sign-in in the middle of a chat: Claude Code itself may still think that it is good. */
	#refused = false;

	constructor(options: ClaudeCodeOptions) {
		this.#o = { ...options, model: options.model ?? 'sonnet', effort: options.effort ?? 'low', turns: options.turns ?? 5, toolMs: options.toolMs ?? TOOL_MS, texts: options.texts ?? ENGLISH };
		this.#folder = join(options.home, 'claude');
		this.provider = defineProvider({ name: 'claude', model: this.#o.model, models: async () => MODELS, chat: (request) => this.#chat(request) });
	}

	/** Claude Code as npm installed it here, or as the person already has it (wawCode, the installer of Claude Code). */
	#command(): Command | undefined {
		const own = this.#o.command;
		if (own) return /\.[cm]?js$/.test(own) ? { file: process.execPath, args: [own] } : { file: own, args: [] };
		for (const folder of [join(this.#folder, 'tool'), join(homedir(), '.waw-code-device', 'tools', 'claude')]) {
			// The wrapper finds the program for this system by itself, also when npm did not run install scripts.
			const wrapper = join(folder, 'node_modules', ...PACKAGE.split('/'), 'cli-wrapper.cjs');
			if (existsSync(wrapper)) return { file: process.execPath, args: [wrapper] };
		}
		const native = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
		return existsSync(native) ? { file: native, args: [] } : undefined;
	}

	async #spawn(args: string[], env: Record<string, string> = {}): Promise<ChildProcess> {
		const command = this.#command();
		if (!command) throw new Error(this.#o.texts.notInstalled);
		// An empty folder: Claude Code reads the instructions and settings of the project it is started in.
		const cwd = join(this.#folder, 'work');
		const login = join(this.#folder, 'login');
		await mkdir(cwd, { recursive: true, mode: 0o700 });
		await mkdir(login, { recursive: true, mode: 0o700 });
		return spawn(command.file, [...command.args, ...args], {
			cwd,
			env: claudeEnv({ CLAUDE_CONFIG_DIR: login, DISABLE_AUTOUPDATER: '1', ...env }),
			windowsHide: true,
			detached: process.platform !== 'win32',
			stdio: ['pipe', 'pipe', 'pipe'],
		});
	}

	/** Runs a short command to its end. */
	async #run(args: string[], timeoutMs: number, started?: (child: ChildProcess) => void): Promise<{ code: number | null; output: string }> {
		const child = await this.#spawn(args);
		started?.(child);
		return new Promise((resolve) => {
			let output = '';
			const read = (data: Buffer) => (output = `${output}${data}`.slice(-20_000));
			const timer = setTimeout(() => killTree(child), timeoutMs);
			child.stdout!.on('data', read);
			child.stderr!.on('data', read);
			child.stdin!.on('error', () => undefined);
			child.on('error', (error) => resolve({ code: -1, output: error.message }));
			child.on('close', (code) => {
				clearTimeout(timer);
				resolve({ code, output });
			});
		});
	}

	/** What the person sees next to the choice. `fresh` asks Claude Code again instead of using the answer of the last seconds. */
	async status(fresh = false): Promise<ClaudeStatus> {
		const problem = this.#problem ? { problem: this.#problem } : {};
		if (this.#installing) return { state: 'installing' };
		if (!this.#command()) return { state: 'not_installed', ...problem };
		if (this.#login) return { state: 'signing_in' };
		if (fresh || !this.#account || Date.now() - this.#account.at > 60_000) await this.#readAccount();
		const { status } = this.#account!;
		if (status.state === 'ready' && !this.#refused) return status;
		return { ...status, state: 'signed_out', ...problem };
	}

	async #readAccount(): Promise<ClaudeStatus> {
		const { output } = await this.#run(['auth', 'status'], 30_000);
		const status = this.#accountFrom(output);
		this.#account = { at: Date.now(), status };
		return status;
	}

	#accountFrom(output: string): ClaudeStatus {
		try {
			const answer = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1));
			// Only a subscription: an API key would be paid for separately.
			if (!answer.loggedIn || (answer.authMethod && answer.authMethod !== 'claude.ai')) return { state: 'signed_out' };
			return { state: 'ready', ...(answer.email ? { email: String(answer.email) } : {}), ...(answer.subscriptionType ? { plan: String(answer.subscriptionType) } : {}) };
		} catch {
			return { state: 'signed_out', problem: lastLine(output) };
		}
	}

	/** Downloads the official Claude Code from npm into the agent's own folder (about 330 MB). Only when the person asked for it. */
	install(): Promise<void> {
		if (this.#installing) return this.#installing;
		this.#problem = undefined;
		const prefix = join(this.#folder, 'tool');
		this.#installing = (async () => {
			await mkdir(prefix, { recursive: true, mode: 0o700 });
			await npm(['install', '--prefix', prefix, '--omit=dev', '--no-audit', '--no-fund', `${PACKAGE}@latest`]);
		})()
			.catch((error: Error) => {
				this.#problem = lastLine(error.message);
				throw error;
			})
			.finally(() => {
				this.#installing = undefined;
				this.#account = undefined;
			});
		return this.#installing;
	}

	/** Claude Code opens Claude's own sign-in page in the browser; this waits until the person is done there. */
	login(): Promise<ClaudeStatus> {
		this.#login ??= this.#signIn().finally(() => (this.#login = undefined));
		return this.#login;
	}

	async #signIn(): Promise<ClaudeStatus> {
		this.#problem = undefined;
		const { code, output } = await this.#run(['auth', 'login', '--claudeai'], LOGIN_MS, (child) => (this.#signing = child));
		const cancelled = !this.#signing;
		this.#signing = undefined;
		const status = await this.#readAccount();
		if (status.state === 'ready' && !cancelled && code === 0) {
			this.#refused = false;
			this.onSignedIn?.();
		} else if (!cancelled && code !== 0) {
			// Not the sign-in link and not the question for a code: what Claude Code said about the failure.
			this.#problem = lastLine(output.replace(/^.*(https:\/\/|Paste code).*$/gm, '')) || this.#o.texts.notFinished;
		}
		return status;
	}

	cancelLogin(): void {
		const child = this.#signing;
		this.#signing = undefined;
		if (child) killTree(child);
	}

	async logout(): Promise<ClaudeStatus> {
		this.cancelLogin();
		await this.#run(['auth', 'logout'], 30_000);
		return this.status(true);
	}

	close(): void {
		this.cancelLogin();
		for (const turn of this.#turns.values()) turn.stop();
		this.#server.close();
	}

	/** Claude has begun this request: its tool answers go to Claude, whatever is chosen meanwhile. */
	holds(request: ProviderRequest): boolean {
		return this.#turns.has(turnOf(request));
	}

	async *#chat(request: ProviderRequest): AsyncGenerator<ProviderChunk> {
		const id = turnOf(request);
		const last = request.messages.at(-1);
		let turn = this.#turns.get(id);
		if (turn && last?.role === 'tool') turn.answer(last);
		else {
			turn?.stop();
			turn = await this.#start(id, request);
		}
		let state: 'tool' | 'end' | 'left' = 'left';
		try {
			state = yield* turn.read();
		} finally {
			if (state !== 'tool') turn.stop(state === 'end');
		}
	}

	async #start(id: string, request: ProviderRequest): Promise<Turn> {
		let child: ChildProcess | undefined;
		const abort = () => stop();
		const stop = (finished = false) => {
			request.signal?.removeEventListener('abort', abort);
			if (this.#turns.get(id) === turn) this.#turns.delete(id);
			turn.close();
			if (!child) return;
			const ended = child;
			if (finished) setTimeout(() => killTree(ended), 5000).unref();
			else killTree(ended);
		};
		// The turn stays known, so an answer that comes later is told about it and does not go to the other AI.
		const expire = () => {
			turn.push({ type: 'error', message: this.#o.texts.stopped(this.#o.texts.tooLong) });
			if (child) killTree(child);
		};
		const turn = new Turn(request, stop, expire, this.#o.toolMs);
		this.#turns.set(id, turn);
		request.signal?.addEventListener('abort', abort, { once: true });
		if (request.signal?.aborted) turn.close();
		try {
			const mcp = await this.#server.config(turn);
			const system = await this.#systemFile(request.system);
			child = await this.#spawn(
				[
					'-p',
					...['--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
					...['--model', MODELS.some((m) => m.id === request.model) ? request.model! : this.#o.model],
					...['--effort', this.#o.effort],
					...['--system-prompt-file', system],
					// Only the agent's tools, which the agent checks itself; everything else is refused without a question.
					...['--tools', ''],
					...['--mcp-config', mcp, '--strict-mcp-config'],
					...['--allowedTools', `mcp__${SERVER}__*`, '--permission-mode', 'dontAsk'],
					...['--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'],
				],
				{ MCP_TOOL_TIMEOUT: String(TOOL_MS) },
			);
		} catch (error) {
			stop();
			throw error;
		}
		if (turn.over) {
			// Stopped while it was being prepared: nothing is sent.
			killTree(child);
			return turn;
		}

		const output = new ClaudeOutput((item) => turn.push(item), this.#o.texts, () => (this.#refused = true));
		let errors = '';
		child.stderr!.on('data', (data) => (errors = `${errors}${data}`.slice(-2000)));
		child.on('error', (error) => turn.push({ type: 'error', message: output.problem(error.message) }));
		child.on('close', () => turn.push({ type: 'error', message: output.problem(lastLine(errors)) }));
		createInterface({ input: child.stdout! }).on('line', (line) => output.line(line));
		child.stdin!.on('error', () => undefined);
		child.stdin!.end(promptOf(request.messages, this.#o.turns));
		return turn;
	}

	/** The instruction goes in a file: it can be longer than a command line may be on Windows. */
	async #systemFile(system: string): Promise<string> {
		const file = join(this.#folder, `system-${createHash('sha256').update(system).digest('hex').slice(0, 12)}.md`);
		await mkdir(this.#folder, { recursive: true, mode: 0o700 });
		if (!existsSync(file)) await writeFile(file, system, { mode: 0o600 });
		return file;
	}
}

/** A request of the user is known by the id of the message. */
const turnOf = (request: ProviderRequest) => request.messages.findLast((m) => m.role === 'user')?.id ?? '';

/** Runs npm. On Windows it is npm.cmd, which only cmd.exe can start. */
function npm(args: string[]): Promise<void> {
	return new Promise((resolve, reject) => {
		const settings = { timeout: 30 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
		const done = (error: Error | null, stdout: string, stderr: string) => (error ? reject(new Error(`${stdout}${stderr}`.trim() || error.message)) : resolve());
		if (process.platform !== 'win32') return void execFile('npm', args, settings, done);
		const line = args.map((arg) => {
			if (/["%]/.test(arg)) throw new Error(`${arg} cannot be passed to npm.`);
			return /[\s&|<>^()!,;=]/.test(arg) ? `"${arg}"` : arg;
		});
		exec(`npm ${line.join(' ')}`, settings, done);
	});
}
