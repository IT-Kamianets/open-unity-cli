/** What the tests of the person's own Claude share: an agent with the stand-in for Claude Code. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent, defineTool } from '@wawjs/ai-core';
import { scriptedProvider, textStep } from '@wawjs/ai-core/testing';
import { Ai } from '../dist/ai.js';
import { ClaudeCode, UKRAINIAN } from '../dist/claude-code.js';

const fake = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
const placeTool = (run) =>
	defineTool({
		name: 'demo.place',
		description: 'Places a piece.',
		input: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
		access: ['read'],
		run,
	});

/** An agent whose own model answers "local", with the stand-in for Claude Code. */
export async function setup(run, { local = scriptedProvider(Array.from({ length: 9 }, () => textStep('local'))), tool = ({ query }) => `ok: ${query}`, ...options } = {}) {
	const home = await mkdtemp(join(tmpdir(), 'claude-code-'));
	const claude = new ClaudeCode({ home, command: fake, texts: UKRAINIAN, ...options });
	const ai = new Ai(local, claude, home);
	const agent = createAgent({ name: 'demo', provider: ai.provider, system: 'You arrange furniture.', tools: [placeTool(tool)] });
	try {
		await run({ home, ai, claude, agent, login: join(home, 'claude', 'login') });
	} finally {
		claude.close();
		await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
}
