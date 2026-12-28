import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scriptedProvider, textStep, toolStep } from '@wawjs/ai-core/testing';
import { Ai, serveAi } from '../dist/ai.js';
import { setup } from './claude-setup.mjs';

test('the own model answers until the person signs in to Claude; then Claude does, and the choice stays', () =>
	setup(async ({ home, ai, claude, agent }) => {
		assert.equal(ai.use, 'local');
		assert.equal((await agent.run('привіт')).text, 'local');
		assert.deepEqual(await claude.status(true), { state: 'signed_out' });
		await assert.rejects(ai.choose('claude'), /Sign in to Claude first/);
		const changes = [];
		ai.onUse = (use) => changes.push(use);
		const waiting = claude.login();
		assert.equal((await claude.status()).state, 'signing_in');
		assert.equal((await waiting).state, 'ready');
		assert.deepEqual(await ai.status(), { use: 'claude', local: { provider: 'scripted', model: ai.local.model }, claude: { state: 'ready', email: 'someone@example.com', plan: 'pro' } });
		const answer = await agent.run('привіт');
		assert.equal(answer.text, 'Відповідь: привіт');
		assert.deepEqual(answer.events.at(-1).usage, { inputTokens: 15, outputTokens: 7 });
		assert.equal((await agent.info()).model, 'sonnet');
		assert.equal(new Ai(ai.local, claude, home).use, 'claude', 'after a restart too');
		await ai.choose('local');
		assert.equal((await agent.run('ще раз')).text, 'local');
		await ai.choose('claude');
		await ai.logout();
		assert.equal(ai.use, 'local');
		assert.equal((await claude.status()).state, 'signed_out');
		assert.deepEqual(changes, ['claude', 'local', 'claude', 'local']);
	}));

test('switching in the middle of a request changes only the next one', async () => {
	let switchNow;
	await setup(
		async ({ ai, claude, agent }) => {
			await claude.login();
			switchNow = () => ai.choose('local');
			assert.match((await agent.run('TOOLS')).text, /ok: стіл, ok: диван/, 'Claude finishes what it began');
			assert.equal(ai.use, 'local');
			switchNow = () => ai.choose('claude');
			assert.equal((await agent.run('постав')).text, 'local done', 'and so does the own model');
			assert.equal(ai.use, 'claude');
		},
		{ local: scriptedProvider([toolStep('demo.place', { query: 'x' }), textStep('local done')]), tool: async ({ query }) => (await switchNow(), `ok: ${query}`) },
	);
});

test('the app drives the choice over HTTP: a token is needed, the sign-in can be cancelled and can fail', () =>
	setup(async ({ ai, claude, login }) => {
		const server = await serveAi(ai, { port: 0, token: 'right', corsOrigins: ['https://app.example'] });
		const call = async (method, path, body, token = 'right') => {
			const res = await fetch(`${server.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, origin: 'https://other.example' }, body: body && JSON.stringify(body) });
			assert.equal(res.headers.get('access-control-allow-origin'), null);
			return { status: res.status, body: await res.json() };
		};
		const until = async (state) => {
			for (let i = 0; i < 100; i++) {
				const { body } = await call('GET', '/v1/ai');
				if (body.claude.state === state) return body;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			throw new Error(`never ${state}`);
		};
		try {
			assert.equal((await call('GET', '/v1/ai', undefined, 'wrong')).status, 401);
			assert.equal((await call('POST', '/v1/ai', { use: 'claude' })).status, 409);
			assert.equal((await call('POST', '/v1/ai', { use: 'x' })).status, 400);
			assert.equal((await call('GET', '/v1/other')).status, 404);

			await writeFile(join(login, 'login-ms'), '30000');
			assert.equal((await call('POST', '/v1/ai/claude/login')).body.claude.state, 'signing_in');
			await new Promise((resolve) => setTimeout(resolve, 400));
			await call('DELETE', '/v1/ai/claude/login');
			assert.deepEqual((await until('signed_out')).claude, { state: 'signed_out' }, 'cancelled, not failed');

			await writeFile(join(login, 'login-ms'), '50');
			await writeFile(join(login, 'login-fails'), '1');
			await call('POST', '/v1/ai/claude/login');
			assert.equal((await until('signed_out')).claude.problem, 'Login failed: the page was closed');

			await rm(join(login, 'login-fails'));
			await call('POST', '/v1/ai/claude/login');
			assert.deepEqual(await until('ready'), { use: 'claude', local: { provider: 'scripted', model: ai.local.model }, claude: { state: 'ready', email: 'someone@example.com', plan: 'pro' } });
			assert.equal((await call('POST', '/v1/ai', { use: 'local' })).body.use, 'local');
			assert.equal((await call('POST', '/v1/ai/claude/logout')).body.claude.state, 'signed_out');
			assert.ok(!existsSync(join(login, 'signed-in')));
		} finally {
			server.close();
		}
	}));
