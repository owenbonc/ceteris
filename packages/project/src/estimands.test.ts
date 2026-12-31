import type { Dataset, Estimand, Project, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, record, run, Story, wage1 } from './fixtures.test-util';
import { askOnAnotherDataset, confirmCard, editEstimand, openSteps, pageComplete, pageNeeds, countLine, estimandMarking, pickDataset, reach, removable, removeEstimand, renameProject, reopened, retypedReason, retypedVariables, setCard, setColumnType, setReleased, threadOf, written } from './index';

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
    expect(pageComplete(story.project, thread({ ...page, unit: null, expected: { sign: '+', at: at(2) } }))).toBe(true);
    for (const missing of ['reading', 'expected', 'focus', 'outcome'] as const) expect(pageComplete(story.project, thread({ ...page, [missing]: null }))).toBe(false);
    expect(pageNeeds(story.project, thread({ ...page, reading: null }))).toEqual(['reading']);
    expect(pageNeeds(story.project, { ...thread({ ...page, outcome: null, focus: null }), dataset: null })).toEqual(['dataset', 'outcome', 'focus']);
    expect(pageNeeds(story.project, { ...thread(page), cards: [] })).toEqual(['others']);
  });

  it('asks again for an outcome or variable of interest whose column is no longer a number, until the first estimate fixes them (5.4)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    story.project = setCard(story.project, { threadId: 't1', card: confirmCard(threadOf(story.project, 't1')) });
    story.project = reach(story.project, { threadId: 't1', step: 'model' });
    const retype = (project: Project, column: string, kind: 'categorical' | 'numeric') => setColumnType(project, { dataset: hash('a'), column, type: { kind } });
    const needs = (project: Project) => pageNeeds(project, threadOf(project, 't1'));
    const steps = (project: Project) => openSteps(project, threadOf(project, 't1'));

    const outcome = retype(story.project, 'lwage', 'categorical');
    expect(needs(outcome)).toEqual(['outcome']);
    expect(steps(outcome)).toEqual(['estimand']);
    expect(needs(retype(story.project, 'educ', 'categorical'))).toEqual(['focus']);
    expect(needs(retype(outcome, 'lwage', 'numeric'))).toEqual([]);
    expect(steps(retype(outcome, 'lwage', 'numeric'))).toEqual(['estimand', 'model']);

    const square: TermRecipe = { id: 'r1', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
    const withTerm: Project = { ...story.project, datasets: story.project.datasets.map((d) => ({ ...d, terms: [square] })) };
    const builtOutcome = editEstimand(withTerm, { threadId: 't1', estimand: { ...page, outcome: { term: 'r1' } }, now: at(0) }).project;
    expect(needs(builtOutcome)).toEqual([]);
    const missingTerm: Project = { ...builtOutcome, datasets: builtOutcome.datasets.map((d) => ({ ...d, terms: [] })) };
    expect(needs(missingTerm)).toEqual(['outcome']);

    story.apply(record(story, run('A', ['educ'])));
    expect(needs(retype(story.project, 'lwage', 'categorical'))).toEqual([]);
    expect(steps(retype(story.project, 'lwage', 'categorical'))).toEqual(threadOf(story.project, 't1').reached);

    const ds = (project: Project) => project.datasets[0] as Dataset;
    expect(retypedVariables(ds(story.project), page)).toEqual([]);
    expect(retypedReason([])).toBeNull();
    expect(retypedVariables(ds(outcome), page)).toEqual(['outcome']);
    expect(retypedReason(['outcome'])).toBe('The outcome is no longer a number. Change its type back on Data.');
    expect(retypedVariables(ds(retype(story.project, 'educ', 'categorical')), page)).toEqual(['focus']);
    expect(retypedReason(['focus'])).toBe('The variable of interest is no longer a number. Change its type back on Data.');
    const both = retype(outcome, 'educ', 'categorical');
    expect(retypedVariables(ds(both), page)).toEqual(['outcome', 'focus']);
    expect(retypedReason(['outcome', 'focus'])).toBe('The outcome and variable of interest are no longer numbers. Change their types back on Data.');

    const categoricalTarget: Dataset = { ...wage1, meta: { ...wage1.meta, hash: hash('d'), columns: wage1.meta.columns.map((c) => (c.name === 'lwage' ? { name: c.name, kind: 'categorical' } : c)) } };
    const withTarget = new Story().dataset().dataset(categoricalTarget, 2).estimand('t1', 3);
    withTarget.project = editEstimand(withTarget.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    const copied = askOnAnotherDataset(withTarget.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(4), newId: () => 'r2' }).project;
    expect(threadOf(copied, 't2').estimand).toMatchObject({ outcome: null, focus: { column: 'educ' } });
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
    expect(openSteps(story.project, thread())).toEqual(['estimand']);
    story.project = confirm();
    expect(openSteps(story.project, thread())).toEqual(['estimand', 'model']);

    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;
    expect(openSteps(story.project, thread())).toEqual(['estimand']);
    story.project = confirm();
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('d'), now: at(4) }));
    expect(openSteps(story.project, thread())).toEqual(['estimand']);
    story.project = confirm();
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: null }, now: at(0) }).project;
    expect(openSteps(story.project, thread())).toEqual(['estimand']);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;

    const square: TermRecipe = { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
    story.project = { ...story.project, datasets: story.project.datasets.map((d) => (d.meta.hash === hash('d') ? { ...d, terms: [square] } : d)) };
    story.apply(record(story, run('A', ['exper'])));
    story.lock('t1', 'A', 5).unlock('t1', 6);
    expect(openSteps(story.project, thread())).toBe(thread().reached);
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
    expect(pageComplete(story.project, threadOf(story.project, 't1'))).toBe(true);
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

describe('removing an estimand (5.4)', () => {
  const second: Dataset = { ...wage1, meta: { ...wage1.meta, name: 'second.csv', hash: hash('d') }, overlap: [{ with: hash('a'), share: 0.94, reverse: 0.94 }] };
  const remove = (story: Story, threadId: string, minute: number) => story.apply(removeEstimand(story.project, { threadId, now: at(minute), log: story.log }));
  const copy = (story: Story, from: string, threadId: string, minute: number) =>
    story.apply(askOnAnotherDataset(story.project, { from, threadId, dataset: hash('d'), rename: {}, now: at(minute), newId: () => 'r' }));

  it('takes a blank or a written one out of the project, the log keeping a line, and out of the count', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).estimand('t2', 4).blank('t3', 5);
    remove(remove(story, 't2', 6), 't3', 7);
    expect(story.project.threads.map((t) => t.id)).toEqual(['t1']);
    expect(story.log.slice(-2)).toEqual([{ type: 'estimandRemoved', at: at(6), threadId: 't2' }, { type: 'estimandRemoved', at: at(7), threadId: 't3' }]);
    expect(countLine(story.log)).toBe('1 estimand: 1 planned, 0 exploratory');
    expect(() => remove(story, 't2', 8)).toThrow('no estimand t2');
  });

  it.each<[string, (story: Story) => Story]>([
    ['a run', (story) => story.run('t1', 'A', ['educ'], 3)],
    ['a run the project lost, which the log has', (story) => {
      story.run('t1', 'A', ['educ'], 3);
      story.project = { ...story.project, runs: [] };
      return story;
    }],
    ['a look', (story) => {
      story.log.push({ type: 'look', at: at(3), runId: 'A', threadId: 't1' });
      return story;
    }],
    ['a released column', (story) => story.apply(setReleased(story.project, { threadId: 't1', column: 'exper', released: true, now: at(3) }))],
    ['a column released and ticked back', (story) =>
      story
        .apply(setReleased(story.project, { threadId: 't1', column: 'exper', released: true, now: at(3) }))
        .apply(setReleased(story.project, { threadId: 't1', column: 'exper', released: false, now: at(4) }))],
    ['a copy on another dataset', (story) => copy(story.dataset(second, 3), 't1', 't2', 4)],
  ])('refuses one with %s', (_what, done) => {
    const story = new Story().dataset().estimand('t1', 2);
    expect(removable(story.log, 't1')).toBe(true);
    done(story);
    const { project, log } = story;
    expect(removable(log, 't1')).toBe(false);
    expect(() => removeEstimand(project, { threadId: 't1', now: at(9), log })).toThrow('can’t be deleted');
  });

  it('another estimand’s run, look or release keeps nothing, and a source can go once its copy has', () => {
    const story = new Story().dataset().dataset(second, 1).estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4).estimand('t2', 5);
    copy(story, 't2', 't3', 6);
    expect(estimandMarking(story.log, 't3')).toEqual({ kind: 'exploratory', overlap: { from: 't2', share: 0.94 } });
    expect([removable(story.log, 't2'), removable(story.log, 't3')]).toEqual([false, true]);
    remove(remove(story, 't3', 7), 't2', 8);
    expect(countLine(story.log)).toBe('1 estimand: 1 planned, 0 exploratory');
  });

  it('stays removed on opening when only the log took it (rule 6, 5.11)', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).blank('t2', 5);
    const unsaved = story.project;
    remove(story, 't2', 6);
    expect(reopened(unsaved, story.log).threads).toEqual(unsaved.threads.filter((t) => t.id === 't1'));
  });

  it('counts a question, any answer and No others as written, and a dataset alone as nothing', () => {
    const story = new Story().dataset().blank('t1', 2, null);
    const now = () => written(threadOf(story.project, 't1'));
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('a'), now: at(3) }));
    expect(now()).toBe(false);
    const blank = story.project;
    for (const change of [{ text: 'Q?' }, { focus: { column: 'educ' } }, { unit: 'person' }, { reading: 'causal' as const }]) {
      story.project = blank;
      story.set('t1', 4, change);
      expect(now()).toBe(true);
    }
    story.project = setCard(blank, { threadId: 't1', card: confirmCard(threadOf(blank, 't1')) });
    expect(now()).toBe(true);
  });
});
