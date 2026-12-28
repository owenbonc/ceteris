// @vitest-environment jsdom
// The frame each screen asks the engine for, over the real store and bridge: the exact request (a hook keeps its answer
// by it), and the key every request on that frame then carries.
import type { ColumnMeta, Dataset, TermRecipe } from '@ceteris/contracts';
import { READING } from '@ceteris/contracts/reading.test-util';
import { createProject, draftOf } from '@ceteris/project';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { engine, fakeBridge, hash, MAIN, ready, setUp, state, type Kit } from '../../workflows/regression/result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

const square: TermRecipe = { id: 'sq', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
const data: Dataset = {
  // More rows than the fake engine's frame has, so a count of the frame's can't be the file's.
  meta: { name: 'wage1.csv', format: 'csv', rows: 600, hash, reading: { ...READING, firstRow: 3 }, columns: ['lwage', 'educ', 'exper', 'nr', 'year'].map((name): ColumnMeta => ({ name, kind: 'numeric' })) },
  clean: [{ id: 'm', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } }],
  terms: [square],
  overlap: [],
  recipeHistory: [],
  panel: { unit: 'nr', time: 'year' },
};

/** The request for the data's frame with these terms, after this Clean pipeline, as sent. */
const pipeline = (terms = data.terms, clean = data.clean) => ['applyPipeline', JSON.stringify({ dataset: hash, firstRow: 3, csv: READING.csv, clean, terms })];
/** A request on that frame, by its key. */
const on = (type: string, terms = data.terms) => {
  const said = engine('applyPipeline', { clean: data.clean, terms }) as { pipelineHash: string; recipeHash: string };
  // The fake keeps what it is asked, and this was the test's own question.
  state.asked.pop();
  return [type, JSON.stringify({ dataset: hash, pipeline: said.pipelineHash, recipes: said.recipeHash })];
};
/** Every request sent since before, each by its key, or whole when it makes a frame. */
const sent = (before = 0) => state.asked.slice(before).filter(({ type }) => type !== 'init').map(({ type, payload }) => [type, JSON.stringify(payload.key ?? payload)]);

let kit: Kit;
beforeEach(async () => {
  kit = await setUp();
});
afterEach(cleanup);

test('the variable details and the builder’s checks', async () => {
  const { categoriesOf, groupCounts, refusedRows, summaryOf } = await import('../../workflows/regression/model/terms/frame');
  // The fake engine gives no summary, so each of these ends once its frame's summary is asked for.
  await summaryOf(data, 'educ', 'numeric').catch(() => undefined);
  await categoriesOf(data, ['year']).catch(() => undefined);
  await groupCounts(data, ['year'], [[1980]]).catch(() => undefined);
  await refusedRows(data, 'educ');
  const asked = sent();
  const probed = state.asked.filter(({ type }) => type === 'applyPipeline').slice(2).map(({ payload }) => payload.terms as TermRecipe[]);
  expect(probed.map((terms) => terms.map(({ id, kind }) => [id, kind]))).toEqual([[['sq', 'power'], ['__probe', 'dummies']], [['sq', 'power'], ['__probe', 'log']]]);
  expect(asked).toEqual([pipeline(), on('summarize'), pipeline(), on('summarize'), pipeline(probed[0]), on('summarize', probed[0]), pipeline(probed[1])]);
});

test('Model’s facts of a panel, and none without one', async () => {
  const { usePanelFacts } = await import('../../workflows/regression/model/panel');
  const noPanel: Dataset = { ...data, panel: null };
  const { rerender } = renderHook(({ dataset }: { dataset: Dataset }) => usePanelFacts(dataset, 'educ'), { initialProps: { dataset: noPanel } });
  expect(sent()).toEqual([]);
  rerender({ dataset: data });
  await waitFor(() => { expect(sent()).toEqual([pipeline(), on('summarize')]); });
});

test('the terms built from the variable of interest, and none before one is chosen', async () => {
  const { useBuiltTerms } = await import('../estimand/OtherTerms');
  const { result, rerender } = renderHook(({ focus }) => useBuiltTerms(data, focus), { initialProps: { focus: undefined as string | undefined } });
  expect(sent()).toEqual([]);
  rerender({ focus: 'educ' });
  await waitFor(() => { expect(result.current.pending).toBe(false); });
  expect(sent()).toEqual([pipeline(), on('builtFromFocus')]);
});

test('the report’s shape of a declared panel, before any built term', async () => {
  const { loadReport } = await import('../report/load');
  const project = { ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T09:00:00.000Z' }), datasets: [data] };
  expect((await loadReport(project, [], [])).panels).toHaveProperty(hash);
  expect(sent()).toEqual([pipeline([]), on('panelShape', [])]);
});

test('Check’s rows left after the Clean pipeline and recipes it is given, its plots on the run’s own frame', async () => {
  const { useAnswers } = await import('../../workflows/regression/check/useAnswers');
  const { run } = await kit.store.actions.estimate(await ready(kit), draftOf(MAIN));
  const before = state.asked.length;
  const { result } = renderHook(() => useAnswers(run, data, [], [square, square], false));
  await waitFor(() => { expect(result.current.cleaned).toBe(526); });
  const asked = sent(before);
  expect(asked.filter(([type]) => type === 'applyPipeline')).toEqual([pipeline([square, square], [])]);
  expect(asked.filter(([type]) => type === 'diagnose')).toEqual([['diagnose', JSON.stringify({ dataset: hash, pipeline: run.pipelineHash, recipes: run.recipeHash })]]);
});
