/**
 * VRoom tools: put furniture in the apartment of the running VRoom game from a chat message. They call the public
 * methods of `ApartmentWallBuilder` (Assets/VRoom/Scripts/ApartmentWallBuilder.Remote.cs in the VRoom project) in the
 * open Unity Editor, so the game has to be running (Play Mode) with a project open and its walls built.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { defineTool, type Tool } from '@wawjs/ai-core';
import { editorClient, UnityError } from '@wawjs/ai-unity';

export interface VRoomOptions {
	project: string;
	command?: string;
	timeoutMs?: number;
}

const cs = (value: string) => `@"${value.replaceAll('"', '""')}"`;
const num = (n: number) => `${Number.isFinite(n) ? n : 0}f`.replace(/^(-?)\./, '$10.');

const FIND = `var b = UnityEngine.Object.FindFirstObjectByType<VRoom.ApartmentWallBuilder>();
if (b == null) return "error: VRoom не запущено. Натисніть Play у Unity, відкрийте проект і побудуйте стіни квартири.";`;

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

export function vroomTools(options: VRoomOptions): Tool[] {
	const client = editorClient(options);
	const text = (value: unknown): string => {
		// The Unity CLI may hand back its whole answer ({ success, result, ... }): the snippet's own value is `result`.
		if (value && typeof value === 'object' && !Array.isArray(value) && 'result' in value) return text((value as { result: unknown }).result);
		return typeof value === 'string' ? value : JSON.stringify(value);
	};

	async function run(code: string, signal?: AbortSignal): Promise<string> {
		try {
			return text(await client.eval(code, signal));
		} catch (error) {
			if (error instanceof UnityError) return `error: ${error.message}`;
			throw error;
		}
	}

	/** Waits for the command that VRoom runs in the background (it downloads the model first). */
	async function result(signal?: AbortSignal): Promise<{ output: string; isError?: boolean }> {
		for (let i = 0; i < 40; i++) {
			// A background Editor updates the game slowly: ask it for an update so the download can go on.
			const status = await run(`${FIND}\nUnityEditor.EditorApplication.QueuePlayerLoopUpdate();\nreturn b.RemoteStatus;`, signal);
			if (status.startsWith('ok:')) return { output: status.slice(3).trim() };
			if (status.startsWith('error:')) return { output: status.slice(6).trim(), isError: true };
			// VRoom needs the user's word first (the best place is in the way of a door): nothing was changed, the model asks the user.
			if (status.startsWith('ask:')) return { output: `NOTHING WAS PLACED. ${status.slice(4).trim()}` };
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		return { output: 'VRoom did not answer in time. The game may be busy or not in Play Mode: tell the user to check the Unity window and try again.', isError: true };
	}

	/** Opens the project named in the chat (VRoom forgives spellings) when it is not the open one; null when it is fine. */
	async function ensureProject(name: string | undefined, signal?: AbortSignal): Promise<string | null> {
		if (!name || !name.trim()) return null;
		const answer = await run(`${FIND}\nb.RemoteEnsureProject(${cs(name)});\nreturn b.RemoteStatus;`, signal);
		return answer.startsWith('ok:') ? null : answer.replace(/^error:/, '').trim();
	}

	return [
		defineTool({
			name: 'vroom.furniture.place',
			description:
				'Puts a piece of furniture in the apartment of the running VRoom game. `query` is the words to look for in the VRoom catalog, separated by | (give the Ukrainian and the English word, for example "крісло|armchair"). The piece goes to the nearest free place around the point (x, z) in meters, or the middle of the apartment when no point is given. VRoom must be in Play Mode with a project open and its walls built.',
			input: {
				type: 'object',
				properties: {
						query: { type: 'string', minLength: 1 },
						project: { type: 'string', description: 'The name from the line [VRoom project: NAME] at the start of the message. VRoom opens that project first when it is not open. Leave out when there is no such line.' },
						x: { type: 'number', description: 'Meters. Only when the user gave coordinates; never 0 as a filler, and never together with room or near.' },
						z: { type: 'number', description: 'Meters. Only when the user gave coordinates; never 0 as a filler, and never together with room or near.' },
						room: { type: 'string', description: 'The room by its name on the plan, as the user said it (for example "Коридор", "Зал", "кухня"). Leave out when the user named no room.' },
						near: { type: 'string', description: 'Where in the room, in the user\'s words: near a window ("біля вікна"), a door, a wall, in a corner, or the middle, or beside something on the side the camera shows: "ліворуч від вікна", "праворуч від столу", "ближче до камери". Pass the whole phrase as the user said it. Leave out when not said.' },
						angle: { type: 'number', description: 'Turn in degrees around the vertical axis. Leave out: by a wall the piece turns its front to the room.' },
						blocking: { type: 'string', enum: ['ask', 'allow', 'never'], description: 'Leave out (= ask). When the tool answers that the best place is in the way of a door or a window and asks you to check with the user: after "так" call again with "allow", after "ні" with "never".' },
					},
				required: ['query'],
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
				const started = await run(
					`${FIND}\nb.RemoteOpenings = ${input.blocking === 'allow' ? 1 : input.blocking === 'never' ? 2 : 0};\nb.RemotePlaceAt(${cs(input.query)}, ${cs(input.room ?? '')}, ${cs(input.near ?? '')}, ${hasPoint ? 'true' : 'false'}, ${num(input.x ?? 0)}, ${num(input.z ?? 0)}, ${num(hasAngle ? (input.angle as number) : 0)}, ${hasAngle ? 'true' : 'false'});\nreturn "started";`,
					signal,
				);
				if (started.startsWith('error:')) return { output: started.slice(6).trim(), isError: true };
				return result(signal);
			},
		}),
		defineTool({
			name: 'vroom.projects.list',
			description: 'Lists the projects (apartments) of the user in VRoom, with the number of walls and which one is open now. Call it before changing anything, and ask the user which project to work on when there are several and they did not name one.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				const answer = await run(`${FIND}\nreturn b.RemoteProjects();`, signal);
				return answer.startsWith('error:') ? { output: answer.slice(6).trim(), isError: true } : answer;
			},
		}),
		defineTool({
			name: 'vroom.project.open',
			description: 'Opens a VRoom project (apartment) by its name, so the next furniture goes into it. The name may be a part of the full name.',
			input: { type: 'object', properties: { name: { type: 'string', minLength: 1 } }, required: ['name'], additionalProperties: false },
			access: ['write'],
			summary: (i: { name: string }) => `Open the VRoom project "${i.name}"`,
			run: async (input: { name: string }, { signal }) => {
				const answer = await run(`${FIND}\nb.RemoteOpenProject(${cs(input.name)});\nreturn b.RemoteStatus;`, signal);
				if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
				return { output: answer.replace(/^error:/, '').trim(), isError: true };
			},
		}),
		defineTool({
			name: 'vroom.furniture.move',
			description:
				'Moves a piece of furniture that already stands in the VRoom apartment (use it for "перемісти", "пересунь", "move"). `query` names the piece. `room` is the room it should end up in and `near` the place in it (near a window, a door, a wall, a corner, the middle), as the user said them; `from_room` only when the user says which room the piece is in now. If there is no free place the piece stays where it was.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', minLength: 1 },
					project: { type: 'string', description: 'The name from the line [VRoom project: NAME] at the start of the message. Leave out when there is no such line.' },
					room: { type: 'string', description: 'The room the piece goes to, as the user said it.' },
					near: { type: 'string', description: 'Where in the room, in the user\'s words ("біля вікна", "у куті", "посередині", "ліворуч від вікна", "праворуч від столу": pass the whole phrase as the user said it).' },
					from_room: { type: 'string', description: 'The room the piece stands in now, only when the user said it.' },
					turn: { type: 'number', description: 'Turn the piece by this many degrees: 90 for "поверни іншим боком" / "розверни" / "поверни" (the other side), 180 for "навпаки", -90 for the other direction. With no room and no near the piece turns where it stands. Leave out when the user did not ask to turn it.' },
				},
				required: ['query'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Move "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; project?: string; room?: string; near?: string; from_room?: string; turn?: number }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				const answer = await run(`${FIND}\nb.RemoteMoveAt(${cs(input.query)}, ${cs(input.from_room ?? '')}, ${cs(input.room ?? '')}, ${cs(input.near ?? '')}, ${num(input.turn ?? 0)}, ${input.turn !== undefined ? 'true' : 'false'});\nreturn b.RemoteStatus;`, signal);
				if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
				return { output: answer.replace(/^error:/, '').trim(), isError: true };
			},
		}),
		defineTool({
			name: 'vroom.furniture.rotate',
			description:
				'Turns a piece of furniture that stands in the VRoom apartment, where it stands (use it for "поверни", "розверни", "повернути іншим боком", "rotate"). `query` names the piece (one plain word, for example "стіл|table"). `degrees` is required: 90 for "іншим боком" or "на 90 градусів", 180 for "навпаки" or "на 180", -90 for the other direction; the number the user says wins. It does not move the piece to another place.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', minLength: 1 },
					degrees: { type: 'number', description: 'How many degrees to turn: 90, 180, -90 or the number the user said.' },
					project: { type: 'string', description: 'The name from the line [VRoom project: NAME]. Leave out when there is no such line.' },
				},
				required: ['query', 'degrees'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Turn "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; degrees: number; project?: string }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				const answer = await run(`${FIND}\nb.RemoteMoveAt(${cs(input.query)}, "", "", "", ${num(input.degrees)}, true);\nreturn b.RemoteStatus;`, signal);
				if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
				return { output: answer.replace(/^error:/, '').trim(), isError: true };
			},
		}),
		defineTool({
			name: 'vroom.furniture.remove',
			description: 'Removes ONE piece of furniture from the VRoom apartment: the last placed one that fits the words (separated by |). When the user names a room ("видали крісло з залу"), pass it in room so only a piece in that room is removed. Pass only the NAME of the piece in query (for example "стіл|table"), never its coordinates. Set all to true when the user says "всі" / "усі" / "all" ("видали всі столи"): then every piece that fits is removed in ONE call. Call it once per request.',
					input: { type: 'object', properties: { query: { type: 'string', minLength: 1 }, all: { type: 'boolean', description: 'true to remove every piece that fits ("видали всі столи"); leave out to remove one.' }, room: { type: 'string', description: 'The room the piece stands in, as the user said it. Leave out when not said.' }, project: { type: 'string', description: 'The name from the line [VRoom project: NAME]. Leave out when there is no such line.' } }, required: ['query'], additionalProperties: false },
			access: ['delete'],
			summary: (i: { query: string }) => `Remove "${i.query}" from the VRoom apartment`,
			run: async (input: { query: string; room?: string; project?: string; all?: boolean }, { signal }) => {
					const problem = await ensureProject(input.project, signal);
					if (problem) return { output: problem, isError: true };
					const answer = await run(`${FIND}\nb.RemoteRemoveIn(${cs(input.query)}, ${cs(input.room ?? '')}, ${input.all ? 'true' : 'false'});\nreturn b.RemoteStatus;`, signal);
				if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
				return { output: answer.replace(/^error:/, '').trim(), isError: true };
			},
		}),
		defineTool({
			name: 'vroom.furniture.tidy',
			description:
				'Straightens furniture that already stands near another piece (chairs by a table): each one is turned square to the nearest edge, front to the neighbour, centred on that edge and pushed up to it. Use it for "вирівняй стільці", "постав рівно", "підсунь стільці до столу", "поправ/підлаштуй стілець", "розстав гарно". Pass the name of the pieces in query ("стілець|chair"), or "все|all" for everything. One call.',
			input: {
				type: 'object',
				properties: {
					query: { type: 'string', description: 'The pieces to straighten ("стілець|chair"). Leave out to straighten everything: do not ask the user.' },
					room: { type: 'string', description: 'The room, as the user said it. Leave out when not said.' },
					project: { type: 'string', description: 'The name from the [VRoom project: NAME] line of the message. Leave out when there is none.' },
					blocking: { type: 'string', enum: ['ask', 'allow', 'never'], description: 'Leave out (= ask). When the tool answers that the best place is in the way of a door or a window and asks you to check with the user: after "так" call again with "allow", after "ні" with "never".' },
				},
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query?: string }) => `Straighten "${i.query ?? 'all'}" in the VRoom apartment`,
			run: async (input: { query?: string; room?: string; project?: string; blocking?: 'ask' | 'allow' | 'never' }, { signal }) => {
				const problem = await ensureProject(input.project, signal);
				if (problem) return { output: problem, isError: true };
				const answer = await run(`${FIND}\nb.RemoteOpenings = ${input.blocking === 'allow' ? 1 : input.blocking === 'never' ? 2 : 0};\nb.RemoteTidy(${cs(input.query?.trim() || 'все|all')}, ${cs(input.room ?? '')});\nreturn b.RemoteStatus;`, signal);
				if (answer.startsWith('ask:')) return { output: `NOTHING WAS MOVED. ${answer.slice(4).trim()}` };
				if (answer.startsWith('ok:')) return { output: answer.slice(3).trim() };
				return { output: answer.replace(/^error:/, '').trim(), isError: true };
			},
		}),
		defineTool({
			name: 'vroom.catalog.list',
			description:
				'Lists every model of the VRoom catalog (one per line: its title and its category and tags). Call it when the user asks for a piece that is not in the short list of the skill (a lamp, a plant, a TV stand...) or asks what there is: then pass the exact title (or its main word) as `query` to vroom.furniture.place.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				const started = await run(`${FIND}\nb.RemoteCatalogList();\nreturn "started";`, signal);
				if (started.startsWith('error:')) return { output: started.slice(6).trim(), isError: true };
				const list = await result(signal);
				if (list.isError) return list;
				return { output: await describeByPhotos(list.output, signal) };
			},
		}),
		defineTool({
			name: 'vroom.furniture.list',
			description: 'Lists the open VRoom project: the walls and every piece of furniture with its place (x, z in meters) and angle.',
			input: { type: 'object', additionalProperties: false },
			access: ['read'],
			run: async (_input: unknown, { signal }) => {
				const answer = await run(`${FIND}\nreturn b.RemoteDescribe();`, signal);
				return answer.startsWith('error:') ? { output: answer.slice(6).trim(), isError: true } : answer;
			},
		}),
	];
}
