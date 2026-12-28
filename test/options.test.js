import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { config } from '../dist/config.js';
import { parseOptions, UsageError } from '../dist/options.js';
import { loadToken } from '../dist/token.js';

const P = config.envPrefix;

test('defaults: chat, the config port and origins, data in ~/.<name>', () => {
	const o = parseOptions([], {});
	assert.equal(o.mode, 'chat');
	assert.equal(o.port, config.port);
	assert.deepEqual(o.corsOrigins, config.corsOrigins);
	assert.equal(o.home, join(homedir(), `.${config.name}`));
	assert.equal(o.tokenFile, join(o.home, 'token'));
	assert.equal(o.provider, config.provider);
	assert.equal(o.setup, true);
	assert.equal(o.workspaces, undefined);
});

test('words are a task; flags and environment fill the rest', () => {
	const o = parseOptions(['fix', 'the', 'tests', '--project', 'Game'], {});
	assert.deepEqual([o.mode, o.task, o.project], ['task', 'fix the tests', 'Game']);

	const s = parseOptions(['--serve', '--port=6000', '--home', 'data', '--workspaces', 'ws', '--cors', 'https://a.example/,https://b.example', '--no-setup'], {
		[`${P}_CORS_ORIGINS`]: 'https://c.example',
		[`${P}_PROVIDER`]: 'Anthropic',
		[`${P}_MODEL`]: 'claude-x',
		[`${P}_TOKEN`]: 't'.repeat(40),
	});
	assert.equal(s.mode, 'serve');
	assert.equal(s.port, 6000);
	assert.equal(s.home, resolve('data'));
	assert.equal(s.workspaces, resolve('ws'));
	assert.deepEqual(s.corsOrigins, [...config.corsOrigins, 'https://c.example', 'https://a.example', 'https://b.example']);
	assert.deepEqual([s.provider, s.model, s.token, s.setup], ['anthropic', 'claude-x', 't'.repeat(40), false]);

	assert.equal(parseOptions(['--serve', '53099'], {}).port, 53099, 'the 0.x form still works');
	assert.equal(parseOptions([], { [`${P}_PORT`]: '7000', [`${P}_HOME`]: 'h' }).port, 7000);
});

test('--ai alone asks which AI answers, with a name it switches', () => {
	assert.equal(parseOptions(['--ai'], {}).mode, 'ai');
	assert.equal(parseOptions(['--ai'], {}).ai, undefined);
	assert.equal(parseOptions(['--ai', 'claude', '--home', 'x'], {}).ai, 'claude');
	assert.equal(parseOptions(['--ai=local'], {}).ai, 'local');
	assert.equal(parseOptions(['--ai', '--home', 'x'], {}).ai, undefined);
});

test('mistakes are usage errors', () => {
	for (const args of [['--port'], ['--serve', '--setup'], ['--nope'], ['--serve', 'task'], ['--port', '99999'], ['--ai', 'gpt'], ['--ai', 'claude', '--serve']]) {
		assert.throws(() => parseOptions(args, {}), UsageError, args.join(' '));
	}
	assert.throws(() => parseOptions([], { [`${P}_PROVIDER`]: 'gpt' }), UsageError);
});

test('the token is kept in its file, owner only, and replaced on request', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'cli-token-'));
	try {
		const tokenFile = join(dir, 'nested', 'token');
		const first = await loadToken({ tokenFile });
		assert.ok(first.length >= 40);
		assert.equal(await loadToken({ tokenFile }), first, 'the same token after a restart');
		assert.equal((await readFile(tokenFile, 'utf8')).trim(), first);
		if (process.platform !== 'win32') assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
		assert.equal(await loadToken({ tokenFile, token: 'x'.repeat(40) }), 'x'.repeat(40), 'the environment wins');
		const renewed = await loadToken({ tokenFile }, true);
		assert.notEqual(renewed, first);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
