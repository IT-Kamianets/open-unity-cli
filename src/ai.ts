/**
 * Which AI answers: the agent's own model (by default the free one on this computer) or the person's own Claude. The choice is kept in
 * `ai.json` of the data folder, so it stays after a restart, and is read before every request, so the terminal and the apps share it.
 *
 * Apps choose over a small API next to the agent's own (the port after the speech recogniser: 53015), with the same token:
 *
 *   GET    /v1/ai                  -> { use, local: { provider, model }, claude: ClaudeStatus }     ?fresh=1 asks Claude Code again
 *   POST   /v1/ai  { use }         -> the same; 409 when Claude is not signed in
 *   POST   /v1/ai/claude/install   -> the same, while npm downloads Claude Code
 *   POST   /v1/ai/claude/login     -> the same, while the person signs in on Claude's page; then Claude is chosen
 *   DELETE /v1/ai/claude/login     -> stops waiting for the sign-in
 *   POST   /v1/ai/claude/logout    -> signs out; the agent's own model is chosen
 */
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import type { Provider, ProviderRequest } from '@wawjs/ai-core';
import type { ClaudeCode, ClaudeStatus } from './claude-code.js';

export type AiName = 'local' | 'claude';

export interface AiStatus {
	use: AiName;
	local: { provider: string; model: string };
	claude: ClaudeStatus;
}

export class NotReady extends Error {}

export class Ai {
	/** What the agent is built with: it gives every request to the AI that is chosen then. */
	readonly provider: Provider;
	/** Told when the choice changes. */
	onUse?: (use: AiName) => unknown;
	readonly #file: string;

	constructor(
		readonly local: Provider,
		readonly claude: ClaudeCode,
		home: string,
	) {
		this.#file = join(home, 'ai.json');
		claude.onSignedIn = () => this.#save('claude');
		const active = () => (this.use === 'claude' ? claude.provider : local);
		const claudeModel = (model?: string) => ['sonnet', 'opus', 'haiku'].includes(model ?? '');
		this.provider = Object.freeze({
			kind: 'provider' as const,
			get name() {
				return active().name;
			},
			get model() {
				return active().model;
			},
			models: async () => (await active().models?.()) ?? [],
			setup: async (io: Parameters<NonNullable<Provider['setup']>>[0]) => active().setup?.(io),
			chat: (request: ProviderRequest) => {
				// A request that one AI has begun is finished by the same one: a tool answer never goes to the other.
				const goesOn = request.messages.at(-1)?.role === 'tool';
				if (claude.holds(request) || (!goesOn && this.use === 'claude')) return claude.provider.chat(request);
				// A chat remembers the model it was started with, and that may have been Claude's.
				return local.chat(claudeModel(request.model) ? { ...request, model: local.model } : request);
			},
		});
	}

	get use(): AiName {
		try {
			return JSON.parse(readFileSync(this.#file, 'utf8')).use === 'claude' ? 'claude' : 'local';
		} catch {
			return 'local';
		}
	}

	async choose(use: AiName): Promise<void> {
		if (use === 'claude' && (await this.claude.status(true)).state !== 'ready') throw new NotReady('Sign in to Claude first.');
		this.#save(use);
	}

	async logout(): Promise<void> {
		this.#save('local');
		await this.claude.logout();
	}

	async status(fresh = false): Promise<AiStatus> {
		const claude = await this.claude.status(fresh);
		return { use: this.use, local: { provider: this.local.name, model: this.local.model }, claude };
	}

	#save(use: AiName): void {
		const changed = this.use !== use;
		mkdirSync(dirname(this.#file), { recursive: true });
		// Never a half-written file: another process may be reading it.
		writeFileSync(`${this.#file}.new`, JSON.stringify({ use }, null, 2), { mode: 0o600 });
		renameSync(`${this.#file}.new`, this.#file);
		if (changed) this.onUse?.(use);
	}
}

export interface AiServer {
	url: string;
	port: number;
	close(): void;
}

const same = (given: string, expected: string) => {
	const [a, b] = [Buffer.from(given), Buffer.from(expected)];
	return a.length === b.length && timingSafeEqual(a, b);
};

async function readUse(req: IncomingMessage): Promise<AiName | undefined> {
	let text = '';
	for await (const chunk of req) if ((text += chunk).length > 1000) return undefined;
	try {
		const { use } = JSON.parse(text);
		return use === 'local' || use === 'claude' ? use : undefined;
	} catch {
		return undefined;
	}
}

/** The API above, on this computer only. */
export async function serveAi(ai: Ai, options: { port: number; token: string; corsOrigins: string[] }): Promise<AiServer> {
	const server = createServer(async (req, res) => {
		const { origin } = req.headers;
		if (origin && options.corsOrigins.includes(origin)) {
			res.setHeader('access-control-allow-origin', origin);
			res.setHeader('vary', 'origin');
			res.setHeader('access-control-allow-headers', 'authorization, content-type');
			res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
		}
		const send = (status: number, body?: object) => void res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(body && JSON.stringify(body));
		const fail = (status: number, code: string, message: string) => send(status, { error: { code, message } });
		try {
			if (req.method === 'OPTIONS') return void res.writeHead(204).end();
			const given = req.headers.authorization ?? '';
			if (!given.startsWith('Bearer ') || !same(given.slice(7), options.token)) return fail(401, 'unauthorized', 'Send the agent token as "Authorization: Bearer <token>".');
			const { pathname, searchParams } = new URL(req.url ?? '/', 'http://agent');
			// What takes minutes goes on after the answer; the app asks for the status meanwhile.
			const later = (job: Promise<unknown>) => void job.catch(() => undefined);
			switch (`${req.method} ${pathname}`) {
				case 'GET /v1/ai':
					return send(200, await ai.status(searchParams.get('fresh') === '1'));
				case 'POST /v1/ai': {
					const use = await readUse(req);
					if (!use) return fail(400, 'bad_request', 'use must be local or claude.');
					await ai.choose(use);
					return send(200, await ai.status());
				}
				case 'POST /v1/ai/claude/install':
					later(ai.claude.install());
					return send(202, await ai.status());
				case 'POST /v1/ai/claude/login':
					if ((await ai.claude.status()).state === 'not_installed') return fail(409, 'not_ready', 'Claude Code is not installed yet.');
					later(ai.claude.login());
					return send(202, { ...(await ai.status()), claude: { state: 'signing_in' } });
				case 'DELETE /v1/ai/claude/login':
					ai.claude.cancelLogin();
					return send(200, await ai.status());
				case 'POST /v1/ai/claude/logout':
					await ai.logout();
					return send(200, await ai.status());
				default:
					return fail(404, 'not_found', `No route ${req.method} ${pathname}.`);
			}
		} catch (error) {
			if (error instanceof NotReady) return fail(409, 'not_ready', error.message);
			return fail(500, 'internal', error instanceof Error ? error.message : String(error));
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port, '127.0.0.1', resolve);
	});
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://127.0.0.1:${port}`,
		port,
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}
