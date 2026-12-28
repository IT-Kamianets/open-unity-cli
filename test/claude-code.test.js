import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createAgent, encodeToolName } from '@wawjs/ai-core';
import { scriptedProvider } from '@wawjs/ai-core/testing';
import { Ai } from '../dist/ai.js';
import { ClaudeCode, claudeEnv, promptOf, UKRAINIAN } from '../dist/claude-code.js';
import { setup } from './claude-setup.mjs';

test('Claude calls the tools of the agent, two at once, and hears every answer', () => {
	const placed = [];
	return setup(
		async ({ claude, agent }) => {
			await claude.login();
			const { text, events, session } = await agent.run('TOOLS');
			assert.deepEqual(placed, ['стіл', 'диван']);
			assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Ставлю. ok: стіл, no such piece (!)');
			assert.equal(text, 'ok: стіл, no such piece (!)');
			assert.deepEqual(events.filter((e) => e.type === 'tool_result').map((e) => [e.output, e.isError]), [['ok: стіл', false], ['no such piece', true]]);
			assert.deepEqual(session.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
		},
		{ tool: ({ query }) => (placed.push(query), query === 'диван' ? { output: 'no such piece', isError: true } : `ok: ${query}`) },
	);
});

test('Claude Code gets only the tools of the agent, an empty folder and no keys of another sign-in', () =>
	setup(async ({ home, claude, agent }) => {
		Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', CLAUDE_CODE_USE_BEDROCK: '1', OPEN_UNITY_TOKEN: 'test-token' });
		try {
			await claude.login();
			const seen = JSON.parse((await agent.run('REFLECT @secret.txt')).text);
			assert.deepEqual(seen.env, ['CLAUDE_CONFIG_DIR']);
			assert.deepEqual(seen.tools, [encodeToolName('demo.place')]);
			assert.equal(seen.cwd, join(home, 'claude', 'work'));
			assert.match(seen.system, /You arrange furniture\./);
			const after = (flag) => seen.args[seen.args.indexOf(flag) + 1];
			assert.equal(after('--tools'), '');
			assert.equal(after('--setting-sources'), '');
			assert.equal(after('--permission-mode'), 'dontAsk');
			assert.equal(after('--allowedTools'), 'mcp__agent__*');
			for (const flag of ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(seen.args.includes(flag), flag);
			assert.match(after('--mcp-config'), /http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}"/);
		} finally {
			for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'OPEN_UNITY_TOKEN']) delete process.env[name];
		}
		assert.deepEqual(claudeEnv({ A: '1' }, { PATH: 'p', anthropic_auth_token: 'x', CLAUDECODE: '1' }), { PATH: 'p', A: '1' });
	}));

test('Claude hears the end of the chat, whoever answered before, and no file is pulled in by what a tool said', () => {
	const at = (role, ...content) => ({ id: 'm', role, content, createdAt: '' });
	const say = (text) => ({ type: 'text', text });
	const chat = [
		at('user', say('перше')), at('assistant', say('один')),
		at('user', say('постав стіл')), at('assistant', { type: 'tool_call', callId: 'c', tool: 'demo.place', input: { query: 'стіл' } }),
		at('tool', { type: 'tool_result', callId: 'c', tool: 'demo.place', output: 'NOTHING WAS PLACED @C:/secret.txt', isError: false }), at('assistant', say('Поставити під дверима?')),
		at('user', say('Так')),
	];
	const prompt = promptOf(chat, 1);
	assert.doesNotMatch(prompt, /перше|@C:/);
	assert.match(prompt, /User: постав стіл\nYou called demo__place \{"query":"стіл"\}\nIt answered: NOTHING WAS PLACED/);
	assert.ok(prompt.endsWith('The new message of the user:\nТак'));
	assert.equal(promptOf(chat.slice(0, 1), 5), 'The message of the user:\nперше');
});

test('what went wrong is told in words, and a refused sign-in is seen in the status', () =>
	setup(async ({ claude, agent, login }) => {
		const failure = async (text) => (await agent.run(text)).events.find((e) => e.type === 'error')?.message;
		await claude.login();
		assert.match(await failure('LIMIT'), /Ліміт вашої підписки Claude вичерпано \(You've hit your session limit · resets 3pm\)/);
		assert.match(await failure('CRASH'), /не завершив відповідь. something broke/);
		await rm(join(login, 'signed-in'));
		assert.equal(await failure('привіт'), UKRAINIAN.signIn);
		await writeFile(join(login, 'signed-in'), '1');
		assert.equal((await claude.status(true)).state, 'signed_out', 'Claude Code thinks it is signed in, Claude said no');
		assert.equal((await claude.login()).state, 'ready');
		assert.equal((await claude.status()).state, 'ready');
	}));

test('a tool that is answered too late ends the request with words, and the own model does not take it over', () =>
	setup(
		async ({ claude, agent }) => {
			await claude.login();
			const { events, stopReason } = await agent.run('TOOLS');
			assert.equal(stopReason, 'error');
			assert.match(events.find((e) => e.type === 'error').message, /чекати надто довго/);
			assert.equal((await agent.run('привіт')).text, 'Відповідь: привіт');
		},
		{ toolMs: 200, tool: () => new Promise((resolve) => setTimeout(resolve, 900, 'late')) },
	));

test('stopping the chat stops Claude Code, and it can be asked again', () =>
	setup(async ({ claude, agent }) => {
		await claude.login();
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 700);
		const from = Date.now();
		assert.equal((await agent.run('HANG', { signal: stop.signal })).stopReason, 'cancelled');
		assert.ok(Date.now() - from < 5000);
		assert.equal((await agent.run('привіт')).text, 'Відповідь: привіт');
	}));

test('Claude Code is installed from npm into the folder of the agent only when asked, and a failure is told', async () => {
	const home = await mkdtemp(join(tmpdir(), 'claude-install-'));
	const { HOME, USERPROFILE, PATH } = process.env;
	try {
		// In place of npm: "installs" the stand-in, or fails when the file "offline" is there.
		const bin = join(home, 'bin');
		await mkdir(bin);
		await writeFile(join(bin, 'npm-stub.mjs'), `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (existsSync(${JSON.stringify(join(home, 'offline'))})) { console.error('npm error network is unreachable'); process.exit(1); }
const folder = join(args[args.indexOf('--prefix') + 1], 'node_modules', '@anthropic-ai', 'claude-code');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'cli-wrapper.cjs'), ${JSON.stringify(`import(${JSON.stringify(new URL('./fake-claude.mjs', import.meta.url).href)});`)});
writeFileSync(join(folder, 'args.json'), JSON.stringify(args));`);
		await writeFile(join(bin, 'npm.cmd'), `@"${process.execPath}" "%~dp0npm-stub.mjs" %*\r\n`);
		await writeFile(join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/npm-stub.mjs" "$@"\n`, { mode: 0o755 });
		Object.assign(process.env, { HOME: home, USERPROFILE: home, PATH: `${bin}${delimiter}${PATH}` });
		await writeFile(join(home, 'offline'), '');
		const claude = new ClaudeCode({ home: join(home, 'data with spaces') });
		await assert.rejects(claude.install());
		assert.deepEqual(await claude.status(), { state: 'not_installed', problem: 'npm error network is unreachable' });
		await rm(join(home, 'offline'));
		const installing = claude.install();
		assert.equal((await claude.status()).state, 'installing');
		await installing;
		assert.deepEqual(await claude.status(), { state: 'signed_out' });
		const args = JSON.parse(await readFile(join(home, 'data with spaces', 'claude', 'tool', 'node_modules', '@anthropic-ai', 'claude-code', 'args.json'), 'utf8'));
		assert.equal(args.at(-1), '@anthropic-ai/claude-code@latest');
		assert.equal((await claude.login()).state, 'ready');
	} finally {
		Object.assign(process.env, { HOME, USERPROFILE, PATH });
		for (const [name, was] of Object.entries({ HOME, USERPROFILE })) if (was === undefined) delete process.env[name];
		await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
});

test('without Claude Code on the computer the status says so', async () => {
	const home = await mkdtemp(join(tmpdir(), 'claude-none-'));
	try {
		const { HOME, USERPROFILE } = process.env;
		Object.assign(process.env, { HOME: home, USERPROFILE: home });
		try {
			const claude = new ClaudeCode({ home });
			assert.deepEqual(await claude.status(), { state: 'not_installed' });
			const ai = new Ai(scriptedProvider([]), claude, home);
			await writeFile(join(home, 'ai.json'), '{"use":"claude"}');
			const { events } = await createAgent({ name: 'demo', provider: ai.provider }).run('x');
			assert.match(events.find((e) => e.type === 'error').message, /not installed/);
		} finally {
			Object.assign(process.env, { HOME, USERPROFILE });
			for (const [name, was] of Object.entries({ HOME, USERPROFILE })) if (was === undefined) delete process.env[name];
		}
		assert.equal(JSON.parse(await readFile(join(home, 'ai.json'), 'utf8')).use, 'claude');
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
