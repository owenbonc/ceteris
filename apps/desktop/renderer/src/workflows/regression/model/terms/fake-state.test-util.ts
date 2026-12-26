// A stand-in for the renderer store in component tests: the session and its changes go through @ceteris/project's own
// operations, and the engine answers from a handler each test sets. Tests mock '../state' with this module.
import { DEFAULT_SETTINGS, type CardState, type Estimand, type LogEntry, type Project, type TermRecipe } from '@ceteris/contracts';
import * as domain from '@ceteris/project';
import { useSyncExternalStore } from 'react';
import { vi } from 'vitest';

type Session = { project: Project; path: string | null; log: LogEntry[]; warnings: string[] };
type Handler = (type: string, payload: Record<string, unknown>) => unknown;

let session: Session | null = null;
let handler: Handler = (type) => {
  throw new Error(`The test engine has no answer for ${type}.`);
};
const listeners = new Set<() => void>();
function update(project: Project, entries: LogEntry[] = []) {
  if (!session) throw new Error('No project is open.');
  session = { ...session, project, log: [...session.log, ...entries] };
  for (const listener of listeners) listener();
}
const current = () => {
  if (!session) throw new Error('No project is open.');
  return session.project;
};

/** Opens the project in the fake store, with its log. */
export function seed(project: Project, log: LogEntry[] = []): void {
  session = { project, path: null, log, warnings: [] };
  for (const listener of listeners) listener();
}
export const answer = (next: Handler) => {
  handler = next;
};
export const project = (): Project => current();

export const useSession = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => session,
  );
export const useSettings = () => DEFAULT_SETTINGS;
export const useTipsDone = () => [];
export const plainMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const onProjectClosed = () => undefined;
export const engine = { request: vi.fn((type: string, payload: Record<string, unknown>) => Promise.resolve().then(() => handler(type, payload))) };

/** Runs a domain operation as the store does: a refused change rejects, and nothing changes. */
const run = (operation: () => void): Promise<void> => {
  try {
    operation();
    return Promise.resolve();
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
};

export const actions = {
  navigate: vi.fn(),
  fail: vi.fn(),
  retireTip: vi.fn(() => Promise.resolve()),
  setSettings: vi.fn(() => Promise.resolve()),
  newEstimand: vi.fn(() => Promise.resolve()),
  askOnAnotherDataset: vi.fn(() => Promise.resolve()),
  editEstimand: vi.fn((threadId: string, estimand: Estimand) =>
    run(() => {
      const change = domain.editEstimand(current(), { threadId, estimand, now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  pickDataset: vi.fn((threadId: string, dataset: string) =>
    run(() => {
      const change = domain.pickDataset(current(), { threadId, dataset, now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  changeTerms: vi.fn((dataset: string, change: (terms: TermRecipe[]) => TermRecipe[]) =>
    run(() => { update(domain.changeTerms(current(), { dataset, terms: change(domain.datasetOf(current(), dataset).terms) })); }),
  ),
  changeRecipe: vi.fn((dataset: string, from: string, recipe: TermRecipe) => run(() => { update(domain.changeRecipe(current(), { dataset, from, recipe })); })),
  renameColumn: vi.fn((dataset: string, column: string, to: string) =>
    run(() => {
      const change = domain.renameColumn(current(), { dataset, column, to, blockId: crypto.randomUUID(), pipelineHash: 'b'.repeat(64), now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  addBuiltFrom: vi.fn((dataset: string, column: string, input: string) =>
    run(() => {
      const change = domain.addBuiltFrom(current(), { dataset, column, input, now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  release: vi.fn((threadId: string, column: string, released: boolean) =>
    run(() => {
      const change = domain.setReleased(current(), { threadId, column, released, now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  setCard: vi.fn((threadId: string, change: (cards: CardState[]) => CardState) =>
    run(() => {
      const next = domain.setCard(current(), { threadId, card: change(domain.threadOf(current(), threadId).cards), now: new Date().toISOString() });
      update(next.project, next.entries);
    }),
  ),
  describeColumn: vi.fn((dataset: string, column: string, description: string) =>
    run(() => {
      const change = domain.describeColumn(current(), { dataset, column, description, now: new Date().toISOString() });
      update(change.project, change.entries);
    }),
  ),
  reach: vi.fn((route: { threadId: string; step: 'model' }) => run(() => { update(domain.reach(current(), { threadId: route.threadId, step: route.step })); })),
};
