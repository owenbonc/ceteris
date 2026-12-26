// The asks' handlers as serve calls them, over fake storage and a fake provider: what is sent, when, and what is kept.
import { DEFAULT_SETTINGS, type Ask, type AskLine, type ChannelInput, type ChannelOutput, type Project, type Settings } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { call } from '../ipc';
import { ENDINGS, folderWith, KEY, requests } from './asks.test-util';
import { askHandlers, type AskContext, type AskHandlers } from './index';
import { memoryStore } from './key';
import type { AnswerInput, Ending } from './provider';
import { recordedProvider } from './recorded';

vi.mock('electron', () => ({ ipcMain: {}, safeStorage: {} }));

const NOON = new Date(2026, 11, 14, 12);
const answered: Ending = { how: 'answered', answer: { job: 'estimand', outcome: null, focus: null, unit: null, reading: null, builtFromFocus: [] }, tokens: { in: 10, out: 5 } };
const input = (id: string, change: Partial<ChannelInput<'ask:send'>> = {}): ChannelInput<'ask:send'> => ({
  projectId: 'p1',
  id,
  automatic: true,
  dataset: 'a'.repeat(64),
  threadId: 't1',
  request: requests.estimand,
  ...change,
});

/** A project open, p1 at first, and what happened to it in order; answers: what the provider says, an ask it has none for never answered. */
function app({ settings = {}, asks = [], key = KEY }: { settings?: Partial<Settings>; asks?: Ask[]; key?: string | null } = {}) {
  const events: string[] = [];
  const lines: AskLine[] = [];
  const calls: AnswerInput[] = [];
  const answers = new Map<number, PromiseWithResolvers<Ending>>();
  const answer = (call: number) => {
    const found = answers.get(call) ?? Promise.withResolvers<Ending>();
    answers.set(call, found);
    return found;
  };
  const project: Project = createProject({ id: 'p1', name: 'Wages', track: 'data-first', now: NOON.toISOString() });
  const state = { open: 'p1' as string | null, ai: true, settings: { ...DEFAULT_SETTINGS, autofill: true, ...settings } };
  const store = memoryStore();
  if (key !== null) void store.save(key);
  const provider = {
    check: vi.fn((_key: string) => Promise.resolve<'accepted' | 'notRecognised' | 'unreachable'>('accepted')),
    answer: vi.fn((given: AnswerInput) => {
      events.push('called');
      calls.push(given);
      return answer(calls.length).promise;
    }),
  };
  const opened = (id: string) => {
    if (state.open !== id) throw new Error('That project isn’t open.');
  };
  const stored = () =>
    lines.reduce<Ask[]>((all, line) => {
      if (line.type === 'ended') return all.map((ask) => (ask.id === line.id ? { ...ask, ended: line.ended } : ask));
      const { id, at, job, automatic, model, dataset, sent } = line;
      return [...all, { id, at, job, automatic, model, dataset, sent }];
    }, asks);
  const context = {
    userData: '/nowhere',
    recordings: undefined,
    settings: {
      get: () => Promise.resolve(state.settings),
      set: (value: Settings) => {
        state.settings = value;
        return Promise.resolve();
      },
    },
    projects: {
      project: async (id: string) => {
        await Promise.resolve();
        opened(id);
        return { ...project, ai: state.ai };
      },
      asks: {
        append: async (id: string, added: AskLine[]) => {
          await Promise.resolve();
          opened(id);
          lines.push(...added);
          events.push(...added.map((line) => (line.type === 'sent' ? `sent ${line.id}` : `ended ${line.id} ${line.ended.how}`)));
        },
        read: async (id: string) => {
          await Promise.resolve();
          opened(id);
          return stored();
        },
      },
      handlers: {
        'project:close': (): Promise<void> | void => {
          state.open = null;
          events.push('closed');
        },
        'project:create': ({ project: created }: { project: Project }) => {
          state.open = created.id;
          events.push('created');
        },
        // What they answer is the renderer's: these tests look only at what becomes of the asks.
        'project:open': () => {
          state.open = 'p2';
          events.push('opened');
          return {} as ChannelOutput<'project:open'>;
        },
        'project:restore': ({ projectId }: { projectId: string }) => {
          state.open = projectId;
          events.push('restored');
          return {} as ChannelOutput<'project:restore'>;
        },
        'project:save': () => {
          events.push('saved');
          return null;
        },
        'project:write': ({ project: written }: { project: Project }) => {
          state.ai = written.ai;
        },
      },
    },
  } satisfies AskContext;
  const handlers = askHandlers(context, { store, provider, instructions: (job) => `Do ${job}.` });
  return { handlers, context, store, provider, events, lines, calls, answer, state, project, send: (given: unknown) => call(handlers, 'ask:send', given) };
}
/** Lets everything that can go on without the provider or the clock do so. */
const settle = () => vi.advanceTimersByTimeAsync(0);
/** What a promise gives once all of that is done, so what should have ended fails an assertion instead of hanging the test. */
const soon = <T>(promise: Promise<T>): Promise<T | 'waiting'> => Promise.race([promise, settle().then(() => 'waiting' as const)]);
const close = { projectId: 'p1', file: null, place: null };

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sending an ask', () => {
  test('is on disk before the provider is called, and its ending after (P3-6)', async () => {
    const { send, events, lines, calls, answer } = app({ settings: { model: 'claude-haiku-5-5' } });
    const outcome = send(input('a1'));
    await settle();
    // The provider hasn't answered, and may never: what left is already kept.
    expect(events).toEqual(['sent a1', 'called']);
    expect(lines).toEqual([
      { type: 'sent', id: 'a1', at: NOON.toISOString(), job: 'estimand', automatic: true, model: 'claude-haiku-5-5', dataset: 'a'.repeat(64), threadId: 't1', card: undefined, sent: requests.estimand },
    ]);
    expect(calls[0]).toMatchObject({ key: KEY, model: 'claude-haiku-5-5', instructions: 'Do estimand.', request: requests.estimand });
    answer(1).resolve(answered);
    const ended = { ...answered, at: NOON.toISOString() };
    expect(await outcome).toEqual(ended);
    expect(lines[1]).toEqual({ type: 'ended', id: 'a1', ended });
  });

  test('a line that can’t be written sends nothing', async () => {
    const { send, context, provider } = app();
    context.projects.asks.append = () => Promise.reject(new Error('the disk is full'));
    await expect(send(input('a1'))).rejects.toThrow('the disk is full');
    expect(provider.answer).not.toHaveBeenCalled();
  });

  test.each([
    ['a field its job doesn’t have', { ...requests.estimand, note: 'x' }],
    ['a result', { ...requests.estimand, estimate: 0.0827 }],
    ['a statistic on a column', { ...requests.columns, columns: [{ ...requests.columns.columns[0], min: 0.53 }] }],
    ['a model of its own', { ...requests.estimand, model: 'claude-opus-5-6' }],
  ])('one with %s is refused, unrecorded and unsent', async (_, request) => {
    const { send, events, provider } = app();
    await expect(send({ ...input('a1'), ...(request.job === 'columns' && { threadId: undefined }), request })).rejects.toThrow();
    await settle();
    expect(events).toEqual([]);
    expect(provider.answer).not.toHaveBeenCalled();
  });

  test.each([
    ['AI autofill is off', { settings: { autofill: false } }, 'off'],
    ['no key is saved', { key: null }, 'noKey'],
  ] as const)('goes nowhere when %s', async (_, options, why) => {
    const { send, events } = app(options);
    expect(await soon(send(input('a1')))).toEqual({ how: 'notSent', why });
    expect(events).toEqual([]);
  });

  test('goes nowhere when the project’s own switch is off, or the project isn’t the open one', async () => {
    const { send, events, state } = app();
    state.ai = false;
    expect(await soon(send(input('a1')))).toEqual({ how: 'notSent', why: 'off' });
    state.ai = true;
    await expect(send(input('a2', { projectId: 'p2' }))).rejects.toThrow('isn’t open');
    expect(events).toEqual([]);
  });

  test('never goes twice under one id', async () => {
    const { send, answer, provider } = app();
    answer(1).resolve(answered);
    await send(input('a1'));
    await expect(soon(send(input('a1')))).rejects.toThrow('already gone');
    expect(provider.answer).toHaveBeenCalledOnce();
  });
});

describe('one ask under way for a project', () => {
  test('the rest wait, a button’s ahead of the automatic ones and after the buttons before it', async () => {
    const { send, events, answer } = app();
    const all = [send(input('auto1')), send(input('auto2')), send(input('button1', { automatic: false })), send(input('auto3')), send(input('button2', { automatic: false }))];
    await settle();
    expect(events).toEqual(['sent auto1', 'called']);
    for (let i = 1; i <= all.length; i += 1) answer(i).resolve(answered);
    await Promise.all(all);
    expect(events.filter((event) => event.startsWith('sent'))).toEqual(['sent auto1', 'sent button1', 'sent button2', 'sent auto2', 'sent auto3']);
  });

  test('one that fails to go leaves the turn to the next', async () => {
    const { send, answer } = app();
    answer(1).resolve(answered);
    const first = expect(send(input('a1', { projectId: 'p2' }))).rejects.toThrow('isn’t open');
    await first;
    expect(await send(input('a2'))).toMatchObject({ how: 'answered' });
  });

  test.each([
    ['an automatic ask', true, 60_000],
    ['a button’s', false, 120_000],
  ])('%s ends when its time is up, and the next one goes', async (_, automatic, limit) => {
    const { send, events, calls } = app();
    const first = send(input('a1', { automatic }));
    void send(input('a2', { automatic }));
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(events).toEqual(['sent a1', 'called']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await soon(first)).toMatchObject({ how: 'failed', reason: 'timeout' });
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(events).toEqual(['sent a1', 'called', 'ended a1 failed', 'sent a2', 'called']);
  });
});

describe('the 30 automatic asks a day', () => {
  const past = (count: number, at: Date, automatic = true): Ask[] =>
    Array.from({ length: count }, (_, i) => ({ id: `${automatic ? 'auto' : 'button'}${String(i)}`, at: at.toISOString(), job: 'estimand', automatic, model: 'claude-sonnet-5-6', dataset: 'a'.repeat(64), threadId: 't1', sent: requests.estimand }));

  test('the 31st is refused and a button’s is not (P3-6)', async () => {
    const { send, answer, events } = app({ asks: [...past(29, NOON), ...past(5, NOON, false)] });
    answer(1).resolve(answered);
    answer(2).resolve(answered);
    expect(await send(input('a30'))).toMatchObject({ how: 'answered' });
    expect(await send(input('a31'))).toEqual({ how: 'notSent', why: 'dailyLimit' });
    expect(await send(input('b1', { automatic: false }))).toMatchObject({ how: 'answered' });
    expect(events.filter((event) => event.startsWith('sent'))).toEqual(['sent a30', 'sent b1']);
  });

  test('the day is the device’s own', async () => {
    const midnight = new Date(2026, 11, 14);
    const yesterday = app({ asks: past(30, new Date(midnight.getTime() - 1)) });
    yesterday.answer(1).resolve(answered);
    expect(await yesterday.send(input('a1'))).toMatchObject({ how: 'answered' });
    expect(await app({ asks: past(30, midnight) }).send(input('a1'))).toEqual({ how: 'notSent', why: 'dailyLimit' });
  });
});

describe('ending the asks', () => {
  const twoAsks = async () => {
    const running = app();
    const outcomes = [running.send(input('a1')), running.send(input('a2'))] as const;
    await settle();
    return { ...running, outcomes };
  };

  test('Stop ends the one it names: under way, waiting, or already ended', async () => {
    const { handlers, outcomes, events, calls, answer } = await twoAsks();
    await soon(call(handlers, 'ask:stop', { projectId: 'p1', askId: 'a2' }));
    expect(await soon(outcomes[1])).toEqual({ how: 'notSent', why: 'stopped' });
    expect(calls[0]?.signal.aborted).toBe(false);
    await soon(call(handlers, 'ask:stop', { projectId: 'p1', askId: 'a1' }));
    expect(await soon(outcomes[0])).toMatchObject({ how: 'stopped' });
    expect(calls[0]?.signal.aborted).toBe(true);
    await call(handlers, 'ask:stop', { projectId: 'p1', askId: 'a1' });
    // An answer that arrives after all is no one's.
    answer(1).resolve(answered);
    await settle();
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped']);
  });

  test('Stop while the project is read sends and records nothing', async () => {
    const { handlers, context, send, events } = app();
    const { read } = context.projects.asks;
    const reading = Promise.withResolvers<undefined>();
    context.projects.asks.read = async (id) => {
      await reading.promise;
      return read(id);
    };
    const outcome = send(input('a1'));
    await settle();
    const stopping = call(handlers, 'ask:stop', { projectId: 'p1', askId: 'a1' });
    reading.resolve(undefined);
    expect(await soon(outcome)).toEqual({ how: 'notSent', why: 'stopped' });
    expect(events).toEqual([]);
    await stopping;
  });

  test('Stop while its line is being written sends nothing, and the line gets its ending', async () => {
    const { handlers, context, send, events } = app();
    const { append } = context.projects.asks;
    const writing = Promise.withResolvers<undefined>();
    context.projects.asks.append = async (id, added) => {
      await writing.promise;
      await append(id, added);
    };
    const outcome = send(input('a1'));
    await settle();
    const stopping = call(handlers, 'ask:stop', { projectId: 'p1', askId: 'a1' });
    writing.resolve(undefined);
    expect(await soon(outcome)).toMatchObject({ how: 'stopped' });
    expect(events).toEqual(['sent a1', 'ended a1 stopped']);
    await stopping;
  });

  test('closing the project ends them, each ending on disk before the project is unset', async () => {
    const { handlers, outcomes, events, send } = await twoAsks();
    const closing = call(handlers, 'project:close', close);
    const late = send(input('a3'));
    await settle();
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped', 'closed']);
    expect(await late).toEqual({ how: 'notSent', why: 'stopped' });
    await closing;
    expect(await Promise.all(outcomes)).toMatchObject([{ how: 'stopped' }, { how: 'notSent', why: 'stopped' }]);
  });

  test.each([
    ['created', 'p2', (handlers: AskHandlers, project: Project) => handlers['project:create']({ project: { ...project, id: 'p2' }, groupId: null })],
    ['opened', 'p2', (handlers: AskHandlers) => handlers['project:open']({ path: '/p2.ctrs', groupId: null } as ChannelInput<'project:open'>)],
    ['restored', 'p2', (handlers: AskHandlers) => handlers['project:restore']({ projectId: 'p2' })],
  ] as const)('another project %s without a close, as after a reload, ends them first, and then takes its own', async (how, projectId, change) => {
    const { handlers, outcomes, events, project, send } = await twoAsks();
    const changing = Promise.resolve(change(handlers, project));
    const late = send(input('a3'));
    await settle();
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped', how]);
    await changing;
    expect(await Promise.all([...outcomes, late])).toMatchObject([{ how: 'stopped' }, { how: 'notSent', why: 'stopped' }, { how: 'notSent', why: 'stopped' }]);
    void send(input('b1', { projectId }));
    await settle();
    expect(events.slice(4)).toEqual(['sent b1', 'called']);
  });

  // Save As and close remove the working copy, and the lines of a project no longer open are refused.
  test.each([
    ['close', 'closed', (handlers: AskHandlers) => call(handlers, 'project:close', close)],
    ['Save As', 'saved', (handlers: AskHandlers) => handlers['project:save']({ projectId: 'p1', as: true } as ChannelInput<'project:save'>)],
    ['a project restored', 'restored', (handlers: AskHandlers) => handlers['project:restore']({ projectId: 'p2' })],
  ] as const)('%s waits for the ending to be written, however late: of an ask it stops, and of one just answered', async (_, how, change) => {
    for (const ending of ['stopped', 'answered'] as const) {
      const { handlers, context, send, events, lines, answer } = app();
      const { append } = context.projects.asks;
      const writing = Promise.withResolvers<undefined>();
      context.projects.asks.append = async (id, added) => {
        if (added[0]?.type === 'ended') await writing.promise;
        await append(id, added);
      };
      const outcome = send(input('a1'));
      await settle();
      if (ending === 'answered') answer(1).resolve(answered);
      await settle();
      const changing = Promise.resolve(change(handlers));
      await settle();
      expect(events).toEqual(['sent a1', 'called']);
      writing.resolve(undefined);
      await settle();
      expect(events).toEqual(['sent a1', 'called', `ended a1 ${ending}`, how]);
      expect(lines[1]).toMatchObject({ type: 'ended', id: 'a1', ended: ending === 'answered' ? answered : { how: 'stopped' } });
      await Promise.all([outcome, changing]);
    }
  });

  test('a second close that is over doesn’t let an ask into the first', async () => {
    const { handlers, context, send, events } = app();
    const slow = Promise.withResolvers<undefined>();
    context.projects.handlers['project:close'] = vi.fn(() => Promise.resolve()).mockReturnValueOnce(slow.promise);
    const first = call(handlers, 'project:close', close);
    await call(handlers, 'project:close', close);
    expect(await soon(send(input('a1')))).toEqual({ how: 'notSent', why: 'stopped' });
    expect(events).toEqual([]);
    slow.resolve(undefined);
    await first;
  });

  test('a project whose close failed can ask again', async () => {
    const { handlers, context, send, answer } = app();
    answer(1).resolve(answered);
    context.projects.handlers['project:close'] = () => {
      throw new Error('the disk is full');
    };
    await expect(call(handlers, 'project:close', close)).rejects.toThrow('the disk is full');
    expect(await send(input('a1'))).toMatchObject({ how: 'answered' });
  });

  test('Save As ends them first, since the project may take a new id, and a plain save doesn’t', async () => {
    const { handlers, events } = await twoAsks();
    const save = { projectId: 'p1', analysis: { python: '', stata: '' }, versions: { python: '', libraries: {} } };
    await handlers['project:save']({ ...save, as: false } as unknown as ChannelInput<'project:save'>);
    void handlers['project:save']({ ...save, as: true } as unknown as ChannelInput<'project:save'>);
    await settle();
    expect(events).toEqual(['sent a1', 'called', 'saved', 'ended a1 stopped', 'saved']);
  });

  test('the project’s switch going off ends them, and an autosave with it on doesn’t', async () => {
    const { handlers, outcomes, events, project } = await twoAsks();
    await call(handlers, 'project:write', { project });
    expect(events).toEqual(['sent a1', 'called']);
    await call(handlers, 'project:write', { project: { ...project, ai: false } });
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped']);
    expect(await Promise.all(outcomes)).toMatchObject([{ how: 'stopped' }, { how: 'notSent', why: 'stopped' }]);
  });

  test('AI autofill going off in settings ends them, and saving the settings with it on doesn’t', async () => {
    const { handlers, outcomes, events, state } = await twoAsks();
    await call(handlers, 'settings:set', { ...state.settings, sidebarWidth: 300 });
    expect(events).toEqual(['sent a1', 'called']);
    await call(handlers, 'settings:set', { ...state.settings, autofill: false });
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped']);
    expect(await Promise.all(outcomes)).toMatchObject([{ how: 'stopped' }, { how: 'notSent', why: 'stopped' }]);
  });

  test.each([
    ['AI autofill going off', 'the settings can’t be written', (handlers: AskHandlers) => call(handlers, 'settings:set', { ...DEFAULT_SETTINGS, autofill: false })],
    ['Forget key', 'the settings can’t be written', (handlers: AskHandlers) => call(handlers, 'key:forget', undefined)],
    ['Forget key', 'the key can’t be removed', (handlers: AskHandlers) => call(handlers, 'key:forget', undefined)],
  ])('%s ends them even when %s', async (_, why, turnOff) => {
    const { handlers, context, store, events } = await twoAsks();
    const refuse = () => Promise.reject(new Error(why));
    if (why.includes('key')) store.forget = refuse;
    else context.settings.set = refuse;
    await expect(soon(turnOff(handlers))).rejects.toThrow(why);
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped']);
  });

  test('Forget key ends them, removes the key and turns AI autofill off', async () => {
    const { handlers, outcomes, events, state } = await twoAsks();
    await call(handlers, 'key:forget', undefined);
    expect(events).toEqual(['sent a1', 'called', 'ended a1 stopped']);
    expect(await Promise.all(outcomes)).toMatchObject([{ how: 'stopped' }, { how: 'notSent', why: 'stopped' }]);
    expect(state.settings).toEqual({ ...DEFAULT_SETTINGS, autofill: false });
    expect(await call(handlers, 'key:status', undefined)).toEqual({ lastFour: null });
  });
});

describe('AI autofill needs a key', () => {
  test('after Forget key a stale copy of the settings can’t turn it back on', async () => {
    const { handlers, send, state, provider } = app({ settings: { sidebarWidth: 300 } });
    const stale = await call(handlers, 'settings:get', undefined);
    expect(stale.autofill).toBe(true);
    await call(handlers, 'key:forget', undefined);
    await call(handlers, 'settings:set', stale);
    expect(state.settings).toEqual({ ...stale, autofill: false });
    expect(await call(handlers, 'settings:get', undefined)).toEqual({ ...stale, autofill: false });
    expect(await send(input('a1'))).toEqual({ how: 'notSent', why: 'noKey' });
    expect(provider.answer).not.toHaveBeenCalled();
  });

  test('Forget key waits for a save of the settings that already found the key, so it ends off', async () => {
    const { handlers, store, state } = app();
    const { missing } = store;
    const looking = Promise.withResolvers<undefined>();
    store.missing = async () => {
      const found = await missing();
      await looking.promise;
      return found;
    };
    const both = [call(handlers, 'settings:set', { ...state.settings, sidebarWidth: 300 }), call(handlers, 'key:forget', undefined)];
    await settle();
    looking.resolve(undefined);
    await Promise.all(both);
    expect(state.settings).toEqual({ ...DEFAULT_SETTINGS, sidebarWidth: 300, autofill: false });
  });

  test('a key that is there but can’t be read sends nothing, and leaves AI autofill on for when it can', async () => {
    const { handlers, store, state, send } = app();
    const { read } = store;
    store.read = () => Promise.resolve(null);
    expect(await call(handlers, 'key:status', undefined)).toEqual({ lastFour: null });
    expect(await soon(send(input('a1')))).toEqual({ how: 'notSent', why: 'noKey' });
    await call(handlers, 'settings:set', { ...(await call(handlers, 'settings:get', undefined)), sidebarWidth: 300 });
    store.read = read;
    expect(state.settings).toMatchObject({ autofill: true, sidebarWidth: 300 });
    expect((await call(handlers, 'settings:get', undefined)).autofill).toBe(true);
  });

  test('stored as on with no key, it reads as off, and with one it is as stored', async () => {
    expect((await call(app({ key: null }).handlers, 'settings:get', undefined)).autofill).toBe(false);
    const { handlers } = app({ settings: { autofill: false } });
    await call(handlers, 'settings:set', { ...DEFAULT_SETTINGS, autofill: true });
    expect((await call(handlers, 'settings:get', undefined)).autofill).toBe(true);
  });
});

describe('the key', () => {
  const NEW = 'sk-ant-fake-new-0123-ab_9';

  test('is saved once Anthropic accepts it, and shows as its last four characters', async () => {
    const { handlers, store, provider } = app({ key: null });
    expect(await call(handlers, 'key:status', undefined)).toEqual({ lastFour: null });
    expect(await call(handlers, 'key:save', { key: ` ${NEW}\n` })).toEqual({ result: 'saved', lastFour: 'ab_9' });
    expect(provider.check).toHaveBeenCalledExactlyOnceWith(NEW);
    expect(await store.read()).toBe(NEW);
    expect(await call(handlers, 'key:status', undefined)).toEqual({ lastFour: 'ab_9' });
  });

  test.each(['notRecognised', 'unreachable'] as const)('%s: nothing is saved, and the key saved before stays', async (result) => {
    const { handlers, store, provider } = app();
    provider.check.mockResolvedValue(result);
    expect(await call(handlers, 'key:save', { key: NEW })).toEqual({ result });
    expect(await store.read()).toBe(KEY);
  });

  test('forgotten while it was being checked, it isn’t saved, and one checked after is', async () => {
    const { handlers, store, provider } = app();
    const checking = Promise.withResolvers<'accepted'>();
    provider.check.mockReturnValueOnce(checking.promise);
    const saving = call(handlers, 'key:save', { key: NEW });
    await call(handlers, 'key:forget', undefined);
    checking.resolve('accepted');
    await expect(saving).rejects.toThrow('isn’t saved');
    expect(await store.read()).toBeNull();
    expect(await call(handlers, 'key:save', { key: NEW })).toMatchObject({ result: 'saved' });
  });

  test('with no keychain it is refused before it is sent anywhere', async () => {
    const { handlers, store, provider } = app({ key: null });
    store.available = () => false;
    expect(await call(handlers, 'key:save', { key: NEW })).toEqual({ result: 'noKeychain' });
    expect(provider.check).not.toHaveBeenCalled();
    expect(await store.read()).toBeNull();
  });

  test('one whose last four characters the status couldn’t show isn’t recognised, and isn’t sent', async () => {
    const { handlers, provider } = app({ key: null });
    expect(await call(handlers, 'key:save', { key: `${NEW}!?` })).toEqual({ result: 'notRecognised' });
    expect(provider.check).not.toHaveBeenCalled();
  });

  test.each(['sk-ant-fake-0123456789\n-WXYZ', 'sk-ant-fake-0123456789 -WXYZ', 'sk-ant-fake-“0123456789”', 'sk-ant-0123'])('text no key could be (%j) is refused at the door, unsent and unquoted', async (key) => {
    const { handlers, provider } = app({ key: null });
    const error = await call(handlers, 'key:save', { key }).then(
      () => 'saved',
      (thrown: unknown) => (thrown instanceof Error ? `${thrown.message} ${thrown.stack ?? ''}` : ''),
    );
    expect(error).toContain('"key"');
    expect(error).not.toContain('0123');
    expect(provider.check).not.toHaveBeenCalled();
  });

  test('once Anthropic refuses it no ask goes until a key is saved', async () => {
    const { handlers, send, answer, provider, state } = app();
    answer(1).resolve({ how: 'failed', reason: 'key' });
    answer(2).resolve(answered);
    expect(await send(input('a1'))).toMatchObject({ how: 'failed', reason: 'key' });
    expect(await send(input('a2'))).toEqual({ how: 'notSent', why: 'noKey' });
    // Nor with none, once that one is forgotten.
    await call(handlers, 'key:forget', undefined);
    expect(await send(input('a2'))).toEqual({ how: 'notSent', why: 'noKey' });
    expect(provider.answer).toHaveBeenCalledOnce();
    state.settings = { ...state.settings, autofill: true };
    await call(handlers, 'key:save', { key: KEY });
    expect(await send(input('a3'))).toMatchObject({ how: 'answered' });
  });

  test('is in no line kept, no answer, no error and nothing printed, however an ask ends', async () => {
    vi.useRealTimers();
    const written: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map(String).join(' ')));
    for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation((text) => written.push(String(text)) > 0);
    const runs = await Promise.all(
      ['estimand', ...ENDINGS.map(([name]) => `endings/${name}`)].map(async (name) => {
        const { context, lines, store } = app({ key: null });
        const handlers = askHandlers(context, { store, provider: recordedProvider(await folderWith(name)), instructions: () => 'Do it.' });
        const saved = await call(handlers, 'key:save', { key: KEY });
        const outcome = await call(handlers, 'ask:send', input('a1'));
        const refused = await call(handlers, 'ask:send', { ...input('a2'), estimate: 0.08 }).catch((error: unknown) => (error instanceof Error ? `${error.message} ${error.stack ?? ''}` : 'thrown'));
        return { saved, outcome, refused, status: await call(handlers, 'key:status', undefined), lines };
      }),
    );
    vi.restoreAllMocks();
    expect(runs.map(({ outcome }) => outcome.how)).toEqual(['answered', ...ENDINGS.map(([, { how }]) => how)]);
    expect(runs[0]?.refused).toContain('estimate');
    // All but the four characters the status shows.
    expect(JSON.stringify([runs, written])).not.toContain(KEY.slice(0, -4));
  });
});
