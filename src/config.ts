/**
 * Everything that makes this agent yours and that `npm run rename -- <name>` changes. Keep agent
 * settings here so a new agent from the starter only edits this file, its Markdown and its tools.
 */
export const config = {
	/** The command name, also the data folder (~/.<name>) and the agent name apps see. */
	name: 'open-unity',
	version: '0.1.0',
	description: 'an AI agent that creates and edits Unity scenes from plain text, runs on the user computer with a local Ollama model',
	/** Environment variables start with this: OPEN_UNITY_PROVIDER, OPEN_UNITY_MODEL, OPEN_UNITY_PORT and so on. */
	envPrefix: 'OPEN_UNITY',
	/** Where `--serve` listens unless told otherwise. The Agent App starter suggests this address. */
	port: 53013,
	/** Web apps allowed to call the API from a browser: the openUnity app in development and deployed. */
	corsOrigins: ['http://localhost:4200', 'https://open-unity.itkamianets.com'],
	/** The model provider unless <PREFIX>_PROVIDER says otherwise: 'ollama' (local) or 'anthropic' (Claude). */
	provider: 'ollama' as 'ollama' | 'anthropic',
	/**
	 * The workspace tools from ai-workspace: files and commands in the folder of the session. Writes,
	 * deletes and commands always ask the user first. Set readOnly to offer only the read tools.
	 */
	workspace: { readOnly: false, commands: false },
	/** Unity: the project folder comes from OPEN_UNITY_PROJECT, or else the session folder. */
	unity: { command: 'unity', timeoutMs: 60_000 },
	/** Assetra: where downloaded models go, inside the Unity project. */
	assetra: { downloadFolder: 'Assets/Models' },
	/**
	 * Firebase tools turn on only when OPEN_UNITY_FIREBASE_CREDENTIALS names a service account file.
	 * They only read unless OPEN_UNITY_FIREBASE_WRITE=1.
	 */
	firebase: { services: ['firestore', 'storage'] as ('firestore' | 'auth' | 'database' | 'storage')[] },
	/** Tokens the local model can see at once. Must hold the prompts, the tools and the conversation. */
	contextSize: 16384,
	/** Model calls per turn before the agent stops and asks how to continue. */
	maxSteps: 40,
	/** Folders of Markdown files next to dist/. */
	prompts: 'prompts',
	rules: 'rules',
	skills: 'skills',
	/** Used instead of the three above when OPEN_UNITY_VROOM_ONLY=1: one short instruction, because a local model reads it before every answer. */
	vroom: 'vroom',
};
