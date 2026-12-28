/**
 * The command line, read from flags and environment variables. The flags are the same for every agent
 * built from the starter, so tools such as `ai-server` can start any of them the same way:
 *
 *   <agent> --serve --port 53011 --home /var/lib/ai/<agent> --workspaces /srv/ai/<agent>
 */
import os from 'node:os';
import { join, resolve } from 'node:path';
import { config } from './config.js';

export type Mode = 'chat' | 'task' | 'serve' | 'setup' | 'ai' | 'sessions' | 'projects' | 'new-token' | 'help' | 'version';

export interface CliOptions {
	mode: Mode;
	/** The task text in task mode. */
	task: string;
	/** The agent's data folder: sessions, projects and the API token. */
	home: string;
	/** The root of project folders; projects then get a folder each. */
	workspaces?: string;
	port: number;
	/** Every origin the API answers in a browser: the config's plus --cors and the environment. */
	corsOrigins: string[];
	/** The API token file; <PREFIX>_TOKEN replaces the file's token. */
	tokenFile: string;
	token?: string;
	provider: 'ollama' | 'anthropic';
	model?: string;
	/** Switch to the agent's own model or to the person's own Claude (`--ai`); without it `--ai` only tells which one answers. */
	ai?: 'local' | 'claude';
	/** Continue this session (chat). */
	resume?: string;
	/** Work in this project, by id or name (chat, task). */
	project?: string;
	/** Skip the provider setup (services, where nobody can answer its questions). */
	setup: boolean;
}

export class UsageError extends Error {}

const VALUE_FLAGS = new Set(['--port', '--home', '--workspaces', '--cors', '--token-file', '--resume', '--project']);
const MODE_FLAGS: Record<string, Mode> = {
	'--serve': 'serve',
	'--setup': 'setup',
	'--ai': 'ai',
	'--sessions': 'sessions',
	'--projects': 'projects',
	'--new-token': 'new-token',
	'--help': 'help',
	'-h': 'help',
	'--version': 'version',
	'-v': 'version',
};

const list = (value: string | undefined) =>
	(value ?? '')
		.split(',')
		.map((origin) => origin.trim().replace(/\/+$/, ''))
		.filter(Boolean);

export function parseOptions(args: string[], env: NodeJS.ProcessEnv = process.env): CliOptions {
	const variable = (name: string) => env[`${config.envPrefix}_${name}`] || undefined;
	const values: Record<string, string> = {};
	const words: string[] = [];
	let mode: Mode | undefined;
	let setup = true;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
		if (flag === '--no-setup') {
			setup = false;
		} else if (MODE_FLAGS[flag]) {
			if (mode && mode !== MODE_FLAGS[flag]) throw new UsageError(`${flag} cannot be combined with --${mode}.`);
			mode = MODE_FLAGS[flag];
			// The 0.x form `--serve 53011` still works.
			if (flag === '--serve' && /^\d+$/.test(args[i + 1] ?? '')) values['--port'] = args[++i];
			if (flag === '--ai') {
				const choice = inline ?? (args[i + 1]?.startsWith('--') ? undefined : args[++i]);
				if (choice !== undefined && choice !== 'local' && choice !== 'claude') throw new UsageError('--ai takes local or claude.');
				if (choice) values['--ai'] = choice;
			}
		} else if (VALUE_FLAGS.has(flag)) {
			const value = inline ?? args[++i];
			if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value.`);
			values[flag] = value;
		} else if (arg.startsWith('-') && words.length === 0) {
			throw new UsageError(`Unknown option ${arg}. Try --help.`);
		} else {
			words.push(arg);
		}
	}

	if (words.length && mode) throw new UsageError(`--${mode} takes no task text.`);
	const home = resolve(values['--home'] ?? variable('HOME') ?? join(os.homedir(), `.${config.name}`));
	const workspaces = values['--workspaces'] ?? variable('WORKSPACES');
	const port = Number(values['--port'] ?? variable('PORT') ?? config.port);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port must be a number from 0 to 65535.');
	const provider = (variable('PROVIDER') ?? config.provider).toLowerCase();
	if (provider !== 'ollama' && provider !== 'anthropic') throw new UsageError(`${config.envPrefix}_PROVIDER must be ollama or anthropic.`);

	return {
		mode: mode ?? (words.length ? 'task' : 'chat'),
		task: words.join(' '),
		home,
		...(workspaces ? { workspaces: resolve(workspaces) } : {}),
		port,
		corsOrigins: [...new Set([...config.corsOrigins, ...list(variable('CORS_ORIGINS')), ...list(values['--cors'])])],
		tokenFile: resolve(values['--token-file'] ?? join(home, 'token')),
		...(variable('TOKEN') ? { token: variable('TOKEN') } : {}),
		provider,
		...(variable('MODEL') ? { model: variable('MODEL') } : {}),
		...(values['--ai'] ? { ai: values['--ai'] as 'local' | 'claude' } : {}),
		...(values['--resume'] ? { resume: values['--resume'] } : {}),
		...(values['--project'] ? { project: values['--project'] } : {}),
		setup,
	};
}

export const HELP = `${config.name}: ${config.description}

Usage:
  ${config.name}                       chat in the terminal (/help lists the chat commands)
  ${config.name} <task...>             run one task and print the answer
  ${config.name} --serve [--port N]    start the HTTP API for apps (this computer only, port ${config.port})
  ${config.name} --sessions            list sessions
  ${config.name} --projects            list projects
  ${config.name} --setup               set up the model provider again
  ${config.name} --ai [local|claude]   which AI answers: the agent's own model, or your own Claude subscription
  ${config.name} --new-token           replace the API token apps use
  ${config.name} --help | --version

Options:
  --resume <id>          continue a session in the chat
  --project <id|name>    work in a project (chat and tasks)
  --home <folder>        data folder for sessions, projects and the token (default ~/.${config.name})
  --workspaces <folder>  give every project a folder under this root and work there (servers)
  --cors <origins>       more web app origins for --serve, comma separated
  --token-file <file>    where the API token is kept (default <home>/token)
  --no-setup             skip the provider setup (for services)

Environment: ${config.envPrefix}_PROVIDER (ollama or anthropic), ${config.envPrefix}_MODEL, ${config.envPrefix}_PORT,
${config.envPrefix}_HOME, ${config.envPrefix}_WORKSPACES, ${config.envPrefix}_CORS_ORIGINS, ${config.envPrefix}_TOKEN.
Claude over the API needs ANTHROPIC_API_KEY; your own Claude subscription needs no key (--ai claude).`;
