// Stands in for Claude Code in the tests: the same commands, the same lines on stdout, the tools over the same MCP address.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const signedIn = join(process.env.CLAUDE_CONFIG_DIR, 'signed-in');
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const value = (flag) => args[args.indexOf(flag) + 1];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (args[0] === 'auth') {
	if (args[1] === 'status') {
		const loggedIn = existsSync(signedIn);
		console.log(JSON.stringify(loggedIn ? { loggedIn, authMethod: 'claude.ai', email: 'someone@example.com', subscriptionType: 'pro' } : { loggedIn, authMethod: 'none' }, null, 2));
		process.exit(loggedIn ? 0 : 1);
	}
	if (args[1] === 'logout') rmSync(signedIn, { force: true });
	if (args[1] === 'login') {
		console.log('Opening browser to sign in…\nIf the browser did not open, visit: https://claude.example/oauth/authorize?code=true');
		await sleep(Number(readIf('login-ms') || 300));
		if (readIf('login-fails')) {
			console.log('Login failed: the page was closed');
			process.exit(1);
		}
		writeFileSync(signedIn, '1');
	}
	process.exit(0);
}

function readIf(name) {
	const file = join(process.env.CLAUDE_CONFIG_DIR, name);
	return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
const { url } = JSON.parse(value('--mcp-config')).mcpServers.agent;
let id = 0;
async function rpc(method, params) {
	const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
	const text = await res.text();
	const body = JSON.parse(text.startsWith('{') ? text : /^data: (.*)$/m.exec(text)[1]);
	return body.result ?? body.error;
}

const usage = { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 0, output_tokens: 7 };
let message = 0;
function text(words) {
	const event = (e) => say({ type: 'stream_event', event: e, parent_tool_use_id: null });
	event({ type: 'message_start', message: { id: `msg_${++message}` } });
	event({ type: 'content_block_start', content_block: { type: 'text', text: '' } });
	for (const piece of words.match(/.{1,6}/gsu)) event({ type: 'content_block_delta', delta: { type: 'text_delta', text: piece } });
	say({ type: 'assistant', message: { id: `msg_${message}`, content: [{ type: 'text', text: words }] }, parent_tool_use_id: null });
}
const result = (more = {}) => say({ type: 'result', subtype: 'success', is_error: false, result: 'x', usage, ...more });

await rpc('initialize', { protocolVersion: '2025-11-25' });
const { tools } = await rpc('tools/list', {});
say({ type: 'system', subtype: 'init', tools: tools.map((t) => `mcp__agent__${t.name}`) });
const now = prompt.slice(prompt.lastIndexOf('of the user:\n') + 13);

if (!existsSync(signedIn)) {
	say({ type: 'assistant', message: { id: 'none', model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, error: 'authentication_failed' });
	result({ is_error: true, result: 'Not logged in · Please run /login' });
	process.exitCode = 1;
} else if (now.includes('LIMIT')) result({ is_error: true, result: "You've hit your session limit · resets 3pm" });
else if (now.includes('CRASH')) {
	console.error('something broke');
	process.exitCode = 3;
} else if (now.includes('HANG')) await sleep(60_000);
else if (now.includes('REFLECT')) {
	const env = Object.keys(process.env).filter((key) => /^(ANTHROPIC|CLAUDE|OPEN_UNITY)/.test(key));
	text(JSON.stringify({ args, prompt, env, cwd: process.cwd(), system: readFileSync(value('--system-prompt-file'), 'utf8'), tools: tools.map((t) => t.name) }));
	result();
} else if (now.includes('TOOLS')) {
	text('Ставлю. ');
	const place = (query) => rpc('tools/call', { name: 'demo__place', arguments: { query } });
	// Two calls at once, as Claude does for two pieces of furniture.
	for (const index of [1, 2]) say({ type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type: 'tool_use', name: 'mcp__agent__demo__place' } } });
	const answers = await Promise.all([place('стіл'), place('диван')]);
	text(answers.map((a) => `${a.content[0].text}${a.isError ? ' (!)' : ''}`).join(', '));
	result();
} else {
	text(`Відповідь: ${now}`);
	result();
}
