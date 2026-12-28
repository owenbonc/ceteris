import type { Project } from '@ceteris/contracts';
import * as domain from '@ceteris/project';
import { plainMessage, trying } from './failure';
import { actions } from './index';
import { api, current, seated, set, state } from './store';

/** One read at a time: a change waits for the read in flight, and after a failed one starts another. */
export function reader<T>(read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null;
  return () =>
    (reading ??= read().catch((error: unknown) => {
      reading = null;
      throw error;
    }));
}

/** Runs each job once every earlier one in its queue is done, whether or not it failed. */
export function queue(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const next = last.then(job);
    last = next.catch(() => undefined);
    return next;
  };
}
export const queued = queue();
// Opening, starting and archiving close the open project first, one at a time, so none is left half open by the next.
export const queuedOpen = queue();

export const CLOSED = 'The project was closed before this finished, so nothing was changed.';

/** What belongs to one open project. Work that waits keeps the one it is for, which refuses it once closed, so nothing of it goes into the next (5.11). */
export class OpenProject {
  /** The id it closed under, which a Save As may have given it since work in it began. */
  closedAs: string | null = null;
  /** Set while the session alone holds changes: the latest write failed, or the log made some as the project opened. */
  unwritten = false;
  /** A Save under way, which gives the project another id as Save As: what is asked of main outside its queue waits for it. */
  saving: Promise<unknown> = Promise.resolve();
  /** The project as it was when a failed quit said what quitting again would leave behind; null once those words no longer hold. */
  warned: Project | null = null;

  /** Refuses work begun in it once it has closed, with these words. */
  stillOpen(refusal = CLOSED): void {
    if (this !== open) throw new Error(refusal);
  }

  /** Waits for what work in it asked for. Once it has closed, a failure is refused as an answer is: neither is about what is open now. */
  async answer<T>(asked: Promise<T>): Promise<T> {
    try {
      return await asked;
    } finally {
      this.stillOpen();
    }
  }

  queued<T>(job: () => Promise<T>, refusal?: string): Promise<T> {
    return queued(() => {
      this.stillOpen(refusal);
      return job();
    });
  }
}

const typing = new Set<() => void>();

/** The project open now. While none is, one with nothing in it stands there until the next opens. */
export let open = new OpenProject();
export function replaceOpen(): void {
  typing.clear();
  open = new OpenProject();
}

/** A screen's wait for a change to the open project, or for what comes before one. Once that has closed, the screen that asked may be gone too, so the refusal is said over the app. */
export async function whileOpen<T>(asked: Promise<T>): Promise<T> {
  const opened = open;
  try {
    return await opened.answer(asked);
  } catch (error) {
    if (opened !== open) actions.fail(error);
    throw error;
  }
}

/** Calls keep before each save and close of the open project, for a field whose words are saved as it is left (5.6). Answers how to stop, which calls it once more while that project is open. */
export function onKeepTyped(keep: () => void): () => void {
  typing.add(keep);
  return () => {
    if (typing.delete(keep)) keep();
  };
}
/** Asks for the words still in a field to be saved, ahead of whatever is queued next. */
export function keepTyped(): void {
  for (const keep of [...typing]) keep();
}

/** The open project once no Save is under way, for work that must not wait for the whole queue: the queue may wait on it. */
export async function settled(): Promise<Project> {
  await open.saving;
  // Only work begun in a project asks, so with none open its project closed first.
  if (!state.session) throw new Error(CLOSED);
  return state.session.project;
}

/**
 * Makes a change to the open project once every earlier one is done, from the state they left: its entries are
 * appended first, then the session takes it and the working copy autosaves it, so a failed append leaves no trace.
 * opened: the project it was begun in, for one that waited on the engine first.
 */
export const persist = <C extends domain.Change>(change: (project: Project) => C, opened = open): Promise<C> => opened.queued(() => save(change(current().project)));

/**
 * persist's body, for a job already in the queue. The log is the record: a change stands once its entries are on disk,
 * and what the log decides reopens from the log (enter), so a failed project write after them never contradicts it.
 */
export async function save<C extends domain.Change>(next: C): Promise<C> {
  const { project } = current();
  await append(next);
  take(next);
  // A change that changes nothing still saves what an earlier write couldn't.
  if (next.project !== project || open.unwritten) {
    await write(next.project).catch((error: unknown) => {
      throw unsaved(error, ' Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    });
  }
  return next;
}

export async function write(project: Project): Promise<void> {
  open.unwritten = true;
  await trying(SAVING, () => api().invoke('project:write', { project }));
  open.unwritten = false;
  open.warned = null;
}

/** save, for a change that shows all the same when only its save failed: that is said, and what follows goes on (5.11). */
export async function saveShown(next: domain.Change): Promise<void> {
  const { log } = current();
  await save(next).catch((error: unknown) => {
    // Taking a change always makes a new log, though the project itself may stay the same.
    if (current().log === log) throw error;
    actions.fail(error);
  });
}

export async function append({ project, entries }: domain.Change, failed = 'nothing was changed'): Promise<void> {
  if (entries.length === 0) return;
  await api()
    .invoke('project:appendLog', { projectId: project.id, entries })
    .catch((error: unknown) => {
      throw new Error(`Ceteris couldn’t write to this project’s log, so ${failed}. Try again: ${plainMessage(error)}`, { cause: error });
    });
}

export function take({ project, entries }: domain.Change): void {
  const before = current();
  const session = { ...before, project, log: [...before.log, ...entries] };
  set({ session, desks: seated(state.desks, session) });
}

/** Main makes a file from the working copy, so what an autosave couldn't put there goes first; failing again, no file is written. */
export async function catchUp(): Promise<void> {
  if (!open.unwritten) return;
  await write(current().project).catch((error: unknown) => {
    throw unsaved(error, ' No file was written, and your changes are still here.');
  });
}

export const unsaved = (error: unknown, then = '') => new Error(`Ceteris couldn’t save the project: ${plainMessage(error).replace(/\.?$/, '.')}${then}`, { cause: error });

/** Every write holds the whole project, so any that goes through saves what an earlier one couldn't. */
export const SAVING = 'saving the project';

export async function edit(change: (project: Project) => Project): Promise<void> {
  await persist((project) => ({ project: change(project), entries: [] }));
}
