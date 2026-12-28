import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../dist/agent.js';

const root = fileURLToPath(new URL('..', import.meta.url));

async function markdownFiles(folder) {
	const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true });
	return entries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => join(e.parentPath, e.name));
}

function header(text) {
	const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
	if (!match) return null;
	return Object.fromEntries(
		match[1]
			.split(/\r?\n/)
			.map((line) => /^(\w+):\s*(.+)$/.exec(line))
			.filter(Boolean)
			.map((m) => [m[1], m[2].trim()]),
	);
}

for (const folder of [config.prompts, config.rules, config.skills, config.vroom]) {
	test(`every Markdown file in ${folder}/ has a header with name and description`, async () => {
		const files = await markdownFiles(folder);
		assert.ok(files.length > 0, `${folder}/ has no Markdown files`);
		for (const file of files) {
			const meta = header(await readFile(file, 'utf8'));
			assert.ok(meta, `${file} has no header`);
			assert.ok(meta.name, `${file} has no name`);
			assert.ok(meta.description, `${file} has no description`);
		}
	});
}

test('the command name in package.json matches the agent name', async () => {
	const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
	assert.ok(pkg.bin[config.name], `package.json bin has no "${config.name}" entry`);
});
