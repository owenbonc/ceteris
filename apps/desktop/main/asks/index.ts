// The asks of Claude in main (P3.10): the only code that holds the key and the only requests to Anthropic (rule 9).
import type { Handlers } from '../ipc';
import type { ProjectFiles } from '../projects';
import type { settingsFile } from '../settings';

export type AskChannel = Extract<keyof Handlers, `ask:${string}` | `key:${string}`>;
export type AskHandlers = Pick<Handlers, AskChannel>;

/** userData: where the encrypted key's file lives, beside the settings; projects: the open project, for its switch, and its asks.jsonl. */
export type AskContext = { userData: string; settings: ReturnType<typeof settingsFile>; projects: Pick<ProjectFiles, 'project' | 'asks'> };

const notImplemented = (name: AskChannel) => (): never => {
  throw new Error(`not implemented: ${name}`);
};

export function askHandlers(_context: AskContext): AskHandlers {
  return {
    'key:save': notImplemented('key:save'),
    'key:forget': notImplemented('key:forget'),
    'key:status': notImplemented('key:status'),
    'ask:send': notImplemented('ask:send'),
    'ask:stop': notImplemented('ask:stop'),
    'ask:list': notImplemented('ask:list'),
  };
}
