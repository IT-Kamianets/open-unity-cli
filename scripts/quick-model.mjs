/**
 * Makes the local model `openunity-vroom` for the chat that only drives VRoom, from a model that is already downloaded
 * (qwen3.5:4b unless another name is given). It is the same model without the part that reads pictures: that part takes
 * about 0.9 GB of video memory, so on a 4 GB card twice as few layers of the model fit there. Nothing is downloaded and
 * the weights are shared with the original.
 *
 *   npm run quick-model            then start the agent with OPEN_UNITY_MODEL=openunity-vroom
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const from = process.argv[2] ?? 'qwen3.5:4b';
const name = 'openunity-vroom';
const lines = execFileSync('ollama', ['show', from, '--modelfile'], { encoding: 'utf8' }).split(/\r?\n/);
const files = lines.filter((line) => line.startsWith('FROM ')).map((line) => line.slice(5).trim());
if (files.length < 2) throw new Error(`${from} has no picture part to leave out: use it as it is.`);
// The weights are the biggest file, the picture part (the projector) the smaller one.
const weights = files.sort((a, b) => statSync(b).size - statSync(a).size)[0];
const keep = lines.filter((line) => /^(TEMPLATE|RENDERER|PARSER) /.test(line));
const folder = mkdtempSync(join(tmpdir(), 'quick-model-'));
try {
	const file = join(folder, 'Modelfile');
	// A calm model names rooms and pieces as the user did; the defaults (temperature 1, presence penalty 1.5) garble words.
	writeFileSync(file, [`FROM ${weights}`, ...keep, 'PARAMETER temperature 0', 'PARAMETER top_k 20', 'PARAMETER top_p 0.95', ''].join('\n'));
	execFileSync('ollama', ['create', name, '-f', file], { stdio: ['ignore', 'ignore', 'inherit'] });
	console.log(`The model ${name} is ready.`);
} finally {
	rmSync(folder, { recursive: true, force: true });
}
