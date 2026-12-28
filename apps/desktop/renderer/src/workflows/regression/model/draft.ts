// What the next Estimate on Model asks for (5.5, P2.2, P2.3): one value, and each change to it one step from a draft to the
// next. Variables are held as references, so a Rename since leaves the draft on the same ones.
import type { Dataset, Estimand, LogEntry, Project, Run, VariableRef } from '@ceteris/contracts';
import { changedSince, draftOf, frameOf, refOf, rowMade, sameRef, sameValue, seStart, specNow, specToEstimate, startingModel, variableName, type EstimatorChoice, type LockId, type ModelDraft, type SeChoice } from '@ceteris/project';
import type { PanelChoice } from '../shared';
import { arrange, move } from './line';

/** The instruments row, 'none' while it is closed (P2.3). */
type InstrumentDraft = { endogenous: VariableRef; instruments: VariableRef[] };
type Row = InstrumentDraft | 'none';
export type Instruments = { endogenous: string; instruments: string[] };

/**
 * What the next model grows from beside its equation. of: which equation it is, counted up as the user starts from another
 * run, so an estimate that lands knows its own; from: the run whose estimator and SEs it starts with, null for the one on
 * screen, as while the equation is untouched (ownRun); parent: the run it comes from (5.10), where that is another; chosen:
 * the estimator the user chose for it, null until they do (P2.2); changes: the lock there was when they did, which goes once
 * a model comes of it (4.3); own: whether it keeps that run's estimator and SEs whatever an estimate asked for before gives,
 * as Check opened Model with them (P2.3).
 */
export type Grows = { of: number; from: string | null; parent?: string; chosen: PanelChoice | null; changes?: LockId | null; own?: true };
/** What an estimate was asked for: the equation, null for the run on screen where that is not the equation's, and the estimator the equation had. */
export type AskedFor = { of: number | null; kind: EstimatorChoice['kind'] | null };

/** line, instruments: absent while untouched, when they are what Model opened with. */
export type Draft = { line?: VariableRef[]; instruments?: Row; grows: Grows };
export const UNTOUCHED: Draft = { grows: { of: 0, from: null, chosen: null } };

type Opened = { line: VariableRef[]; instruments: Row };

/** What a draft is read against. run: the one on screen; opened: what Model opened with. */
export type DraftContext = {
  project: Project;
  log: LogEntry[];
  dataset: Dataset;
  run: Run | null;
  outcome: string;
  /** The variable of interest and every term built from it, which stay at the front. */
  focusTerms: ReadonlySet<string>;
  opened: Opened;
};

export const refIn = (name: string, { meta, clean, terms }: Dataset): VariableRef | null => refOf(name, meta.columns, clean, terms);
const refsIn = (names: string[], dataset: Dataset) => names.flatMap((name) => refIn(name, dataset) ?? []);
const namesIn = (refs: VariableRef[], { clean, terms }: Dataset) => refs.flatMap((ref) => variableName(ref, clean, terms) ?? []);

/** A run's equation and instruments row, read under its own frame's names. */
function parts(project: Project, dataset: Dataset, run: Run): Opened {
  const { regressors, estimator } = run.spec;
  const frame = frameOf(project, dataset, run);
  const iv = estimator.kind === '2sls' ? estimator : null;
  const endogenous = iv && refIn(iv.endogenous, frame);
  return { line: refsIn(regressors, frame), instruments: iv && endogenous ? { endogenous, instruments: refsIn(iv.instruments, frame) } : 'none' };
}

/** Whether a line is of the question as it stands, its variable of interest first and its outcome nowhere in it. */
export const answers = (line: VariableRef[], { outcome, focus }: Estimand): boolean => sameRef(line[0] ?? null, focus) && !line.some((ref) => sameRef(ref, outcome));

/** What Model opens with: the run on screen's equation and row while they answer the question, else the variable of interest alone. */
export function opening(project: Project, dataset: Dataset, run: Run | null, estimand: Estimand): Opened {
  const own = run && parts(project, dataset, run);
  return own && answers(own.line, estimand) ? own : { line: estimand.focus ? [estimand.focus] : [], instruments: 'none' };
}

export const lineOf = (draft: Draft, at: DraftContext): VariableRef[] => draft.line ?? at.opened.line;
export const regressorsOf = (draft: Draft, at: DraftContext): string[] => namesIn(lineOf(draft, at), at.dataset);
export const rowOf = (draft: Draft, at: DraftContext): Row => draft.instruments ?? at.opened.instruments;

/** The row by name: null while it is closed, or once its regressor has left the equation; a deleted variable leaves it. */
function instrumentsIn(draft: Draft, at: DraftContext): Instruments | null {
  const row = rowOf(draft, at);
  const endogenous = row === 'none' ? null : variableName(row.endogenous, at.dataset.clean, at.dataset.terms);
  if (row === 'none' || endogenous === null || !regressorsOf(draft, at).includes(endogenous)) return null;
  return { endogenous, instruments: namesIn(row.instruments, at.dataset) };
}

/** The run a model comes from, which History names it by (5.10). run: the one on screen. */
export const parentOf = ({ parent, from }: Grows, run: Run | null): string | undefined => parent ?? from ?? run?.id;

/** The run whose estimator and SEs the next model starts with. Pooled OLS is chosen where the model a row was made under chose it: the row's own panel is no such choice (P2.2). */
function basisOf({ grows }: Draft, { project, log, run }: DraftContext): Run | null {
  const from = project.runs.find((r) => r.id === grows.from) ?? run;
  return from && rowMade(log, from.id) ? { ...from, panel: project.runs.find((r) => r.id === from.parentId)?.panel ?? null } : from;
}

/** The estimator the user chose where a model has one: 2SLS is pooled OLS with a row of instruments (P2.3). */
export const chosenIn = ({ kind }: EstimatorChoice): PanelChoice => (kind === '2sls' ? 'ols' : kind);

/** The estimator the draft has beside its row, null until one is chosen on a panel (P2.2). */
function chosenFor(draft: Draft, at: DraftContext): PanelChoice | null {
  if (!at.dataset.panel) return 'ols';
  const start = startingModel(at.project, at.dataset, basisOf(draft, at)).estimator;
  return draft.grows.chosen ?? (start && chosenIn(start));
}
export const pooled = (draft: Draft, at: DraftContext): boolean => chosenFor(draft, at) === 'ols';
/** The instruments of the model the draft makes: only a pooled one has any (P2.3). */
export const instrumentsOf = (draft: Draft, at: DraftContext): Instruments | null => (pooled(draft, at) ? instrumentsIn(draft, at) : null);

/** The SEs a model starts with: those of the run it grows from under its own estimator, a new model's under another (P2.2). */
export const startingSe = (estimator: EstimatorChoice | null, of: Run | null, { project, dataset }: DraftContext): SeChoice =>
  estimator === null || !of || estimator.kind === of.spec.estimator.kind ? startingModel(project, dataset, of).se : seStart(dataset);

/** 2SLS while the row holds an instrument, else OLS. */
function pooledBy(row: Instruments | null): EstimatorChoice {
  return row && row.instruments.length > 0 ? { kind: '2sls', ...row } : { kind: 'ols' };
}

/** The model Estimate asks for. */
export function modelOf(draft: Draft, at: DraftContext): ModelDraft {
  const chosen = chosenFor(draft, at);
  const estimator = chosen === 'ols' ? pooledBy(instrumentsIn(draft, at)) : chosen && { kind: chosen };
  return { outcome: at.outcome, regressors: regressorsOf(draft, at), estimator, se: startingSe(estimator, basisOf(draft, at), at) };
}

/**
 * What differs between a run and the draft (5.5). A draft that makes no model is another equation than any run's. Until an
 * estimator is chosen on a panel declared since the run on screen, the draft is still OLS or 2SLS by its own row, under
 * the run's SEs, since the next model starts from the panel's (P2.2).
 */
export function changedFrom(run: Run, draft: Draft, at: DraftContext): { equation: boolean; data: boolean } {
  const { project, dataset } = at;
  const now = specNow(project, dataset, run);
  const model = modelOf(draft, at);
  const made = specToEstimate(dataset, model.estimator ? model : { ...model, estimator: pooledBy(instrumentsIn(draft, at)), se: draftOf(now).se }, 0);
  return 'spec' in made ? changedSince(project, dataset, run, made.spec) : { equation: true, data: changedSince(project, dataset, run, now).data };
}

/** Whether the draft's change from was to now unlocks the locked model (4.3): it asks for another equation than it did, and than that model's. */
export function unlocks(locked: Run, was: Draft, now: Draft, at: DraftContext): boolean {
  const [before, after] = [modelOf(was, at), modelOf(now, at)];
  return !(sameValue(before.regressors, after.regressors) && sameValue(before.estimator, after.estimator)) && changedFrom(locked, now, at).equation;
}

/** The draft with another equation or row, which closes once its regressor has left the equation. */
function edited(draft: Draft, change: Partial<Opened>, at: DraftContext): Draft {
  const to: Draft = { ...draft, ...change };
  return rowOf(to, at) !== 'none' && !instrumentsIn(to, at) ? { ...to, instruments: 'none' } : to;
}

/** Adds the terms that neither the equation nor its instruments have, at a place or the end; the same draft when there are none. */
export function add(draft: Draft, terms: string[], at: DraftContext, place?: number): Draft {
  const held = regressorsOf(draft, at);
  const fresh = terms.filter((t) => !held.includes(t) && !instrumentsOf(draft, at)?.instruments.includes(t));
  if (fresh.length === 0) return draft;
  const where = place ?? held.length;
  return edited(draft, { line: refsIn(arrange([...held.slice(0, where), ...fresh, ...held.slice(where)], at.focusTerms), at.dataset) }, at);
}

export const remove = (draft: Draft, terms: string[], at: DraftContext): Draft =>
  edited(draft, { line: refsIn(regressorsOf(draft, at).filter((t) => !terms.includes(t)), at.dataset) }, at);

/** Moves a term; the variable of interest stays first, and the terms built from it before the rest. The same draft when nothing moves. */
export function place(draft: Draft, term: string, to: number, at: DraftContext): Draft {
  const held = regressorsOf(draft, at);
  const next = arrange(move(held, held.indexOf(term), Math.max(1, to)), at.focusTerms);
  return sameValue(next, held) ? draft : { ...draft, line: refsIn(next, at.dataset) };
}

export function openInstruments(draft: Draft, name: string, at: DraftContext): Draft {
  const endogenous = refIn(name, at.dataset);
  return endogenous ? edited(draft, { instruments: { endogenous, instruments: [] } }, at) : draft;
}
/** With the terms that neither the row nor the equation has among the instruments, whose they are; null when there are none, or no row that the model takes. */
export function addInstruments(draft: Draft, terms: string[], at: DraftContext): { draft: Draft; endogenous: string; fresh: string[] } | null {
  const row = rowOf(draft, at);
  const now = instrumentsOf(draft, at);
  if (row === 'none' || !now) return null;
  const held = regressorsOf(draft, at);
  const fresh = terms.filter((t) => !now.instruments.includes(t) && !held.includes(t));
  if (fresh.length === 0) return null;
  return { draft: edited(draft, { instruments: { ...row, instruments: [...row.instruments, ...refsIn(fresh, at.dataset)] } }, at), endogenous: now.endogenous, fresh };
}
export function removeInstrument(draft: Draft, name: string, at: DraftContext): Draft {
  const row = rowOf(draft, at);
  if (row === 'none') return draft;
  return edited(draft, { instruments: { ...row, instruments: row.instruments.filter((ref) => variableName(ref, at.dataset.clean, at.dataset.terms) !== name) } }, at);
}
export const stopInstruments = (draft: Draft, at: DraftContext): Draft => edited(draft, { instruments: 'none' }, at);

/** The draft under the question as it stands: a line of another question starts again, and an instrument that is the outcome now leaves its row (P2.3). The same draft while it answers it. */
export function answering(draft: Draft, at: DraftContext, estimand: Estimand): Draft {
  const line = lineOf(draft, at);
  if (answers(line, estimand)) return instrumentsIn(draft, at)?.instruments.includes(at.outcome) ? removeInstrument(draft, at.outcome, at) : draft;
  const { line: fresh } = opening(at.project, at.dataset, at.run, estimand);
  return sameValue(line, fresh) ? draft : { line: fresh, instruments: 'none', grows: { of: draft.grows.of + 1, from: null, chosen: null } };
}

/** An estimator chosen by name closes the row (P2.3). grows: how it waits for Estimate, or grows from the run on screen when it is estimated at once. */
export const chooseEstimator = (draft: Draft, grows: Omit<Grows, 'of'>): Draft => ({ ...draft, instruments: 'none', grows: { of: draft.grows.of, ...grows } });

/** History's "start from this run": its equation and row come back, and the next model grows from it. parent: the run it comes from, for a row the app made the locked model it was made under (5.10). */
export const startFrom = (draft: Draft, from: Run, { project, dataset }: DraftContext, parent: string): Draft => ({ ...parts(project, dataset, from), grows: { of: draft.grows.of + 1, from: from.id, parent, chosen: null } });

/** The draft with the run on screen as its own once it has an equation of its own, so that an unlock or another estimate, which puts another there, leaves what it comes from (4.3, 5.10). The same draft otherwise. */
export const ownRun = (draft: Draft, { run }: DraftContext): Draft =>
  draft.line && run && draft.grows.from === null ? { ...draft, grows: { ...draft.grows, from: run.id } } : draft;

/** Its instruments are counted as held, since one built after an estimate was asked has no name in what that was read against. */
export function askedOf(draft: Draft, at: DraftContext): AskedFor {
  const row = rowOf(draft, at);
  const chosen = chosenFor(draft, at);
  return { of: draft.grows.of, kind: chosen === 'ols' && row !== 'none' && row.instruments.length > 0 ? '2sls' : chosen };
}

/**
 * The draft once the model asked for is kept as a run, which the next one then comes from, unless the user has started
 * from another run since. An estimator that still waits for Estimate stays chosen, and an equation whose estimator changed
 * meanwhile, as by its instruments, keeps its own and its SEs (P2.3).
 */
export function landedOn(draft: Draft, asked: AskedFor, { id, spec }: Run, at: DraftContext): Draft {
  const { of, chosen, changes } = draft.grows;
  if (of !== asked.of) return draft;
  if (draft.grows.own || (draft.line && askedOf(draft, at).kind !== asked.kind)) return { ...draft, grows: { ...draft.grows, parent: id } };
  const own = { of, from: draft.line ? id : null, chosen: null };
  return { ...draft, grows: chosen === null || chosen === chosenIn(spec.estimator) ? own : { ...own, chosen, changes } };
}
