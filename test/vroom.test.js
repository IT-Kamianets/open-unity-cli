import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnityError } from '@wawjs/ai-unity';
import { vroomTools } from '../dist/vroom.js';

const KEY = 'k'.repeat(64);

/** A stand-in for the built VRoom: takes the commands the way AgentLink.cs does. */
async function program(answers = {}) {
	const commands = [];
	const server = createServer((request, response) => {
		if (request.headers.authorization !== `Bearer ${KEY}`) return void response.writeHead(401).end('error: The key is wrong.');
		if (request.url === '/hello') return void response.end('vroom');
		let body = '';
		request.on('data', (part) => (body += part)).on('end', () => {
			const command = JSON.parse(body);
			commands.push(command);
			response.end(answers[command.command] ?? 'ok: Готово.');
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	return { port: server.address().port, commands, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** A stand-in for the Unity Editor: remembers the C# it was given. */
function editor(answer) {
	const snippets = [];
	return { snippets, eval: async (code) => (snippets.push(code), answer(code)) };
}
const closed = () => editor(() => { throw new UnityError('No Unity Editor instances found.', 'STATUS_NO_INSTANCES'); });

async function withAddress(address, run) {
	const folder = await mkdtemp(join(tmpdir(), 'vroom-'));
	const addressFile = join(folder, 'vroom-app.json');
	if (address) await writeFile(addressFile, JSON.stringify(address));
	try {
		await run(addressFile);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}
const call = (options, name, input) => vroomTools({ project: '.', ...options }).find((tool) => tool.name === name).run(input, { signal: new AbortController().signal });

test('the VRoom program takes the commands without the Unity Editor', async () => {
	const vroom = await program({ remove: 'ok: Прибрано «Крісло».', describe: 'Проект «1»: крісло' });
	const unity = closed();
	await withAddress({ port: vroom.port, key: KEY }, async (addressFile) => {
		const options = { addressFile, editor: unity };
		assert.deepEqual(await call(options, 'vroom.furniture.remove', { query: 'крісло|armchair', room: 'вітальня', project: '1' }), { output: 'Прибрано «Крісло».' });
		await call(options, 'vroom.furniture.place', { query: 'стіл|table', near: 'біля "вікна"', x: 0, z: 0, angle: 0 });
		await call(options, 'vroom.furniture.place', { query: 'стіл|table', near: '', x: 1.5, z: 2, blocking: 'allow' });
		await call(options, 'vroom.furniture.move', { query: 'стіл|table', near: 'у куті', room: 'кухня' });
		await call(options, 'vroom.furniture.rotate', { query: 'стіл|table', degrees: 90 });
		assert.equal(await call(options, 'vroom.furniture.list', {}), 'Проект «1»: крісло');
	});
	await vroom.close();
	assert.deepEqual(vroom.commands, [
		{ command: 'ensure', name: '1' },
		{ command: 'remove', query: 'крісло|armchair', room: 'вітальня', all: false },
		{ command: 'place', query: 'стіл|table', room: '', near: 'біля "вікна"', openings: 0 },
		{ command: 'place', query: 'стіл|table', room: '', near: '', x: 1.5, z: 2, openings: 1 },
		{ command: 'move', query: 'стіл|table', from: '', room: 'кухня', near: 'у куті' },
		{ command: 'move', query: 'стіл|table', from: '', room: '', near: '', turn: 90 },
		{ command: 'describe' },
	]);
	assert.equal(unity.snippets.length, 0, 'the Editor is not asked');
});

test('a question of VRoom and its errors reach the model', async () => {
	const vroom = await program({ place: 'ask: Стіл стане перед дверима. Поставити?', tidy: 'ask: Поставити?', move: 'error: Немає такого.' });
	await withAddress({ port: vroom.port, key: KEY }, async (addressFile) => {
		const options = { addressFile, editor: closed() };
		assert.deepEqual(await call(options, 'vroom.furniture.place', { query: 'стіл', near: '' }), { output: 'NOTHING WAS PLACED. Стіл стане перед дверима. Поставити?' });
		assert.deepEqual(await call(options, 'vroom.furniture.tidy', {}), { output: 'NOTHING WAS MOVED. Поставити?' });
		assert.deepEqual(await call(options, 'vroom.furniture.move', { query: 'стіл', near: '' }), { output: 'Немає такого.', isError: true });
	});
	await vroom.close();
});

test('without the program the commands go to the Unity Editor as before', async () => {
	let polls = 0;
	const unity = editor((code) => (code.includes('RemotePlaceAt') ? 'started' : code.includes('QueuePlayerLoopUpdate') ? (++polls < 2 ? 'working' : 'ok: Поставлено.') : { success: true, result: 'ok: Прибрано.' }));
	await withAddress(null, async (addressFile) => {
		const options = { addressFile, editor: unity };
		assert.deepEqual(await call(options, 'vroom.furniture.place', { query: 'стіл "дуб"', near: 'біля вікна', x: 1, z: 2 }), { output: 'Поставлено.' });
		assert.deepEqual(await call(options, 'vroom.furniture.remove', { query: 'стіл', all: true }), { output: 'Прибрано.' });
	});
	assert.match(unity.snippets[0], /b\.RemoteOpenings = 0;\nb\.RemotePlaceAt\(@"стіл ""дуб""", @"", @"біля вікна", false, 0f, 0f, 0f, false\);/);
	assert.match(unity.snippets.at(-1), /b\.RemoteRemoveIn\(@"стіл", @"", true\);\nreturn b\.RemoteStatus;/);
});

test('a message from VRoom in the Editor goes to the Editor, and to the program once the Editor is closed', async () => {
	const vroom = await program();
	await withAddress({ port: vroom.port, key: KEY, editor: true }, async (addressFile) => {
		const unity = editor((code) => (code.includes('return "here"') ? 'here' : 'ok: У редакторі.'));
		assert.deepEqual(await call({ addressFile, editor: unity }, 'vroom.furniture.remove', { query: 'стіл' }), { output: 'У редакторі.' });
		assert.equal(vroom.commands.length, 0);
		assert.deepEqual(await call({ addressFile, editor: closed() }, 'vroom.furniture.remove', { query: 'стіл' }), { output: 'Готово.' });
		assert.equal(vroom.commands.length, 1);
	});
	await vroom.close();
});

test('with nothing open the user hears to open VRoom, also after a crash that left the old address', async () => {
	const vroom = await program();
	await vroom.close();
	for (const address of [null, { port: vroom.port, key: KEY }, { port: 'x' }]) {
		await withAddress(address, async (addressFile) => {
			const answer = await call({ addressFile, editor: closed() }, 'vroom.furniture.remove', { query: 'стіл' });
			assert.equal(answer.isError, true);
			assert.match(answer.output, /VRoom не запущено\. Відкрийте програму VRoom/);
		});
	}
});
