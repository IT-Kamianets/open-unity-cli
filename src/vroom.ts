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
	const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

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
		for (let i = 0; i < 90; i++) {
			// A background Editor updates the game slowly: ask it for an update so the download can go on.
			const status = await run(`${FIND}\nUnityEditor.EditorApplication.QueuePlayerLoopUpdate();\nreturn b.RemoteStatus;`, signal);
			if (status.startsWith('ok:')) return { output: status.slice(3).trim() };
			if (status.startsWith('error:')) return { output: status.slice(6).trim(), isError: true };
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		return { output: 'VRoom did not finish in time. Check the game window.', isError: true };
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
					x: { type: 'number' },
					z: { type: 'number' },
					room: { type: 'string', description: 'The room by its name on the plan, as the user said it (for example "Коридор", "Зал", "кухня"). Leave out when the user named no room.' },
						near: { type: 'string', description: 'Where in the room, in the user\'s words: near a window ("біля вікна"), a door, a wall, in a corner, or the middle. Leave out when not said.' },
						angle: { type: 'number', description: 'Turn in degrees around the vertical axis. Leave out: by a wall the piece turns its front to the room.' },
				},
				required: ['query'],
				additionalProperties: false,
			},
			access: ['write'],
			summary: (i: { query: string }) => `Put "${i.query}" in the VRoom apartment`,
			run: async (input: { query: string; room?: string; near?: string; x?: number; z?: number; angle?: number }, { signal }) => {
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
			name: 'vroom.furniture.remove',
			description: 'Removes the last placed piece of furniture whose title contains one of the words (separated by |) from the VRoom apartment.',
			input: { type: 'object', properties: { query: { type: 'string', minLength: 1 } }, required: ['query'], additionalProperties: false },
			access: ['delete'],
			summary: (i: { query: string }) => `Remove "${i.query}" from the VRoom apartment`,
			run: async (input: { query: string }, { signal }) => {
				const answer = await run(`${FIND}\nb.RemoteRemove(${cs(input.query)});\nreturn b.RemoteStatus;`, signal);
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
