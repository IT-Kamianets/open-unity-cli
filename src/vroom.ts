/**
 * VRoom tools: put furniture in the apartment of the running VRoom from a chat message. They call the public methods of
 * `ApartmentWallBuilder` (Assets/VRoom/Scripts/ApartmentWallBuilder.Remote.cs in the VRoom project) in the VRoom program or
 * in the open Unity Editor (vroom-game.ts), so VRoom has to be running with a project open and its walls built.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { defineTool, type Tool } from '@wawjs/ai-core';
import { vroomGame, type VRoomGameOptions } from './vroom-game.js';

/** The word about a door that would be blocked, as VRoom counts it. */
const openings = (blocking: string | undefined) => (blocking === 'allow' ? 1 : blocking === 'never' ? 2 : 0);

/** VRoom's "ok: ...", "error: ..." or "ask: ..." as the answer of a tool. */
function reply(answer: string, nothing = 'NOTHING WAS PLACED.'): { output: string; isError?: boolean } {
	if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
	// VRoom needs the user's word first (the best place is in the way of a door): nothing was changed, the model asks the user.
	if (answer.startsWith('ask:')) return { output: `${nothing} ${answer.slice(4).trim()}` };
	return { output: answer.replace(/^error:/, '').trim(), isError: true };
}

/** The lists come as they are; only "error: ..." is a failure. */
const listed = (answer: string) => (answer.startsWith('error:') ? { output: answer.slice(6).trim(), isError: true } : answer);

const VISION_MODEL = process.env.OPEN_UNITY_VISION_MODEL ?? 'qwen2.5vl:3b';
const OLLAMA = process.env.OLLAMA_HOST?.startsWith('http') ? process.env.OLLAMA_HOST : 'http://127.0.0.1:11434';
const VISION_CACHE = join(homedir(), '.open-unity', 'vision-labels.json');

async function loadLabels(): Promise<Record<string, string>> {
	try {
		return JSON.parse(await readFile(VISION_CACHE, 'utf8')) as Record<string, string>;
	} catch {
		return {};
	}
}

/** Shrinks a photo to ~448 px (a full-size one costs the vision model a minute); gives it back unchanged when it cannot. */
async function shrink(photo: Buffer): Promise<Buffer> {
	if (process.platform !== 'win32') return photo;
	const from = join(tmpdir(), `ou-photo-${process.pid}.jpg`);
	const to = join(tmpdir(), `ou-photo-${process.pid}-small.jpg`);
	try {
		await writeFile(from, photo);
		const script =
			'Add-Type -AssemblyName System.Drawing;' +
			`$i=[Drawing.Image]::FromFile('${from}');$s=448/[Math]::Max($i.Width,$i.Height);if($s -gt 1){$s=1};` +
			'$w=[int]($i.Width*$s);$h=[int]($i.Height*$s);$b=New-Object Drawing.Bitmap $w,$h;$g=[Drawing.Graphics]::FromImage($b);' +
			'$g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;$g.DrawImage($i,0,0,$w,$h);' +
			`$b.Save('${to}',[Drawing.Imaging.ImageFormat]::Jpeg);$i.Dispose();$b.Dispose()`;
		await promisify(execFile)('powershell', ['-NoProfile', '-Command', script], { timeout: 20_000 });
		return await readFile(to);
	} catch {
		return photo;
	} finally {
		await Promise.all([rm(from, { force: true }), rm(to, { force: true })]);
	}
}

/** Asks the small vision model what the catalog photo shows (a few English words); null when it cannot say. */
async function seeWhatItIs(imageUrl: string, signal?: AbortSignal): Promise<string | null> {
	try {
		const image = (await shrink(Buffer.from(await (await fetch(imageUrl, { signal })).arrayBuffer()))).toString('base64');
		const response = await fetch(`${OLLAMA}/api/chat`, {
			method: 'POST',
			signal,
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				model: VISION_MODEL,
				stream: false,
				options: { temperature: 0, num_predict: 16, num_ctx: 4096 },
				keep_alive: '2m',
				messages: [
					{
						role: 'user',
						content: 'What single piece of furniture or home fixture is shown (a table, a chair, a bed, an armchair, a sofa, a wardrobe, a nightstand, a fridge, a mirror, a toilet, a bathtub, a shower, a stove, a TV stand, a desk...)? Answer with 1-3 English words, nothing else.',
						images: [image],
					},
				],
			}),
		});
		if (!response.ok) return null;
		const label = (((await response.json()) as { message?: { content?: string } }).message?.content ?? '').trim().replace(/[.\n].*$/s, '').toLowerCase();
		return label && label.length <= 40 ? label : null;
	} catch {
		return null;
	}
}

/**
 * Adds to every catalog line what its photo shows ("model1" -> "model1 [looks like: bed]"). The photos are read once by the
 * vision model and the answers are kept on disk, so the next calls are instant. At most ~90 s are spent on new photos per call.
 */
async function describeByPhotos(list: string, signal?: AbortSignal): Promise<string> {
	const labels = await loadLabels();
	const lines = list.split('\n').map((line) => {
		const at = line.indexOf(' @@');
		return at < 0 ? { text: line, image: '' } : { text: line.slice(0, at), image: line.slice(at + 3).trim() };
	});

	const deadline = Date.now() + 90_000;
	let changed = false;
	for (const line of lines) {
		if (!line.image || labels[line.image] || Date.now() > deadline || signal?.aborted) continue;
		const label = await seeWhatItIs(line.image, signal);
		if (label) {
			labels[line.image] = label;
			changed = true;
		}
	}

	if (changed) {
		await mkdir(dirname(VISION_CACHE), { recursive: true });
		await writeFile(VISION_CACHE, JSON.stringify(labels, null, 1));
	}

	return lines.map((line) => (labels[line.image] ? `${line.text} [photo shows: ${labels[line.image]}]` : line.text)).join('\n');
}

export function vroomTools(options: VRoomGameOptions): Tool[] {
	const game = vroomGame(options);

	/** Opens the project named in the chat (VRoom forgives spellings) when it is not the open one; null when it is fine. */
	async function ensureProject(name: string | undefined, signal?: AbortSignal): Promise<string | null> {
		if (!name || !name.trim()) return null;
		const answer = await game.send({ command: 'ensure', name }, signal);
		return answer.startsWith('ok:') ? null : answer.replace(/^error:/, '').trim();
	}

	return [
		defineTool({
			name: 'vroom.furniture.place',
			description:
				'Puts ONE new piece of furniture in the apartment, in the nearest free place that fits the words.',
			input: {
				type: 'object',
				properties: {
						query: { type: 'string', minLength: 1, description: 'Its name, Ukrainian|English: "стілець|chair"' },
						project: { type: 'string', description: 'NAME of the [VRoom project: NAME] line' },
						x: { type: 'number', description: 'Meters, only when the user gave coordinates' },
						z: { type: 'number', description: 'Meters, only when the user gave coordinates' },
						room: { type: 'string', description: 'The room in the user\'s words' },
						near: { type: 'string', description: 'Where, the whole phrase of the user, "" when not said: "біля вікна", "у куті", "ліворуч від столу"' },
						angle: { type: 'number', description: 'Degrees, only when the user said them' },
						blocking: { type: 'string', enum: ['ask', 'allow', 'never'], description: 'Only after the user answered the question about a door: "так" = allow, "ні" = never' },
					},
				// `near` is required, so a small model cannot quietly drop "біля стіни": without it the call comes back to be corrected.
				required: ['query', 'near'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Put "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; project?: string; room?: string; near?: string; x?: number; z?: number; angle?: number; blocking?: 'ask' | 'allow' | 'never' }, { signal }) => {
					const problem = await ensureProject(input.project, signal);
					if (problem) return { output: problem, isError: true };
					// A small model often fills x and z with 0 next to a room or a place; the user's words win over those numbers.
					const named = Boolean((input.room ?? '').trim() || (input.near ?? '').trim());
					const hasPoint = input.x !== undefined && input.z !== undefined && !named && !(input.x === 0 && input.z === 0);
					// 0 is what a small model writes for "no angle"; a real turn is made with vroom.furniture.rotate.
					const hasAngle = input.angle !== undefined && input.angle !== 0;
				return reply(
					await game.send(
						{
							command: 'place',
							query: input.query,
							room: input.room ?? '',
							near: input.near ?? '',
							...(hasPoint ? { x: input.x as number, z: input.z as number } : {}),
							...(hasAngle ? { angle: input.angle as number } : {}),
							openings: openings(input.blocking),
						},
						signal,
					),
				);
			},
		}),
		defineTool({
			name: 'vroom.projects.list',
			description: 'Lists the apartments of the user and which one is open. Only when the message has no [VRoom project: NAME] line.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				return listed(await game.send({ command: 'projects' }, signal));
			},
		}),
		defineTool({
			name: 'vroom.project.open',
			description: 'Opens an apartment by its name (a part of it is enough). Only when the message has no [VRoom project: NAME] line.',
			input: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'], additionalProperties: false },
			access: ['write'],
			summary: (i: { name: string }) => `Open the VRoom project "${i.name}"`,
			run: async (input: { name: string }, { signal }) => {
				return reply(await game.send({ command: 'open', name: input.name }, signal));
			},
		}),
		defineTool({
			name: 'vroom.furniture.move',
			description:
				'Moves a piece that already stands in the apartment to another room or place. It never adds a piece.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', minLength: 1, description: 'Its name, Ukrainian|English: "стілець|chair"' },
					project: { type: 'string', description: 'NAME of the [VRoom project: NAME] line' },
					room: { type: 'string', description: 'The room in the user\'s words' },
					near: { type: 'string', description: 'Where, the whole phrase of the user, "" when not said: "біля вікна", "у куті", "ліворуч від столу"' },
					from_room: { type: 'string', description: 'The room it stands in now, only when said' },
					turn: { type: 'number', description: 'Degrees to turn it as well, only when asked' },
				},
				required: ['query', 'near'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Move "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; project?: string; room?: string; near?: string; from_room?: string; turn?: number }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				return reply(
					await game.send(
						{ command: 'move', query: input.query, from: input.from_room ?? '', room: input.room ?? '', near: input.near ?? '', ...(input.turn !== undefined ? { turn: input.turn } : {}) },
						signal,
					),
				);
			},
		}),
		defineTool({
			name: 'vroom.furniture.rotate',
			description:
				'Turns a piece where it stands.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', minLength: 1, description: 'Its name, Ukrainian|English: "стілець|chair"' },
					degrees: { type: 'number', description: '90 for "іншим боком" or when no number is said, 180 only for "навпаки", -90 the other way' },
					project: { type: 'string', description: 'NAME of the [VRoom project: NAME] line' },
				},
				required: ['query', 'degrees'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Turn "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; degrees: number; project?: string }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				return reply(await game.send({ command: 'move', query: input.query, from: '', room: '', near: '', turn: input.degrees }, signal));
			},
		}),
		defineTool({
			name: 'vroom.furniture.remove',
			description: 'Removes one piece, or every piece that fits when all is true.',
					input: { type: 'object', properties: { query: { type: 'string', minLength: 1, description: 'Its name, Ukrainian|English: "столи" = "стіл|table", "стільці" = "стілець|chair"' }, all: { type: 'boolean', description: 'true for "всі / все"' }, room: { type: 'string', description: 'The room in the user\'s words' }, project: { type: 'string', description: 'NAME of the [VRoom project: NAME] line' } }, required: ['query'], additionalProperties: false },
			access: ['delete'],
			summary: (i: { query: string }) => `Remove "${i.query}" from the VRoom apartment`,
			run: async (input: { query: string; room?: string; project?: string; all?: boolean }, { signal }) => {
					const problem = await ensureProject(input.project, signal);
					if (problem) return { output: problem, isError: true };
					return reply(await game.send({ command: 'remove', query: input.query, room: input.room ?? '', all: input.all ?? false }, signal));
			},
		}),
		defineTool({
			name: 'vroom.furniture.tidy',
			description:
				'Straightens pieces that stand by another one (chairs by a table): square to it, centred and pushed up.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'The pieces ("стілець|chair"); leave out for everything' },
					room: { type: 'string', description: 'The room in the user\'s words' },
					project: { type: 'string', description: 'NAME of the [VRoom project: NAME] line' },
					blocking: { type: 'string', enum: ['ask', 'allow', 'never'], description: 'Only after the user answered the question about a door: "так" = allow, "ні" = never' },
				},
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query?: string }) => `Straighten "${i.query ?? 'all'}" in the VRoom apartment`,
			run: async (input: { query?: string; room?: string; project?: string; blocking?: 'ask' | 'allow' | 'never' }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				return reply(
					await game.send({ command: 'tidy', query: input.query?.trim() || 'все|all', room: input.room ?? '', openings: openings(input.blocking) }, signal),
					'NOTHING WAS MOVED.',
				);
			},
		}),
		defineTool({
			name: 'vroom.catalog.list',
			description:
				'Lists the models one can place. Only when the user asks what there is.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				const list = reply(await game.send({ command: 'catalog' }, signal));
				if (list.isError) return list;
				return { output: await describeByPhotos(list.output, signal) };
			},
		}),
		defineTool({
			name: 'vroom.furniture.list',
			description: 'Lists the rooms and every piece that stands in the apartment, with its place.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				return listed(await game.send({ command: 'describe' }, signal));
			},
		}),
	];
}
