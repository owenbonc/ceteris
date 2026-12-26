// The asks of the open project (P3.10): one under way at a time, each checked, recorded and only then sent.
import type { AskOutcome, AskRequest, ChannelInput } from '@ceteris/contracts';
import type { AsksFiles } from '../projects/asks';
import type { settingsFile } from '../settings';
import type { KeyStore } from './key';
import type { Ending, Provider } from './provider';

const TIME_LIMIT = { automatic: 60_000, button: 120_000 };
const AUTOMATIC_A_DAY = 30;

type SendInput = ChannelInput<'ask:send'>;
/** An ask and its place in its project's line; begin: its turn has come, or it was stopped before it did; done: it is out of the line. */
type Turn = { askId: string; automatic: boolean; stop: AbortController; begin: PromiseWithResolvers<void>; done: PromiseWithResolvers<void> };

/** projects: refuses any project but the open one; instructions: the app's fixed words for a job. */
export type SenderContext = {
  store: Pick<KeyStore, 'read'>;
  provider: Pick<Provider, 'answer'>;
  settings: Pick<ReturnType<typeof settingsFile>, 'get'>;
  projects: { project: (projectId: string) => Promise<{ ai: boolean }>; asks: AsksFiles };
  instructions: (job: AskRequest['job']) => string;
};

const notSent = (why: Extract<AskOutcome, { how: 'notSent' }>['why']): AskOutcome => ({ how: 'notSent', why });
const now = () => new Date().toISOString();
/** The device's own date, which the daily limit goes by. */
const day = (at: string) => new Date(at).toDateString();

export function sender({ store, provider, settings, projects, instructions }: SenderContext) {
  const lines = new Map<string, Turn[]>();
  // The changes of the open project under way, each with the project whose asks it ends; null: every project's.
  const changes = new Set<{ ends: string | null }>();
  // The key Anthropic last refused: no ask goes with it again (P3.10's table).
  let refusedKey: string | null = null;

  function join(projectId: string, { id, automatic }: SendInput): Turn {
    const turn: Turn = { askId: id, automatic, stop: new AbortController(), begin: Promise.withResolvers(), done: Promise.withResolvers() };
    const line = lines.get(projectId) ?? [];
    lines.set(projectId, line);
    // A button's goes ahead of the automatic ones that wait, never of the one under way.
    const ahead = automatic ? -1 : line.findIndex((other, place) => place > 0 && other.automatic);
    line.splice(ahead === -1 ? line.length : ahead, 0, turn);
    if (line[0] === turn) turn.begin.resolve();
    return turn;
  }

  function leave(projectId: string, turn: Turn): void {
    const line = (lines.get(projectId) ?? []).filter((other) => other !== turn);
    if (line.length > 0) lines.set(projectId, line);
    else lines.delete(projectId);
    turn.done.resolve();
    line[0]?.begin.resolve();
  }

  /** Stops the asks that which picks, and resolves once each is out of the line, its ending on disk unless that couldn't be written. */
  async function stop(which: (projectId: string, askId: string) => boolean): Promise<void> {
    const stopped = [...lines].flatMap(([projectId, line]) => line.filter(({ askId }) => which(projectId, askId)));
    for (const turn of stopped) {
      turn.stop.abort('stopped');
      turn.begin.resolve();
    }
    await Promise.all(stopped.map(({ done }) => done.promise));
  }

  const stopProject = (projectId: string) => stop((project) => project === projectId);

  async function ask(input: SendInput, stopping: AbortController): Promise<AskOutcome> {
    const { projectId, id, automatic, request, dataset, threadId, card } = input;
    const { signal } = stopping;
    const [{ ai }, { autofill, model }, key, asks] = await Promise.all([projects.project(projectId), settings.get(), store.read(), projects.asks.read(projectId)]);
    if (key === null || key === refusedKey) return notSent('noKey');
    if (!autofill || !ai) return notSent('off');
    if (asks.some((other) => other.id === id)) throw new Error('That ask has already gone.');
    const at = now();
    if (automatic && asks.filter((other) => other.automatic && day(other.at) === day(at)).length >= AUTOMATIC_A_DAY) return notSent('dailyLimit');
    const words = instructions(request.job);
    if (signal.aborted) return notSent('stopped');
    // On disk before anything leaves (P3-6): a line that can't be written sends nothing.
    await projects.asks.append(projectId, [{ type: 'sent', id, at, job: request.job, automatic, model, dataset, threadId, card, sent: request }]);
    const ending = await answered(() => provider.answer({ key, model, instructions: words, request, signal }), stopping, automatic ? TIME_LIMIT.automatic : TIME_LIMIT.button);
    if (ending.how === 'failed' && ending.reason === 'key') refusedKey = key;
    const ended = { ...ending, at: now() };
    await projects.asks.append(projectId, [{ type: 'ended', id, ended }]);
    return ended;
  }

  return {
    async send(input: SendInput): Promise<AskOutcome> {
      const { projectId } = input;
      if ([...changes].some(({ ends }) => ends === null || ends === projectId)) return notSent('stopped');
      const turn = join(projectId, input);
      try {
        await turn.begin.promise;
        return turn.stop.signal.aborted ? notSent('stopped') : await ask(input, turn.stop);
      } finally {
        leave(projectId, turn);
      }
    },
    stop: ({ projectId, askId }: ChannelInput<'ask:stop'>) => stop((project, id) => project === projectId && id === askId),
    stopAll: () => stop(() => true),
    stopProject,
    /** Ends one project's asks, or with null every one's, their endings on disk before change runs, and takes no new one until it has. */
    async endingFor<T>(ends: string | null, change: () => Promise<T>): Promise<T> {
      const under = { ends };
      changes.add(under);
      try {
        await stop((projectId) => ends === null || projectId === ends);
        return await change();
      } finally {
        changes.delete(under);
      }
    },
    /** A key was just accepted, perhaps the one refused before. */
    keyAccepted: () => {
      refusedKey = null;
    },
  };
}

/** What the provider answers, or the ask's ending when it is stopped or out of time first, whatever the provider then does. */
async function answered(send: () => Promise<Ending>, stopping: AbortController, limit: number): Promise<Ending> {
  const { signal } = stopping;
  const ended = (): Ending => (signal.reason === 'timeout' ? { how: 'failed', reason: 'timeout' } : { how: 'stopped' });
  if (signal.aborted) return ended();
  const timer = setTimeout(() => {
    stopping.abort('timeout');
  }, limit);
  try {
    return await Promise.race([
      new Promise<Ending>((resolve) => {
        signal.addEventListener('abort', () => {
          resolve(ended());
        });
      }),
      send(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
