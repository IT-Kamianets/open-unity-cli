/**
 * VRoom tools: put furniture in the apartment of the running VRoom game from a chat message. They call the public
 * methods of `ApartmentWallBuilder` (Assets/VRoom/Scripts/ApartmentWallBuilder.Remote.cs in the VRoom project) in the
 * open Unity Editor, so the game has to be running (Play Mode) with a project open and its walls built.
 */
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
						x: { type: 'number' },
						z: { type: 'number' },
						room: { type: 'string', description: 'The room by its name on the plan, as the user said it (for example "Коридор", "Зал", "кухня"). Leave out when the user named no room.' },
						near: { type: 'string', description: 'Where in the room, in the user\'s words: near a window ("біля вікна"), a door, a wall, in a corner, or the middle, or beside something on the side the camera shows: "ліворуч від вікна", "праворуч від столу", "ближче до камери". Pass the whole phrase as the user said it. Leave out when not said.' },
						angle: { type: 'number', description: 'Turn in degrees around the vertical axis. Leave out: by a wall the piece turns its front to the room.' },
					},
				required: ['query'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Put "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; project?: string; room?: string; near?: string; x?: number; z?: number; angle?: number }, { signal }) => {
					const problem = await ensureProject(input.project, signal);
					if (problem) return { output: problem, isError: true };
					const hasPoint = input.x !== undefined && input.z !== undefined;
				const started = await run(
					`${FIND}\nb.RemotePlaceAt(${cs(input.query)}, ${cs(input.room ?? '')}, ${cs(input.near ?? '')}, ${hasPoint ? 'true' : 'false'}, ${num(input.x ?? 0)}, ${num(input.z ?? 0)}, ${num(input.angle ?? 0)}, ${input.angle !== undefined ? 'true' : 'false'});\nreturn "started";`,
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
