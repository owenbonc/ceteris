// The asks of Claude in main (P3.10): the only code that holds the key and the only requests to Anthropic (rule 9).
import type { AskJob, Settings } from '@ceteris/contracts';
import { instructionsFor } from '@ceteris/project';
import { safeStorage } from 'electron';
import path from 'node:path';
import type { Handlers } from '../ipc';
import type { ProjectFiles } from '../projects';
import { serial } from '../projects/files';
import type { settingsFile } from '../settings';
import { anthropicProvider } from './anthropic';
import { keychainStore, memoryStore, type KeyStore } from './key';
import type { Provider } from './provider';
import { recordedProvider } from './recorded';
import { sender } from './sender';

export type AskChannel = Extract<keyof Handlers, `ask:${string}` | `key:${string}`>;
/** The project's own handlers that end its asks: serve takes these in place of the ones they wrap. */
type EndingChannel = `project:${'create' | 'open' | 'restore' | 'close' | 'save' | 'write'}`;
export type AskHandlers = Pick<Handlers, AskChannel | EndingChannel | 'settings:get' | 'settings:set'>;

/**
 * userData: where the encrypted key's file lives, beside the settings; projects: the open project, for its switch, and its
 * asks.jsonl; recordings: the folder of recorded answers that stands in for Anthropic in the tests, the key then in memory.
 */
export type AskContext = {
  userData: string;
  settings: ReturnType<typeof settingsFile>;
  projects: Pick<ProjectFiles, 'project' | 'asks'> & { handlers: Pick<Handlers, EndingChannel> };
  recordings: string | undefined;
};
export type AskParts = { store: KeyStore; provider: Provider; instructions: (job: AskJob) => string };

// A key ends in four characters the status can show; key:save's schema checks the rest.
const KEY = /[\w-]{4}$/;
const lastFour = (key: string) => key.slice(-4);

const parts = ({ userData, recordings }: AskContext): AskParts => ({
  ...(recordings === undefined
    ? { store: keychainStore(path.join(userData, 'anthropic-key'), safeStorage), provider: anthropicProvider() }
    : { store: memoryStore(), provider: recordedProvider(recordings) }),
  instructions: instructionsFor,
});

export function askHandlers(context: AskContext, { store, provider, instructions } = parts(context)): AskHandlers {
  const { userData, settings, projects } = context;
  const asks = sender({ store, provider, settings, projects, instructions });
  /**
   * AI autofill is on only while a key is saved, whatever a stale copy of the settings says. A key that can't be read just
   * now is still saved: off would reach the renderer, and its next save of the settings would keep it off.
   */
  const withKey = async (value: Settings): Promise<Settings> => ({ ...value, autofill: value.autofill && !(await store.missing()) });
  // A save of the settings and a change of the key never overlap, or autofill could be stored as on just after Forget key.
  const inTurn = <T>(job: () => Promise<T>) => serial(`${userData}:key`, job);
  let forgotten = 0;
  /** Asks still under way here had no close first, as after a reload: ended now, while their project is the one that may record it. */
  const opening = <T>(open: () => Promise<T>) => asks.endingFor(null, open);
  return {
    'settings:get': async () => withKey(await settings.get()),
    async 'settings:set'(value) {
      try {
        await inTurn(async () => settings.set(await withKey(value)));
      } finally {
        if (!value.autofill) await asks.stopAll();
      }
    },
    async 'key:save'({ key }) {
      if (!store.available()) return { result: 'noKeychain' };
      if (!KEY.test(key)) return { result: 'notRecognised' };
      const before = forgotten;
      const checked = await provider.check(key);
      if (checked !== 'accepted') return { result: checked };
      await inTurn(async () => {
        if (forgotten !== before) throw new Error('Forget key was pressed while this key was being checked, so it isn’t saved.');
        await store.save(key);
      });
      asks.keyAccepted();
      return { result: 'saved', lastFour: lastFour(key) };
    },
    async 'key:forget'() {
      forgotten += 1;
      try {
        await inTurn(async () => {
          await store.forget();
          await settings.set({ ...(await settings.get()), autofill: false });
        });
      } finally {
        await asks.stopAll();
      }
    },
    async 'key:status'() {
      const key = await store.read();
      return { lastFour: key === null ? null : lastFour(key) };
    },
    'ask:send': (input) => asks.send(input),
    'ask:stop': (input) => asks.stop(input),
    'ask:list': ({ projectId }) => projects.asks.read(projectId),
    'project:create': (input) => opening(async () => projects.handlers['project:create'](input)),
    'project:open': (input) => opening(async () => projects.handlers['project:open'](input)),
    'project:restore': (input) => opening(async () => projects.handlers['project:restore'](input)),
    'project:close': (input) => asks.endingFor(input.projectId, async () => projects.handlers['project:close'](input)),
    // Save As can open the project under a new id, where an ask under way could no longer write how it ended.
    'project:save': (input) => {
      const save = async () => projects.handlers['project:save'](input);
      return input.as ? asks.endingFor(input.projectId, save) : save();
    },
    async 'project:write'(input) {
      try {
        await projects.handlers['project:write'](input);
      } finally {
        if (!input.project.ai) await asks.stopProject(input.project.id);
      }
    },
  };
}
