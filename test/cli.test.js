import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { config } from '../dist/config.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const cli = (args, env = {}) => run(process.execPath, ['dist/cli.js', ...args], { cwd: projectRoot, env: { ...process.env, ...env } });

test('the command prints help and its version', async () => {
	const help = await cli(['--help']);
	assert.match(help.stdout, /^open-unity: /);
	assert.match(help.stdout, /--serve \[--port N\]/);
	assert.match(help.stdout, /--workspaces <folder>/);
	const version = await cli(['--version']);
	assert.equal(version.stdout.trim(), config.version);
	await assert.rejects(cli(['--nope']), (e) => e.code === 2 && /Unknown option --nope/.test(e.stderr));
});

test('--sessions and --projects read the data folder', async () => {
	const home = await mkdtemp(join(tmpdir(), 'cli-home-'));
	try {
		assert.match((await cli(['--sessions', '--home', home])).stdout, /No sessions yet\./);
		assert.match((await cli(['--projects', '--home', home])).stdout, /No projects yet\./);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test('--ai tells which AI answers and switches to the own Claude and back', async () => {
	const home = await mkdtemp(join(tmpdir(), 'cli-ai-'));
	try {
		const ai = async (...args) => (await cli(['--ai', ...args, '--home', home], { OPEN_UNITY_CLAUDE_COMMAND: join(projectRoot, 'test', 'fake-claude.mjs'), OPEN_UNITY_MODEL: 'own-model' })).stdout;
		assert.match(await ai(), /^Answers: ollama, own-model\nYour Claude: not signed in/);
		assert.match(await ai('claude'), /Sign in to your Claude account[^]*Answers: your Claude \(someone@example\.com, pro\)/);
		assert.match(await ai(), /^Answers: your Claude/);
		assert.match(await ai('local'), /^Answers: ollama, own-model\nYour Claude: signed in/);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test('--serve answers the Agent App: kept token, CORS for the app, projects', async () => {
	const home = await mkdtemp(join(tmpdir(), 'cli-serve-'));
	const child = spawn(process.execPath, ['dist/cli.js', '--serve', '--port', '0', '--home', home, '--no-setup', '--cors', 'https://app.example'], {
		cwd: projectRoot,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	try {
		let out = '';
		const url = await new Promise((resolve, reject) => {
			child.stdout.on('data', (d) => {
				out += d;
				const match = /API: (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
				if (match && /Allowed web apps/.test(out)) resolve(match[1]);
			});
			child.on('exit', (code) => reject(new Error(`exited with ${code}: ${out}`)));
		});
		assert.match(out, /Token: in .*token/, 'not printed into logs when there is no terminal');
		// VRoom starts the agent from this file: a trial in another folder leaves the user's own one alone.
		for (let i = 0; i < 50 && !existsSync(join(home, 'agent.json')); i++) await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(JSON.parse(await readFile(join(home, 'agent.json'), 'utf8')).folder, projectRoot.replace(/[\\/]$/, ''));
		assert.match(out, /Allowed web apps: http:\/\/localhost:4200, https:\/\/open-unity\.itkamianets\.com, https:\/\/app\.example/);
		const token = (await readFile(join(home, 'token'), 'utf8')).trim();
		const call = (path, init = {}) => fetch(`${url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: 'http://localhost:4200' } });

		const info = await (await call('/v1/info')).json();
		assert.equal(info.agent.name, config.name);
		assert.equal(info.schemaVersion, '0.2');
		const created = await call('/v1/projects', { method: 'POST', body: JSON.stringify({ name: 'Demo' }) });
		assert.equal(created.status, 201);
		assert.equal(created.headers.get('access-control-allow-origin'), 'http://localhost:4200');
		const list = await (await call('/v1/projects')).json();
		assert.equal(list.projects[0].name, 'Demo');
		const projects = (await cli(['--projects', '--home', home])).stdout;
		assert.match(projects, /Demo  \(0 sessions\)/, 'the terminal sees what the app made');
	} finally {
		child.kill();
		await rm(home, { recursive: true, force: true }).catch(() => undefined);
	}
});
