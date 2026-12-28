import type { Project } from '@ceteris/contracts';
import * as domain from '@ceteris/project';
import { plainMessage } from './failure';
import { actions } from './index';
import { sessions, unwritten, write } from './session';
import { api, current, set } from './store';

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

/**
 * Makes a change to the open project once every earlier one is done, from the state they left: its entries are
 * appended first, then the session takes it and the working copy autosaves it, so a failed append leaves no trace.
 * opened: the session it was begun in, for one that waited on the engine first.
 */
export const persist = <C extends domain.Change>(change: (project: Project) => C, opened = sessions): Promise<C> => queuedHere(() => save(change(current().project)), { opened });

/** A job on the open project in its turn, refused once that project has closed; opened: the session it was begun in. */
export function queuedHere<T>(job: () => Promise<T>, { opened = sessions, closed }: { opened?: number; closed?: string } = {}): Promise<T> {
  return queued(() => {
    stillOpen(opened, closed);
    return job();
  });
}

export const closedFirst = (then = 'so nothing was changed') => new Error(`The project was closed before this finished, ${then}.`);

/** Refuses what was begun in a project since closed, so nothing of it goes into the next one (5.11). */
export function stillOpen(session: number, then?: string): void {
  if (session !== sessions) throw closedFirst(then);
}

/**
 * persist's body, for a job already in the queue. The log is the record: a change stands once its entries are on disk,
 * and what the log decides reopens from the log (enter), so a failed project write after them never contradicts it.
 */
export async function save<C extends domain.Change>(next: C): Promise<C> {
  const { project } = current();
  await append(next);
  take(next);
  // A change that changes nothing still saves what an earlier write couldn't.
  if (next.project !== project || unwritten) {
    await write(next.project).catch((error: unknown) => {
      throw unsaved(error, ' Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    });
  }
  return next;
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
  const session = current();
  set({ session: { ...session, project, log: [...session.log, ...entries] } });
}

/** Main makes a file from the working copy, so what an autosave couldn't put there goes first; failing again, no file is written. */
export async function catchUp(): Promise<void> {
  if (!unwritten) return;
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
