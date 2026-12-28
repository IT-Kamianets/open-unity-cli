/**
 * The running VRoom the furniture commands go to. There are two ways in:
 * - the built program (VRoom.exe) listens on this computer itself (AgentLink.cs in the VRoom project) and writes its address and
 *   a key to ~/.open-unity/vroom-app.json: no Unity is needed;
 * - in the Unity Editor (Play Mode) the same public methods of `ApartmentWallBuilder` are called through the Editor.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { editorClient, UnityError } from '@wawjs/ai-unity';

/** What VRoom can be told. `openings`: 0 = ask when a door would be blocked, 1 = allowed, 2 = never. */
export type VRoomCommand =
	| { command: 'place'; query: string; room: string; near: string; x?: number; z?: number; angle?: number; openings: 0 | 1 | 2 }
	| { command: 'move'; query: string; from: string; room: string; near: string; turn?: number }
	| { command: 'remove'; query: string; room: string; all: boolean }
	| { command: 'tidy'; query: string; room: string; openings: 0 | 1 | 2 }
	| { command: 'ensure'; name: string }
	| { command: 'open'; name: string }
	| { command: 'catalog' }
	| { command: 'projects' }
	| { command: 'describe' };

export interface VRoomGame {
	/** Does the command and gives VRoom's own answer: "ok: ...", "error: ...", "ask: ..." or plain text for the lists. */
	send(command: VRoomCommand, signal?: AbortSignal): Promise<string>;
}

export interface VRoomGameOptions {
	project: string;
	command?: string;
	timeoutMs?: number;
	/** Where the built VRoom writes its address (tests use their own). */
	addressFile?: string;
	/** The Unity Editor (tests use their own). */
	editor?: { eval(code: string, signal?: AbortSignal): Promise<unknown> };
}

const NOT_RUNNING = 'error: VRoom не запущено. Відкрийте програму VRoom (або натисніть Play у Unity) і відкрийте свій проєкт.';
const FIND = `var b = UnityEngine.Object.FindFirstObjectByType<VRoom.ApartmentWallBuilder>();
if (b == null) return "${NOT_RUNNING}";`;

/** What the Unity CLI says when there is no Editor to talk to. */
const NO_EDITOR = new Set(['STATUS_NO_INSTANCES', 'EDITOR_NOT_RUNNING', 'CLI_MISSING']);

const cs = (value: string) => `@"${value.replaceAll('"', '""')}"`;
const num = (n: number) => `${Number.isFinite(n) ? n : 0}f`.replace(/^(-?)\./, '$10.');
const bool = (value: boolean) => (value ? 'true' : 'false');

/** The C# line of a command, and where its answer is: `later` = VRoom works in the background, `status` = at once, `text` = it returns it. */
function snippet(c: VRoomCommand): { code: string; answer: 'later' | 'status' | 'text' } {
	switch (c.command) {
		case 'place': {
			const point = c.x !== undefined && c.z !== undefined;
			return {
				code: `b.RemoteOpenings = ${c.openings};\nb.RemotePlaceAt(${cs(c.query)}, ${cs(c.room)}, ${cs(c.near)}, ${bool(point)}, ${num(c.x ?? 0)}, ${num(c.z ?? 0)}, ${num(c.angle ?? 0)}, ${bool(c.angle !== undefined)});`,
				answer: 'later',
			};
		}
		case 'move':
			return { code: `b.RemoteMoveAt(${cs(c.query)}, ${cs(c.from)}, ${cs(c.room)}, ${cs(c.near)}, ${num(c.turn ?? 0)}, ${bool(c.turn !== undefined)});`, answer: 'status' };
		case 'remove':
			return { code: `b.RemoteRemoveIn(${cs(c.query)}, ${cs(c.room)}, ${bool(c.all)});`, answer: 'status' };
		case 'tidy':
			return { code: `b.RemoteOpenings = ${c.openings};\nb.RemoteTidy(${cs(c.query)}, ${cs(c.room)});`, answer: 'status' };
		case 'ensure':
			return { code: `b.RemoteEnsureProject(${cs(c.name)});`, answer: 'status' };
		case 'open':
			return { code: `b.RemoteOpenProject(${cs(c.name)});`, answer: 'status' };
		case 'catalog':
			return { code: 'b.RemoteCatalogList();', answer: 'later' };
		case 'projects':
			return { code: 'return b.RemoteProjects();', answer: 'text' };
		case 'describe':
			return { code: 'return b.RemoteDescribe();', answer: 'text' };
	}
}

const text = (value: unknown): string => {
	// The Unity CLI may hand back its whole answer ({ success, result, ... }): the snippet's own value is `result`.
	if (value && typeof value === 'object' && !Array.isArray(value) && 'result' in value) return text((value as { result: unknown }).result);
	return typeof value === 'string' ? value : JSON.stringify(value);
};

interface Address {
	port: number;
	key: string;
	/** The last message came from VRoom in the Unity Editor: it goes first while it runs. */
	editor?: boolean;
}

export function vroomGame(options: VRoomGameOptions): VRoomGame {
	const client = options.editor ?? editorClient(options);
	const addressFile = options.addressFile ?? join(homedir(), '.open-unity', 'vroom-app.json');

	async function evaluate(code: string, signal?: AbortSignal): Promise<string> {
		try {
			return text(await client.eval(`${FIND}\n${code}`, signal));
		} catch (error) {
			// No Unity on this computer, or it is closed: the user needs to hear about VRoom, not about the Editor.
			if (error instanceof UnityError) return NO_EDITOR.has(error.code ?? '') ? NOT_RUNNING : `error: ${error.message}`;
			throw error;
		}
	}

	async function throughEditor(command: VRoomCommand, signal?: AbortSignal): Promise<string> {
		const { code, answer } = snippet(command);
		if (answer === 'text') return evaluate(code, signal);
		if (answer === 'status') return evaluate(`${code}\nreturn b.RemoteStatus;`, signal);
		const started = await evaluate(`${code}\nreturn "started";`, signal);
		if (started.startsWith('error:')) return started;
		for (let i = 0; i < 40; i++) {
			// A background Editor updates the game slowly: ask it for an update so the download can go on.
			const status = await evaluate('UnityEditor.EditorApplication.QueuePlayerLoopUpdate();\nreturn b.RemoteStatus;', signal);
			if (/^(ok|error|ask):/.test(status)) return status;
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		return 'error: VRoom did not answer in time. The game may be busy or not in Play Mode: tell the user to check the Unity window and try again.';
	}

	/** The built VRoom that is open now, or null. A file left by a program that crashed names a port where nobody answers. */
	async function openProgram(signal?: AbortSignal): Promise<Address | null> {
		try {
			const address = JSON.parse(await readFile(addressFile, 'utf8')) as Address;
			if (!Number.isInteger(address.port) || typeof address.key !== 'string') return null;
			const hello = await fetch(`http://127.0.0.1:${address.port}/hello`, {
				headers: { authorization: `Bearer ${address.key}` },
				signal: AbortSignal.any([AbortSignal.timeout(3000), ...(signal ? [signal] : [])]),
			});
			return hello.ok && (await hello.text()) === 'vroom' ? address : null;
		} catch {
			signal?.throwIfAborted();
			return null;
		}
	}

	async function throughProgram(address: Address, command: VRoomCommand, signal?: AbortSignal): Promise<string> {
		try {
			const response = await fetch(`http://127.0.0.1:${address.port}/command`, {
				method: 'POST',
				headers: { authorization: `Bearer ${address.key}`, 'content-type': 'application/json' },
				body: JSON.stringify(command),
				signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
			});
			return await response.text();
		} catch {
			signal?.throwIfAborted();
			return 'error: VRoom закрили або він не відповідає. Відкрийте його і повторіть.';
		}
	}

	return {
		async send(command, signal) {
			const program = await openProgram(signal);
			if (!program) return throughEditor(command, signal);
			// Both are open and the message came from the Editor: it is asked first, and nothing is done twice.
			if (program.editor && (await evaluate('return "here";', signal)) === 'here') return throughEditor(command, signal);
			return throughProgram(program, command, signal);
		},
	};
}
