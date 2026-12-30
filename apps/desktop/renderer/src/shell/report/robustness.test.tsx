// @vitest-environment jsdom
// The report's robustness table against the Robustness step's, from one project: the same rows, numbers, verdicts,
// summary and lines under it (5.8, 5.10). Each case also says what the two must hold, so neither can agree by leaving
// the same thing out (rule 2).
import type { ModelSpec, TermRecipe } from '@ceteris/contracts';
import { draftOf } from '@ceteris/project';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, hash, ready, setUp, show, state, type Kit } from '../../workflows/regression/result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
let steps: { Robustness: typeof import('../../workflows/regression/robustness/Robustness').Robustness; Report: typeof import('./Report').Report };

beforeEach(async () => {
  kit = await setUp();
  steps = { Robustness: (await import('../../workflows/regression/robustness/Robustness')).Robustness, Report: (await import('./Report')).Report };
});

afterEach(cleanup);

type Shown = { summary: string | undefined; rows: { name: string; numbers: string[]; hc3: string; n: string; holds: string }[]; under: string[] };

/** A table as either screen draws it: what differs, the SE type to the interval, HC3's p where there is one, n and Holds. */
function drawn(table: HTMLElement, nameOf: (row: HTMLElement) => string): Shown['rows'] {
  const heads = within(table).getAllByRole<HTMLTableCellElement>('columnheader');
  const at = (head: string) => {
    const i = heads.findIndex((h) => h.textContent === head);
    return i < 0 ? -1 : heads.slice(0, i).reduce((sum, h) => sum + h.colSpan, 0) - 1;
  };
  return within(table).getAllByRole('row').slice(1).map((row) => {
    const cells = within(row).getAllByRole('cell').map((cell) => cell.textContent);
    return { name: nameOf(row), numbers: cells.slice(0, 6), hc3: cells[at('HC3 p')] ?? '', n: cells[at('n')] ?? '', holds: (cells[at('Holds')] ?? '').toLowerCase() };
  });
}

const texts = (within: ParentNode, selector: string) => [...within.querySelectorAll(selector)].map((p) => p.textContent);

/** refused: how many rows the step can't add, which it names by the time every other row is in. */
async function onStep(threadId: string, refused: number): Promise<Shown> {
  const view = show(kit, `${threadId}/robustness`, <steps.Robustness threadId={threadId} />);
  await waitFor(() => {
    expect(screen.queryAllByText(/^Couldn’t add/)).toHaveLength(refused);
    expect(document.querySelector('.rob-summary')).toBeTruthy();
    expect(screen.queryByRole('row', { name: 'Adding a row' })).toBeNull();
  }, { timeout: 4_000 });
  const shown = {
    summary: texts(document, '.rob-summary')[0],
    rows: drawn(screen.getByRole('table'), (row) => within(row).getByRole('rowheader').getAttribute('aria-label') ?? ''),
    under: texts(document, '.rob-refused').map((line) => line.replace(/ Retry$/, '')),
  };
  view.unmount();
  return shown;
}

async function inReport(threadId: string): Promise<Shown> {
  show(kit, `${threadId}/report`, <steps.Report threadId={threadId} />);
  const section = (await screen.findByRole('heading', { name: 'Robustness' })).closest('section') as HTMLElement;
  const lines = texts(section, 'p');
  return {
    summary: lines.find((line) => /^(Holds in|The main result)/.test(line)),
    rows: drawn(within(section).getByRole('table'), (row) => within(row).getByRole('rowheader').textContent.replace(/^Run \d+: /, '')),
    under: lines.filter((line) => /^(No .* row:|Couldn’t|The grouping column)/.test(line)),
  };
}

const lock = async (threadId: string, spec: ModelSpec) => {
  const { run } = await kit.store.actions.estimate(threadId, draftOf(spec));
  await kit.store.actions.lock(threadId, run.id, []);
  return run.id;
};
const groupedByName = (threadId: string, card: string) => kit.store.actions.setCard(threadId, () => ({ card, status: 'reasoned', answers: { groups: 'female' } }));
const byFemale: TermRecipe = { id: 'f', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
const effect = (estimate: number, p: number) => ({ estimate, se: 0.0111, t: 2, p, ci: [estimate - 0.02, estimate + 0.02], ownSignificant: p < 0.05, conclusion: { significant: p < 0.05, borderline: false } });

const bareName = (card: string) => `The grouping column was saved only as the name female, which can’t be matched to a column of this data, so Robustness adds no row for it. Choose it again in ${card} on Check.`;

type Case = { name: string; make: (threadId: string) => Promise<unknown>; summary: string; rows: [name: string, holds: string][]; hc3?: string[]; under: string[] };
const cases: Case[] = [
  {
    name: 'OLS beside HC3, with a run from History, a row that couldn’t be added and a grouping column that can’t be matched',
    make: async (threadId) => {
      Object.assign(state, { n: 187, hc2P: 0.0612, hc2Rejects: false });
      state.refuses = (spec) => spec.se === 'HC0';
      const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
      const main = await lock(threadId, MAIN);
      await kit.store.actions.promote(threadId, main, run.id);
      await groupedByName(threadId, 'mlr2');
    },
    summary: 'Holds in 1 of 4 alternatives: same sign, significant at 5%',
    rows: [['Main result (locked)', ''], ['Without tenure', 'doesn’t hold'], ['SE: classical', 'holds'], ['SE: HC2', 'doesn’t hold'], ['Without 2 influential points', 'doesn’t hold']],
    hc3: ['0.033', '0.002', '', '', '0.422'],
    under: [bareName('MLR.2'), 'Couldn’t add SE: HC0: The engine refuses this model.'],
  },
  {
    name: 'a random effects model on a panel that rules a row out, with a row that couldn’t be added',
    make: async (threadId) => {
      state.unheld = { neverChange: ['educ'], collinear: [] };
      state.refuses = (spec) => spec.se === 'classical';
      await kit.store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
      await lock(threadId, { ...MAIN, estimator: { kind: 're', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' });
      // The unit is the grouping on a panel, so a column a card named before is no row's.
      await groupedByName(threadId, 'mlr2');
    },
    summary: 'Holds in 1 of 1 alternative: same sign, significant at 5%',
    rows: [['Main result (locked)', ''], ['Estimator: pooled OLS', 'holds']],
    under: ['No fixed effects row: educ never changes within nr, so fixed effects can’t estimate it.', 'Couldn’t add SE: classical: The engine refuses this model.'],
  },
  {
    name: 'a random effects model whose panel was undeclared since, still ruled by its own unit',
    make: async (threadId) => {
      state.unheld = { neverChange: ['educ'], collinear: [] };
      await kit.store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
      await lock(threadId, { ...MAIN, estimator: { kind: 're', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' });
      await kit.store.actions.setPanel(hash, null);
    },
    summary: 'Holds in 2 of 2 alternatives: same sign, significant at 5%',
    rows: [['Main result (locked)', ''], ['SE: classical', 'holds'], ['Estimator: pooled OLS', 'holds']],
    under: ['No fixed effects row: educ never changes within nr, so fixed effects can’t estimate it.'],
  },
  {
    name: 'OLS on a panel with repeated rows, its unit renamed since: named as the locked model has it',
    make: async (threadId) => {
      Object.assign(state, { influential: [], repeats: 3 });
      await kit.store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
      await lock(threadId, { ...MAIN, se: 'cluster', clusterBy: 'nr' });
      await kit.store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'nr', to: 'person' } }]);
    },
    summary: 'Holds in 5 of 5 alternatives: same sign, significant at 5%',
    rows: [['Main result (locked)', ''], ['SE: classical', 'holds'], ['SE: HC0', 'holds'], ['SE: HC1', 'holds'], ['SE: HC2', 'holds'], ['SE: HC3', 'holds']],
    under: ['No fixed effects or random effects row: 3 rows repeat a pair of nr and year, which neither estimator can use.'],
  },
  {
    name: 'a 2SLS model with a row that couldn’t be added and a grouping column that can’t be matched',
    make: async (threadId) => {
      state.influential = [];
      state.refuses = (spec) => spec.se === 'classical';
      await lock(threadId, { ...MAIN, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['female'] } });
      await groupedByName(threadId, 'iv2');
    },
    summary: 'Holds in 1 of 1 alternative: same sign, significant at 5%',
    rows: [['Main result (locked)', ''], ['Estimator: OLS', 'holds']],
    under: [bareName('2SLS.2'), 'Couldn’t add SE: classical: The engine refuses this model.'],
  },
  {
    name: 'an interaction, each row read at 0 and at 1',
    make: async (threadId) => {
      state.influential = [];
      state.refuses = (spec) => spec.se === 'HC2' || spec.se === 'HC3';
      state.helps = (request, spec) =>
        request.kind === 'interaction' && request.term === 'educ'
          ? { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, 0.0011) }, { at: 1, ...effect(0.0512, spec.se === 'HC0' ? 0.0312 : 0.0812) }] }
          : undefined;
      await kit.store.actions.changeTerms(hash, () => [byFemale]);
      await lock(threadId, { ...MAIN, regressors: [...MAIN.regressors, 'female', 'educ_female'] });
    },
    summary: 'Holds in 1 of 2 alternatives: same sign, significant at 5% at female = 0, not significant at 5% at female = 1',
    rows: [
      ['Main result (locked), at female = 0', ''],
      ['Main result (locked), at female = 1', ''],
      ['SE: classical, at female = 0', 'holds'],
      ['SE: classical, at female = 1', 'holds'],
      ['SE: HC0, at female = 0', 'holds'],
      ['SE: HC0, at female = 1', 'doesn’t hold'],
    ],
    under: ['Couldn’t add SE: HC2: The engine refuses this model.', 'Couldn’t add SE: HC3: The engine refuses this model.'],
  },
];

test.each(cases)('the report’s robustness table is the Robustness step’s: $name', async ({ make, summary, rows, hc3 = rows.map(() => ''), under }) => {
  const threadId = await ready(kit);
  await make(threadId);
  const step = await onStep(threadId, under.filter((line) => line.startsWith('Couldn’t add')).length);
  const report = await inReport(threadId);
  expect({ ...step, rows: step.rows.map(({ name, holds }) => [name, holds]) }).toEqual({ summary, rows, under });
  expect(report.rows.map((row) => row.hc3)).toEqual(hc3);
  // The report's HC3 column is blank on a line judged by its own p (5.8).
  expect(report).toEqual({ ...step, rows: step.rows.map((row, i) => ({ ...row, hc3: hc3[i] && row.hc3 })) });
});
