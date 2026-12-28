import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryProjectStore, MemorySessionStore } from '@wawjs/ai-core';
import { scriptedProvider, textStep, toolStep } from '@wawjs/ai-core/testing';
import { buildAgent, config, lastTurns } from '../dist/agent.js';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const memory = () => ({ sessions: new MemorySessionStore(), projects: new MemoryProjectStore() });

test('the agent loads its prompts, rules, skills and tools', async () => {
	const agent = buildAgent({ provider: scriptedProvider([]), ...memory() });
	const system = await agent.systemPrompt();
	assert.ok(system.startsWith(`You are ${config.name}`));
	assert.match(system, /You are open-unity, an assistant that creates and edits Unity scenes/);
	assert.match(system, /## scope/);
	assert.match(system, /- unity-scene: Reading and changing/);
	const names = (await agent.info()).tools.map((t) => t.name).sort();
	assert.deepEqual(names, [
		'assetra.download', 'assetra.get', 'assetra.search',
		'files.delete', 'files.edit', 'files.list', 'files.read', 'files.search', 'files.write',
		'skill.read', 'system.info',
		'unity.editor.undo', 'unity.material.set', 'unity.object.create', 'unity.object.delete', 'unity.object.transform', 'unity.scene.read', 'unity.scene.save',
		'vroom.catalog.list', 'vroom.furniture.list', 'vroom.furniture.move', 'vroom.furniture.place', 'vroom.furniture.remove', 'vroom.furniture.rotate', 'vroom.furniture.tidy', 'vroom.project.open', 'vroom.projects.list',
	]);
});

test('the chat that only drives VRoom gets one short instruction and only the VRoom tools', async () => {
	process.env.OPEN_UNITY_VROOM_ONLY = '1';
	try {
		const agent = buildAgent({ provider: scriptedProvider([]), ...memory() });
		const system = await agent.systemPrompt();
		assert.match(system, /You arrange furniture in the apartment open in VRoom/);
		assert.doesNotMatch(system, /Firebase|assetra|# Skills/i);
		const { tools } = await agent.info();
		assert.ok(tools.every((t) => t.name.startsWith('vroom.')), 'only VRoom tools');
		// A local model reads all of this before its first answer: on a small video card every 1000 characters cost seconds.
		const length = system.length + JSON.stringify(tools).length;
		assert.ok(length < 9000, `the instruction and the tools take ${length} characters`);
	} finally {
		delete process.env.OPEN_UNITY_VROOM_ONLY;
	}
});

test('the VRoom chat sends the model only the last three requests, each with its tool calls and answers', () => {
	const chat = [1, 2, 3, 4].flatMap((n) => ['user', 'assistant', 'tool', 'assistant'].map((role) => ({ role, n })));
	assert.deepEqual(lastTurns(chat), chat.slice(4));
	assert.equal(lastTurns(chat.slice(8)).length, 8);
});

test('Firebase tools appear only when credentials are set, and only read by default', async () => {
	const { domainTools } = await import('../dist/agent.js');
	const base = domainTools('.', {}).map((t) => t.name);
	assert.ok(!base.some((n) => n.startsWith('firebase.')));
	const withFirebase = domainTools('.', { OPEN_UNITY_FIREBASE_CREDENTIALS: 'application-default' });
	const names = withFirebase.map((t) => t.name);
	assert.ok(names.some((n) => n.startsWith('firebase.')));
	// Read only: nothing deletes or changes data in Firebase (a storage download writes a local file).
	assert.ok(!names.filter((n) => n.startsWith('firebase.')).some((n) => /\.(set|update|add|delete|upload|create)/.test(n)));
	assert.ok(withFirebase.filter((t) => t.name.startsWith('firebase.')).every((t) => !t.access.includes('delete')));
});

test('a task runs end to end with the workspace tools in the current folder', async () => {
	const provider = scriptedProvider([toolStep('files.list', { path: '.', depth: 1 }), textStep('The project has a package.json.')]);
	const agent = buildAgent({ provider, ...memory(), cwd: projectRoot });
	const result = await agent.run('What is in the project?');
	assert.equal(result.text, 'The project has a package.json.');
	const listing = result.events.find((e) => e.type === 'tool_result');
	assert.equal(listing.isError, false);
	assert.match(listing.output, /package\.json/);
});

test('the workspace tools stay inside the session folder', async () => {
	const provider = scriptedProvider([toolStep('files.read', { path: '../outside.txt' }), textStep('ok')]);
	const agent = buildAgent({ provider, ...memory(), cwd: projectRoot });
	const result = await agent.run('x');
	assert.equal(result.events.find((e) => e.type === 'tool_result').isError, true);
});

test('with workspaces, a project session works in its project folder', async () => {
	const root = await mkdtemp(join(tmpdir(), 'cli-workspaces-'));
	try {
		const provider = scriptedProvider([toolStep('files.write', { path: 'hello.txt', content: 'hi' }), textStep('Written.')]);
		const agent = buildAgent({ provider, ...memory(), workspaces: root });
		const project = await agent.createProject('Demo', { folder: 'demo' });
		const session = await agent.createSession({ projectId: project.id });
		const result = await agent.run('write hello', { session, approve: async () => ({ approved: true }) });
		assert.equal(result.events.find((e) => e.type === 'tool_result').isError, false);
		const { readFile } = await import('node:fs/promises');
		assert.equal(await readFile(join(root, 'demo', 'hello.txt'), 'utf8'), 'hi');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('system.info answers without asking', async () => {
	const provider = scriptedProvider([toolStep('system.info', {}), textStep('ok')]);
	const agent = buildAgent({ provider, ...memory() });
	const result = await agent.run('what computer is this?');
	const call = result.events.find((e) => e.type === 'tool_call');
	assert.equal(call.needsApproval, false);
	assert.match(result.events.find((e) => e.type === 'tool_result').output, /"os"|"platform"/);
});

test('a Unity tool without a ready Editor answers with the reason instead of failing the turn', async () => {
	const provider = scriptedProvider([toolStep('unity.scene.read', {}), textStep('The Editor is not ready.')]);
	const agent = buildAgent({ provider, ...memory(), cwd: projectRoot });
	const result = await agent.run('what is in the scene?');
	const answer = result.events.find((e) => e.type === 'tool_result');
	assert.equal(answer.tool, 'unity.scene.read');
	assert.match(answer.output, /unity|editor|project/i);
	assert.equal(result.text, 'The Editor is not ready.');
	assert.equal(result.stopReason, 'end');
});

test('Unity write tools ask the user first and a refusal changes nothing', async () => {
	const provider = scriptedProvider([toolStep('unity.object.create', { primitive: 'Cube', name: 'Cube' }), textStep('Understood.')]);
	const agent = buildAgent({ provider, ...memory(), cwd: projectRoot });
	let asked = '';
	const result = await agent.run('add a cube', { approve: async (request) => ((asked = request.summary), { approved: false }) });
	assert.ok(asked, 'the user was asked');
	const answer = result.events.find((e) => e.type === 'tool_result');
	assert.equal(answer.isError, true);
});
