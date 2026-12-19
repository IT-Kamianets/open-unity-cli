// Speech to text for the voice input of VRoom, run beside the agent: Whisper through transformers.js, on this computer, offline.
//
//   GET  /health                 -> { ok, model, ready }
//   POST /transcribe?lang=uk     -> { text }       body: a WAV file, 16 kHz, mono, 16 bit
//
// It listens on 127.0.0.1 only and asks for the same token as the agent (OPEN_UNITY_TOKEN or ~/.open-unity/token).
// The first start downloads the model (about 240 MB) into the package's cache; later starts load it from there.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PORT = Number(process.env.OPEN_UNITY_STT_PORT || 53014);
const MODEL = process.env.OPEN_UNITY_STT_MODEL || 'onnx-community/whisper-small';
const MAX_BYTES = 16000 * 2 * 60; // one minute of audio is more than a voice command ever needs
const LANGUAGES = { uk: 'ukrainian', en: 'english', ru: 'russian', pl: 'polish', de: 'german' };

const tokenFile = join(homedir(), '.open-unity', 'token');
const token = (process.env.OPEN_UNITY_TOKEN || (existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8') : '')).trim();

let recognizer = null;
let ready = false;

function load() {
	recognizer ??= import('@huggingface/transformers').then(async ({ pipeline }) => {
		const loaded = await pipeline('automatic-speech-recognition', MODEL, { dtype: 'q8' });

		ready = true;
		console.log(`[stt] ${MODEL} is ready`);

		return loaded;
	});

	return recognizer;
}

/** The samples of a 16 kHz mono 16 bit WAV file as floats from -1 to 1. */
function decodeWav(buffer) {
	if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
		throw new Error('The audio is not a WAV file.');
	}

	let offset = 12;
	let format = null;

	while (offset + 8 <= buffer.length) {
		const id = buffer.toString('ascii', offset, offset + 4);
		const size = buffer.readUInt32LE(offset + 4);
		const body = offset + 8;

		if (id === 'fmt ') {
			format = { tag: buffer.readUInt16LE(body), channels: buffer.readUInt16LE(body + 2), rate: buffer.readUInt32LE(body + 4), bits: buffer.readUInt16LE(body + 14) };
		} else if (id === 'data') {
			if (!format || format.tag !== 1 || format.bits !== 16 || format.channels !== 1 || format.rate !== 16000) {
				throw new Error('The WAV must be 16 kHz, mono, 16 bit.');
			}

			const end = Math.min(buffer.length, body + size);
			const samples = new Float32Array(Math.floor((end - body) / 2));

			for (let index = 0; index < samples.length; index++) {
				samples[index] = buffer.readInt16LE(body + index * 2) / 32768;
			}

			return samples;
		}

		offset = body + size + (size % 2);
	}

	throw new Error('The WAV has no audio.');
}

function reply(response, status, body) {
	response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
	response.end(JSON.stringify(body));
}

let turn = Promise.resolve();

const server = http.createServer(async (request, response) => {
	try {
		if (token && request.headers.authorization !== `Bearer ${token}`) {
			return reply(response, 401, { error: 'unauthorized' });
		}

		const url = new URL(request.url ?? '/', 'http://127.0.0.1');

		if (request.method === 'GET' && url.pathname === '/health') {
			return reply(response, 200, { ok: true, model: MODEL, ready });
		}

		if (request.method === 'POST' && url.pathname === '/transcribe') {
			const chunks = [];
			let total = 0;

			for await (const chunk of request) {
				total += chunk.length;

				if (total > MAX_BYTES + 1000) {
					return reply(response, 413, { error: 'The recording is too long.' });
				}

				chunks.push(chunk);
			}

			const samples = decodeWav(Buffer.concat(chunks));
			const language = LANGUAGES[url.searchParams.get('lang') ?? ''];
			// one recording at a time: the live preview and the final text must not run the model together
				let gone = false;
				response.on('close', () => { gone = true; });
				// a request the client has dropped (the live preview, once the recording is over) is skipped instead of run
				const run = turn.then(async () => {
					if (gone) throw new Error('cancelled');

					return (await load())(samples, { ...(language ? { language } : {}), task: 'transcribe' });
				});
				turn = run.catch(() => undefined);
				const output = await run;

			return reply(response, 200, { text: String(output.text ?? '').trim() });
		}

		reply(response, 404, { error: 'not found' });
	} catch (error) {
		reply(response, 500, { error: error instanceof Error ? error.message : String(error) });
	}
});

server.on('error', (error) => {
	// Another copy already listens: nothing to do.
	console.error(`[stt] ${error.message}`);
	process.exit(error.code === 'EADDRINUSE' ? 0 : 1);
});
server.listen(PORT, '127.0.0.1', () => {
	console.log(`[stt] listening on http://127.0.0.1:${PORT}`);
	void load().catch((error) => console.error(`[stt] could not load the model: ${error.message}`));
});
