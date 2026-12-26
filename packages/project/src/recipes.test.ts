import type { CleanBlock, Dataset, Estimand, Project, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, Story, wage1 } from './fixtures.test-util';
import { askOnAnotherDataset, changeClean, changeRecipe, changeTerms, editEstimand, recipeFixed, renameColumn, renameTerm, usedBy } from './index';

const educsq: TermRecipe = { id: 'sq', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
const educsqFemale: TermRecipe = { id: 'ix', name: 'educsq_female', kind: 'interaction', inputs: ['educsq', 'female'], params: {} };
const exper: TermRecipe = { id: 'ex', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
const groups: TermRecipe = {
  id: 'fm',
  name: 'female_married',
  kind: 'dummies',
  inputs: ['female', 'married'],
  params: {
    base: [0, 0],
    dummies: [
      { id: 'd1', name: 'marrmale', values: [0, 1] },
      { id: 'd2', name: 'singfem', values: [1, 0] },
      { id: 'd3', name: 'marrfem', values: [1, 1] },
    ],
  },
};
const page: Estimand = { text: 'Is the return to schooling higher for women?', outcome: { column: 'lwage' }, focus: { term: 'ix' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(2) } };

/** WAGE1 with educsq, educsq × female (the variable of interest) and expersq; estimated when asked. */
function story(estimated: boolean, terms: TermRecipe[] = [educsq, educsqFemale, exper], estimand: Estimand = page): Story {
  const s = new Story().dataset({ ...wage1, terms }).estimand('t1', 2);
  s.project = editEstimand(s.project, { threadId: 't1', estimand, now: at(0) }).project;
  return estimated ? s.run('t1', 'A', ['educsq_female', 'educsq', 'female'], 3) : s;
}
const termsOf = (project: Project) => project.datasets[0]?.terms ?? [];

describe('what a fixed estimand is built from is fixed too (5.4, criterion 5)', () => {
  it('after the first estimate the variable of interest and every recipe it is built from refuse a change', () => {
    const before = story(false).project;
    expect(recipeFixed(before, hash('a'), 'sq')).toBeNull();
    const after = story(true).project;
    expect(recipeFixed(after, hash('a'), 'ix')).toMatch(/Is the return to schooling higher for women\?/);
    expect(recipeFixed(after, hash('a'), 'sq')).toEqual(expect.stringMatching(/fixed/));
    expect(recipeFixed(after, hash('a'), 'ex')).toBeNull();
    const cube = { ...educsq, id: 'cu', name: 'educcu', params: { power: 3 as const } };
    expect(() => changeRecipe(after, { dataset: hash('a'), from: 'sq', recipe: cube })).toThrow(/fixed/);
  });

  it('reaches every recipe however deep: log(educsq × female) fixes educsq', () => {
    const logged: TermRecipe = { id: 'lg', name: 'log_educsq_female', kind: 'log', inputs: ['educsq_female'], params: { dropNonPositive: true } };
    const s = story(false, [educsq, educsqFemale, exper, logged], { ...page, focus: { term: 'lg' } });
    s.run('t1', 'A', ['log_educsq_female'], 3);
    expect(recipeFixed(s.project, hash('a'), 'ix')).toMatch(/fixed/);
    expect(recipeFixed(s.project, hash('a'), 'sq')).toMatch(/fixed/);
    expect(recipeFixed(s.project, hash('a'), 'ex')).toBeNull();
  });

  it('the outcome’s recipes are fixed the same way', () => {
    const logged: TermRecipe = { id: 'lw', name: 'log_wage', kind: 'log', inputs: ['wage'], params: { dropNonPositive: false } };
    const s = story(true, [educsq, educsqFemale, logged], { ...page, outcome: { term: 'lw' } });
    expect(recipeFixed(s.project, hash('a'), 'lw')).toMatch(/fixed/);
  });
});

describe('changeTerms keeps every recipe what it was', () => {
  it('refuses a recipe changed in place: a changed recipe is a new recipe (5.5)', () => {
    const { project } = story(false);
    const cubed = termsOf(project).map((r) => (r.id === 'sq' ? { ...educsq, params: { power: 3 as const } } : r));
    expect(() => changeTerms(project, { dataset: hash('a'), terms: cubed })).toThrow(/new recipe/);
    const other = termsOf(project).map((r): TermRecipe => (r.id === 'ex' ? { ...exper, inputs: ['tenure'] } : r));
    expect(() => changeTerms(project, { dataset: hash('a'), terms: other })).toThrow(/new recipe/);
  });

  it('lets a label, a note or a dummy’s name change, and the recipes built on it follow', () => {
    const { project } = story(true);
    const renamed = changeTerms(project, { dataset: hash('a'), terms: renameTerm(termsOf(project), { term: 'sq' }, 'educ2') });
    expect(termsOf(renamed).map((r) => [r.name, r.inputs])).toEqual([
      ['educ2', ['educ']],
      ['educsq_female', ['educ2', 'female']],
      ['expersq', ['exper']],
    ]);
    const noted = termsOf(project).map((r) => (r.id === 'sq' ? { ...r, note: 'years squared' } : r));
    expect(termsOf(changeTerms(project, { dataset: hash('a'), terms: noted }))[0]?.note).toBe('years squared');
  });

  it('refuses a name another variable has, a column’s as it is named now or another recipe’s', () => {
    const { project } = story(false);
    const add = (recipe: TermRecipe) => changeTerms(project, { dataset: hash('a'), terms: [...termsOf(project), recipe] });
    expect(() => add({ ...exper, id: 'e2', inputs: ['tenure'] })).toThrow('expersq');
    expect(() => add({ ...exper, id: 'e2', name: 'wage', inputs: ['tenure'] })).toThrow('wage');
    expect(() => add({ ...groups, params: { ...groups.params, dummies: [{ id: 'd1', name: 'educsq', values: [0, 1] }] } })).toThrow('educsq');
    const s = story(false);
    s.apply(renameColumn(s.project, { dataset: hash('a'), column: 'tenure', to: 'years', blockId: 'b1', pipelineHash: hash('e'), now: at(5) }));
    expect(() => changeTerms(s.project, { dataset: hash('a'), terms: [...termsOf(s.project), { ...exper, id: 'e2', name: 'years' }] })).toThrow('years');
    expect(termsOf(changeTerms(s.project, { dataset: hash('a'), terms: [...termsOf(s.project), { ...exper, id: 'e2', name: 'tenure' }] })).at(-1)?.name).toBe('tenure');
  });

  it('refuses to delete a recipe in use, saying which estimand, recipe or run uses it', () => {
    const { project } = story(false);
    const without = (id: string) => termsOf(project).filter((r) => r.id !== id);
    expect(() => changeTerms(project, { dataset: hash('a'), terms: without('sq') })).toThrow('educsq_female is built from it.');
    expect(() => changeTerms(project, { dataset: hash('a'), terms: without('ix') })).toThrow('The estimand “Is the return to schooling higher for women?” is about it.');
    expect(termsOf(changeTerms(project, { dataset: hash('a'), terms: without('ex') })).map((r) => r.id)).toEqual(['sq', 'ix']);
    const ran = new Story().dataset({ ...wage1, terms: [exper] }).estimand('t1', 2);
    // The run's recipe snapshot holds expersq.
    ran.project = { ...ran.project, recipes: { [hash('c')]: [exper] } };
    ran.run('t1', 'A', ['educ', 'expersq'], 3);
    expect(usedBy(ran.project, hash('a'), 'ex')).toBe('Run “educ, expersq” uses it.');
    expect(() => changeTerms(ran.project, { dataset: hash('a'), terms: [] })).toThrow('Run “educ, expersq” uses it.');
  });

  it('a dummies recipe an estimand points into can’t lose that dummy; changing it makes a new recipe and the estimand keeps its own', () => {
    const { project } = story(false, [groups], { ...page, focus: { term: 'fm', dummy: 'd3' } });
    const fewer = { ...groups, params: { ...groups.params, dummies: groups.params.dummies.filter((d) => d.id !== 'd3') } } as TermRecipe;
    expect(() => changeTerms(project, { dataset: hash('a'), terms: [fewer] })).toThrow(/new recipe/);
    expect(() => changeRecipe(project, { dataset: hash('a'), from: 'fm', recipe: { ...fewer, id: 'fm2' } })).toThrow('marrmale');
    const freed = { ...groups, params: { ...groups.params, dummies: [{ id: 'd1', name: 'marrmale_2', values: [0, 1] }, { id: 'd2', name: 'singfem_2', values: [1, 0] }] } } as TermRecipe;
    const changed = changeRecipe(project, { dataset: hash('a'), from: 'fm', recipe: { ...freed, id: 'fm2' } });
    expect(termsOf(changed).map((r) => r.id)).toEqual(['fm', 'fm2']);
    expect(changed.threads[0]?.estimand.focus).toEqual({ term: 'fm', dummy: 'd3' });
  });
});

describe('changeRecipe saves a changed recipe as a new one (5.5)', () => {
  it('adds the new recipe under its own id, and removes the old one only when nothing uses it', () => {
    const { project } = story(false);
    const tenure: TermRecipe = { id: 'te', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } };
    expect(termsOf(changeRecipe(project, { dataset: hash('a'), from: 'ex', recipe: tenure })).map((r) => r.id)).toEqual(['sq', 'ix', 'te']);
    const cube: TermRecipe = { ...educsq, id: 'cu', name: 'educcu', params: { power: 3 } };
    expect(termsOf(changeRecipe(project, { dataset: hash('a'), from: 'sq', recipe: cube })).map((r) => r.id)).toEqual(['sq', 'ix', 'ex', 'cu']);
    expect(() => changeRecipe(project, { dataset: hash('a'), from: 'ex', recipe: { ...tenure, id: 'ex' } })).toThrow(/new recipe/);
  });
});

describe('renaming a column', () => {
  it('is one change: the Rename block, never a sample change, and every recipe built on the column follows it', () => {
    const s = story(true);
    s.apply(renameColumn(s.project, { dataset: hash('a'), column: 'educ', to: 'schooling', blockId: 'b1', pipelineHash: hash('e'), now: at(5) }));
    const own = s.project.datasets[0];
    expect(own?.clean).toEqual([{ id: 'b1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }]);
    expect(own?.terms[0]?.inputs).toEqual(['schooling']);
    expect(s.log.filter((e) => e.type === 'sampleChange')).toEqual([]);
  });
});

describe('a Rename block a recipe relies on (criterion 5)', () => {
  const renamed = () => {
    const s = story(true);
    return s.apply(renameColumn(s.project, { dataset: hash('a'), column: 'educ', to: 'schooling', blockId: 'b1', pipelineHash: hash('e'), now: at(5) }));
  };
  const clean = (s: Story, blocks: CleanBlock[]) => s.apply(changeClean(s.project, { dataset: hash('a'), clean: blocks, pipelineHash: hash('f'), now: at(6) }));
  const block = (s: Story) => s.project.datasets[0]?.clean[0] as Extract<CleanBlock, { kind: 'rename' }>;
  const educsqInputs = (s: Story) => termsOf(s.project).find((r) => r.id === 'sq')?.inputs;

  it.each([
    ['switched off', (s: Story) => [{ ...block(s), enabled: false }], ['educ']],
    ['deleted', () => [], ['educ']],
    ['edited', (s: Story) => [{ ...block(s), params: { from: 'educ', to: 'years' } }], ['years']],
  ] as const)('%s: the recipe follows its column, and a later rename of another column to the old name leaves it meaning the same', (_, next, inputs) => {
    const s = renamed();
    clean(s, next(s));
    expect(educsqInputs(s)).toEqual(inputs);
    const before = s.project.datasets[0]?.clean ?? [];
    s.apply(renameColumn(s.project, { dataset: hash('a'), column: 'exper', to: 'schooling', blockId: 'b2', pipelineHash: hash('g'), now: at(7) }));
    expect(educsqInputs(s)).toEqual(inputs);
    expect(termsOf(s.project).find((r) => r.id === 'ex')?.inputs).toEqual(['schooling']);
    expect(s.project.datasets[0]?.clean).toHaveLength(before.length + 1);
  });

  it('refuses a pipeline that gives a column a built variable’s name, changing nothing', () => {
    const s = renamed();
    const taken: CleanBlock = { id: 'b2', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'educsq' } };
    expect(() => clean(s, [block(s), taken])).toThrow('Another variable is already called educsq');
  });
});

describe('Ask on another dataset matches recipes by what they make, never by id alone', () => {
  const cps = (terms: TermRecipe[]): Dataset => ({
    ...wage1,
    meta: { ...wage1.meta, name: 'cps.csv', hash: hash('d') },
    terms,
  });
  const ask = (target: TermRecipe[]) => {
    const s = story(false).dataset(cps(target), 4);
    let n = 0;
    return askOnAnotherDataset(s.project, {
      from: 't1',
      threadId: 't2',
      dataset: hash('d'),
      rename: {},
      now: at(5),
      newId: () => `new${String(++n)}`,
    }).project;
  };

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('finds a column named %s, and builds a term on it', (name) => {
    const columns = [...wage1.meta.columns, { name, kind: 'numeric' as const }];
    const square: TermRecipe = { id: 'sq', name: 'sq', kind: 'power', inputs: [name], params: { power: 2 } };
    const s = new Story().dataset({ ...wage1, meta: { ...wage1.meta, columns }, terms: [square] }).estimand('t1', 2).set('t1', 2, { outcome: { column: name }, focus: { term: 'sq' } });
    s.dataset({ ...cps([]), meta: { ...cps([]).meta, columns } }, 3);
    const { project } = askOnAnotherDataset(s.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(5), newId: () => 'new' });
    expect(project.threads[1]?.estimand).toMatchObject({ outcome: { column: name }, focus: { term: 'new' } });
  });

  it('uses the target’s recipe that makes the same thing', () => {
    const same = ask([educsq, { ...educsqFemale, id: 'theirs', name: 'sqf' }]);
    expect(same.threads[1]?.estimand.focus).toEqual({ term: 'theirs' });
    expect(same.datasets[1]?.terms).toHaveLength(2);
  });

  it('copies under a new id and a free name when the target’s recipe of that id or name makes something else', () => {
    const other: TermRecipe = { ...educsqFemale, inputs: ['educsq', 'married'] };
    const copied = ask([educsq, other]);
    expect(copied.threads[1]?.estimand.focus).toEqual({ term: 'new1' });
    expect(copied.datasets[1]?.terms.at(-1)).toEqual({ ...educsqFemale, id: 'new1', name: 'educsq_female_2' });
  });

  it('maps a dummy by its group, and frees each dummy name that is taken', () => {
    const s = new Story()
      .dataset({ ...wage1, terms: [groups] })
      .estimand('t1', 2)
      .dataset(cps([{ ...exper, name: 'marrfem' }]), 3);
    s.project = editEstimand(s.project, { threadId: 't1', estimand: { ...page, focus: { term: 'fm', dummy: 'd3' } }, now: at(0) }).project;
    const { project } = askOnAnotherDataset(s.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(5), newId: () => 'new' });
    const copy = project.datasets[1]?.terms.at(-1);
    expect(copy?.id).toBe('new');
    expect(copy?.kind === 'dummies' && copy.params.dummies.map((d) => d.name)).toEqual(['marrmale', 'singfem', 'marrfem_2']);
    expect(project.threads[1]?.estimand.focus).toEqual({ term: 'new', dummy: 'd3' });
  });
});
