import type { Dataset, Estimand, Project, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, record, run, Story, wage1 } from './fixtures.test-util';
import { askOnAnotherDataset, confirmCard, editEstimand, openSteps, pageComplete, pickDataset, reach, renameProject, setCard, setReleased, threadOf } from './index';

describe('estimands', () => {
  const page: Estimand = {
    text: 'What is the effect of education on wages?',
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', why: 'Schooling raises productivity.', at: at(2) },
  };

  it('lets the page change freely until the first estimate, then fixes outcome, variable of interest, reading and expected sign', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;
    story.apply(record(story, run('A', ['exper'])));
    const after = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, unit: 'worker', text: 'Returns to experience?' }, now: at(0) }).project;
    expect(after.threads[0]?.estimand.unit).toBe('worker');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, outcome: { column: 'wage' } }, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: { sign: '-', at: at(2) } }, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, reading: 'association' }, now: at(0) }).project).toThrow('fixed');
    const reordered = { at: at(2), why: 'Schooling raises productivity.', sign: '+' as const };
    expect(editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: reordered }, now: at(0) }).project.threads[0]?.estimand.expected).toEqual(page.expected);
  });

  it('completes the page with the outcome, the variable of interest, the reading, the expected sign and No others; the unit and the why are optional', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const thread = (estimand: Estimand) => {
      const filled = editEstimand(story.project, { threadId: 't1', estimand, now: at(0) }).project;
      const confirmed = filled.threads[0] && setCard(filled, { threadId: 't1', card: confirmCard(filled.threads[0]) }).threads[0];
      if (!confirmed) throw new Error('The story has no estimand.');
      return confirmed;
    };
    expect(pageComplete(thread({ ...page, unit: null, expected: { sign: '+', at: at(2) } }))).toBe(true);
    for (const missing of ['reading', 'expected', 'focus', 'outcome'] as const) expect(pageComplete(thread({ ...page, [missing]: null }))).toBe(false);
  });

  it('No others holds for its variable of interest on its dataset, through built terms, a lock and an unlock (5.4)', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    const thread = () => {
      const found = story.project.threads[0];
      if (!found) throw new Error('The story has no estimand.');
      return found;
    };
    const confirm = () => setCard(story.project, { threadId: 't1', card: confirmCard(thread()) });
    story.project = reach(story.project, { threadId: 't1', step: 'model' });
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    expect(openSteps(thread())).toEqual(['estimand', 'model']);

    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('d'), now: at(4) }));
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: null }, now: at(0) }).project;
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;

    const square: TermRecipe = { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
    story.project = { ...story.project, datasets: story.project.datasets.map((d) => (d.meta.hash === hash('d') ? { ...d, terms: [square] } : d)) };
    story.apply(record(story, run('A', ['exper'])));
    story.lock('t1', 'A', 5).unlock('t1', 6);
    expect(openSteps(thread())).toBe(thread().reached);
    expect(thread().reached).toContain('model');
  });

  it('releases a column and ticks it back, each logged once, leaving No others as it is (5.4)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    story.project = setCard(story.project, { threadId: 't1', card: confirmCard(threadOf(story.project, 't1')) });
    const tick = (column: string, released: boolean, minute: number) => setReleased(story.project, { threadId: 't1', column, released, now: at(minute) });
    story.apply(tick('size', true, 3));
    expect(threadOf(story.project, 't1').released).toEqual(['size']);
    expect(tick('size', true, 4)).toEqual({ project: story.project, entries: [] });
    story.apply(tick('nonwhite', true, 4)).apply(tick('size', false, 5));
    expect(threadOf(story.project, 't1').released).toEqual(['nonwhite']);
    expect(tick('size', false, 6).entries).toEqual([]);
    expect(story.log.slice(-3)).toEqual([
      { type: 'release', at: at(3), threadId: 't1', dataset: hash('a'), column: 'size', released: true },
      { type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: true },
      { type: 'release', at: at(5), threadId: 't1', dataset: hash('a'), column: 'size', released: false },
    ]);
    expect(pageComplete(threadOf(story.project, 't1'))).toBe(true);
  });

  it('keeps its releases while its variable of interest and dataset stay, and drops them when either changes', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    const released = (project: Project) => project.threads[0]?.released;
    const withRelease = { ...story.project, threads: story.project.threads.map((t) => ({ ...t, released: ['nonwhite'] })) };
    expect(editEstimand(withRelease, { threadId: 't1', estimand: { ...page, unit: 'worker' }, now: at(4) })).toMatchObject({ entries: [] });
    expect(released(editEstimand(withRelease, { threadId: 't1', estimand: { ...page, unit: 'worker' }, now: at(4) }).project)).toEqual(['nonwhite']);
    const refocused = editEstimand(withRelease, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(4) });
    expect(released(refocused.project)).toEqual([]);
    expect(refocused.entries).toContainEqual({ type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: false, cleared: 'focus' });
    const moved = pickDataset(withRelease, { threadId: 't1', dataset: hash('d'), now: at(4) });
    expect(released(moved.project)).toEqual([]);
    expect(moved.entries).toContainEqual({ type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: false, cleared: 'dataset' });
    expect(editEstimand(refocused.project, { threadId: 't1', estimand: page, now: at(5) }).entries.filter((e) => e.type === 'release')).toEqual([]);
  });

  it('keeps its dataset once estimated', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('d'), now: at(4) }));
    expect(story.log.at(-1)).toEqual({ type: 'datasetPicked', at: at(4), threadId: 't1', dataset: hash('d') });
    story.apply(record(story, run('A', ['educ'])));
    expect(() => pickDataset(story.project, { threadId: 't1', dataset: hash('a'), now: at(5) })).toThrow('keeps its dataset');
  });

  it('copies an estimand onto another dataset by name, leaving out what the new dataset lacks', () => {
    const interaction: TermRecipe = { id: 'r1', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
    const cps: Dataset = {
      ...wage1,
      meta: { ...wage1.meta, name: 'cps.csv', hash: hash('d'), columns: ['lwage', 'schooling', 'female'].map((name) => ({ name, kind: 'numeric' as const })) },
    };
    const story = new Story().dataset().dataset(cps, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { term: 'r1' } }, now: at(0) }).project;
    story.project = { ...story.project, datasets: story.project.datasets.map((d) => (d.meta.hash === hash('a') ? { ...d, terms: [interaction] } : d)) };

    const byName = askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(4), newId: () => 'r2' });
    // With no variable of interest yet, the copy has still to be set (5.4).
    expect(byName.entries).toEqual([
      { type: 'estimandCreated', at: at(4), threadId: 't2', dataset: hash('d'), from: 't1' },
      { type: 'estimandDefined', at: at(4), threadId: 't2', question: true, outcome: page.outcome, focus: null },
    ]);
    expect(byName.project.threads[1]).toMatchObject({ dataset: hash('d'), estimand: { ...page, focus: null }, reached: ['estimand'] });

    const renamed = askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: { educ: 'schooling' }, now: at(4), newId: () => 'r2' });
    expect(renamed.project.threads[1]?.estimand).toEqual({ ...page, focus: { term: 'r2' } });
    expect(renamed.entries.at(-1)).toEqual({ type: 'estimandDefined', at: at(4), threadId: 't2', question: true, outcome: page.outcome, focus: { term: 'r2' } });
    expect(renamed.project.datasets[1]?.terms).toEqual([{ ...interaction, id: 'r2', inputs: ['schooling', 'female'] }]);
    expect(() => askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('a'), rename: {}, now: at(4), newId: () => 'r2' })).toThrow('other');
  });
});

describe('the rest of the project', () => {
  it('renames, reaches steps once and keeps one state per card', () => {
    const story = new Story().dataset().estimand('t1', 2);
    expect(renameProject(story.project, ' Wages ').name).toBe('Wages');
    expect(() => renameProject(story.project, '  ')).toThrow('name');
    let project = reach(reach(story.project, { dataset: hash('a'), step: 'clean' }), { dataset: hash('a'), step: 'clean' });
    project = reach(project, { threadId: 't1', step: 'model' });
    expect(project.reached).toEqual({ [hash('a')]: ['data', 'clean'] });
    expect(project.threads[0]?.reached).toEqual(['estimand', 'model']);
    project = setCard(project, { threadId: 't1', card: { card: 'ovb', status: 'not-checked', answers: {} } });
    project = setCard(project, { threadId: 't1', card: { card: 'ovb', status: 'reasoned', answers: { x2: 'ability' } } });
    expect(project.threads[0]?.cards).toEqual([{ card: 'ovb', status: 'reasoned', answers: { x2: 'ability' } }]);
  });
});
