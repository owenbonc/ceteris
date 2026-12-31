import { READING } from '@ceteris/contracts/reading.test-util';
import type { LogEntry, Project, RecentProject } from '@ceteris/contracts';
import { addDataset, askOnAnotherDataset, confirmCard, createProject, editEstimand, newEstimand, pickDataset, reach, removeEstimand, setCard } from '@ceteris/project';
import { describe, expect, test } from 'vitest';
import { FRESH_VIEW, blockPassed, foldedTo, keptOrder, library, projectTree, rowStep, searchResults, sidebarWidth, slideBy, toggled, visited } from './tree';

const time = (minute: number) => `2026-12-13T10:${String(minute).padStart(2, '0')}:00.000Z`;
const recent = (id: string, minute: number): RecentProject => ({ id, path: `/p/${id}.ctrs`, name: `Project ${id}`, openedAt: time(minute), createdAt: time(0), stage: 'datasets', datasets: [], estimands: [] });
const shown = { sort: 'recent', archived: [] } as const;
const at = '2026-12-13T10:00:00.000Z';
const hash = 'a'.repeat(64);
const meta = { name: 'wage1', format: 'sample' as const, rows: 526, hash, reading: READING, columns: ['lwage', 'educ', 'exper'].map((name) => ({ name, kind: 'numeric' as const })) };

describe('the projects list', () => {
  test('groups hold their projects, the rest sit under Projects most recent first, and a group keeps no project the list lacks', () => {
    const list = library([recent('b', 2), recent('a', 1), recent('c', 0)], [{ id: 'g', name: 'Dissertation', projects: ['a', 'gone'], archived: false }], null, shown);
    expect(list.groups[0]?.projects.map((p) => p.id)).toEqual(['a']);
    expect(list.loose.map((p) => p.id)).toEqual(['b', 'c']);
    expect(list.empty).toBe(false);
  });

  test('an unsaved open project shows in its group, or at the top of Projects, under its current name', () => {
    const open = { id: 'new', name: 'Returns to education', path: null, createdAt: time(3), stage: 'datasets' as const, datasets: [], estimands: [] };
    expect(library([recent('a', 1)], [], open, shown).loose.map((p) => [p.id, p.open])).toEqual([
      ['new', true],
      ['a', false],
    ]);
    const filed = library([recent('a', 1)], [{ id: 'g', name: 'Dissertation', projects: ['new'], archived: false }], open, shown);
    expect(filed.groups[0]?.projects).toEqual([{ ...open, open: true }]);
    expect(library([recent('a', 1)], [], { ...open, id: 'a' }, shown).loose[0]?.name).toBe('Returns to education');
  });

  test('a drop shows at once, before the groups are saved', () => {
    const groups = [{ id: 'g', name: 'Dissertation', projects: ['a'], archived: false }];
    expect(library([recent('a', 1)], groups, null, { ...shown, moved: { projectId: 'a', groupId: null } }).loose.map((p) => p.id)).toEqual(['a']);
    expect(library([recent('b', 1)], groups, null, { ...shown, moved: { projectId: 'b', groupId: 'g' } }).groups[0]?.projects.map((p) => p.id)).toEqual(['b']);
  });

  test('the first launch has nothing to list', () => {
    expect(library([], [], null, shown).empty).toBe(true);
  });

  test('sorts inside each group and in Projects by name, or by date created with the newest first', () => {
    const named = (id: string, name: string, opened: number, created: number): RecentProject => ({ ...recent(id, opened), name, createdAt: time(created) });
    const projects = [named('a', 'wages 10', 4, 2), named('b', 'Houses', 1, 3), named('c', 'wages 9', 3, 1), named('d', 'Crime', 2, 0), named('e', 'Assets', 0, 4)];
    const groups = [{ id: 'g', name: 'Dissertation', projects: ['d', 'e'], archived: false }];
    const order = (sort: 'recent' | 'name' | 'created') => {
      const list = library(projects, groups, null, { sort, archived: [] });
      return [list.groups[0]?.projects.map((p) => p.id), list.loose.map((p) => p.id)];
    };
    expect(order('recent')).toEqual([['d', 'e'], ['a', 'c', 'b']]);
    expect(order('name')).toEqual([['e', 'd'], ['b', 'c', 'a']]);
    expect(order('created')).toEqual([['e', 'd'], ['b', 'a', 'c']]);
  });

  test("Recent's order is worked out once: opening a project never moves it, and a project that appears later goes on top once", () => {
    const first = keptOrder(null, [recent('a', 1), recent('b', 3), recent('c', 2)]);
    expect(first).toEqual(['b', 'c', 'a']);
    // Opening a reorders main's list by openedAt; the kept order holds, and the same list back is the same order.
    const opened = [{ ...recent('a', 9) }, recent('b', 3), recent('c', 2)];
    expect(keptOrder(first, opened)).toBe(first);
    const open = { id: 'a', name: 'Project a', path: '/p/a.ctrs', createdAt: time(0), stage: 'datasets' as const, datasets: [], estimands: [] };
    expect(library(opened, [], open, { ...shown, order: first }).loose.map((p) => p.id)).toEqual(['b', 'c', 'a']);
    // A project made or imported in the session goes to the top; one forgotten leaves, and comes back on top if imported again.
    const made = keptOrder(first, [...opened, recent('d', 10)]);
    expect(made).toEqual(['d', 'b', 'c', 'a']);
    const forgotten = keptOrder(made, [recent('d', 10), recent('b', 3), recent('a', 9)]);
    expect(keptOrder(forgotten, [recent('d', 10), recent('b', 3), recent('a', 9), recent('c', 11)])).toEqual(['c', 'd', 'b', 'a']);
    // Before main has answered there is nothing to keep, and the other sorts ignore it.
    expect(keptOrder(null, null)).toBeNull();
    expect(library(opened, [], null, { sort: 'name', archived: [], order: ['c', 'b', 'a'] }).loose.map((p) => p.id)).toEqual(['a', 'b', 'c']);
  });

  test('leaves archived projects out of their group and of Projects', () => {
    const groups = [{ id: 'g', name: 'Dissertation', projects: ['a'], archived: false }];
    const list = library([recent('a', 2), recent('b', 1), recent('c', 0)], groups, null, { sort: 'recent', archived: ['a', 'c'] });
    expect(list.groups[0]?.projects).toEqual([]);
    expect(list.loose.map((p) => p.id)).toEqual(['b']);
  });
});

describe('a folded section shows only what the user is working in', () => {
  const groups = [
    { id: 'g', name: 'Dissertation', projects: ['a', 'b'], archived: false },
    { id: 'h', name: 'Coursework', projects: ['c'], archived: false },
  ];
  const projects = [recent('a', 4), recent('b', 3), recent('c', 2), recent('d', 1), recent('e', 0)];
  const open = (id: string) => ({ id, name: `Project ${id}`, path: `/p/${id}.ctrs`, createdAt: time(0), stage: 'datasets' as const, datasets: [], estimands: [] });
  const both = { groups: true, projects: true };
  /** Each section's rows: a group as its id, its projects and the number it holds. */
  const rows = (openId: string | null, folded: { groups: boolean; projects: boolean }) => {
    const list = foldedTo(library(projects, groups, openId === null ? null : open(openId), shown), folded);
    return { groups: list.groups.map((g) => [g.group.id, g.projects.map((p) => p.id), g.count]), loose: list.loose.map((p) => p.id) };
  };

  test('the open project in no group: it alone under Projects, nothing under Groups', () => {
    expect(rows('d', both)).toEqual({ groups: [], loose: ['d'] });
  });

  test('the open project in a group: its group with it alone, still counting all the group holds, and nothing under Projects', () => {
    expect(rows('b', both)).toEqual({ groups: [['g', ['b'], 2]], loose: [] });
  });

  test('no project open: nothing under either heading', () => {
    expect(rows(null, both)).toEqual({ groups: [], loose: [] });
  });

  test('a section left open lists everything, whatever the other one does', () => {
    expect(rows('b', { groups: true, projects: false })).toEqual({ groups: [['g', ['b'], 2]], loose: ['d', 'e'] });
    expect(rows('d', { groups: false, projects: true })).toEqual({ groups: [['g', ['a', 'b'], 2], ['h', ['c'], 1]], loose: ['d'] });
    expect(rows('d', { groups: false, projects: false })).toEqual({ groups: [['g', ['a', 'b'], 2], ['h', ['c'], 1]], loose: ['d', 'e'] });
  });

  test('opening another project swaps the one shown', () => {
    expect(rows('c', both)).toEqual({ groups: [['h', ['c'], 1]], loose: [] });
    expect(rows('e', both)).toEqual({ groups: [], loose: ['e'] });
  });

  test('an open project with no file shows like any other, listed or not yet', () => {
    const fileless = [...projects.slice(0, 4), { ...recent('e', 0), path: null }];
    const shownFolded = (openId: string) => foldedTo(library(fileless, groups, { ...open(openId), path: null }, shown), both).loose.map((p) => [p.id, p.open]);
    expect(shownFolded('e')).toEqual([['e', true]]);
    expect(shownFolded('new')).toEqual([['new', true]]);
  });
});

describe("the open project's tree", () => {
  /** No others on every estimand's page (5.4). */
  const confirm = (p: Project) => p.threads.reduce((q, t) => setCard(q, { threadId: t.id, card: confirmCard(t) }), p);
  const added = addDataset(createProject({ id: 'p', name: 'WAGE1', track: 'data-first', now: at }), { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });

  test('a dataset shows only the steps reached, in order, and marks the one the user is in', () => {
    const project = reach(reach(added.project, { dataset: hash, step: 'summary' }), { dataset: hash, step: 'data' });
    const tree = projectTree(project, added.entries, { screen: 'dataset', dataset: hash, step: 'data' });
    expect(tree.datasets).toEqual([{ hash, name: 'WAGE1', steps: ['data', 'summary'], here: true }]);
    expect(tree.inEstimands).toBe(false);
  });

  test("a new estimand shows its question before Model; its steps start at its page, Estimand", () => {
    const created = newEstimand(added.project, { threadId: 't', text: 'Does schooling raise wages?', dataset: hash, now: at });
    const route = { screen: 'estimand', threadId: 't', step: 'estimand' } as const;
    expect(projectTree(created.project, [...added.entries, ...created.entries], route).estimands[0]).toMatchObject({ writing: false, steps: ['estimand'], here: true, dataset: 'WAGE1' });
    const filled = editEstimand(created.project, {
      threadId: 't',
      estimand: { text: 'Does schooling raise wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: 'causal', expected: { sign: '+', at } },
      now: at,
    }).project;
    const moved = reach(confirm(filled), { threadId: 't', step: 'model' });
    expect(projectTree(moved, [...added.entries, ...created.entries], route).estimands[0]).toMatchObject({ writing: false, steps: ['estimand', 'model'], exploratory: null });
  });

  test('Model leaves the sidebar while the page is not complete, as after another variable of interest (5.4)', () => {
    const created = newEstimand(added.project, { threadId: 't', text: 'Q?', dataset: hash, now: at });
    const page = { text: 'Q?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: 'causal' as const, expected: { sign: '+' as const, at } };
    const filled = editEstimand(created.project, { threadId: 't', estimand: page, now: at }).project;
    const moved = reach(confirm(filled), { threadId: 't', step: 'model' });
    const route = { screen: 'estimand', threadId: 't', step: 'estimand' } as const;
    const blank = editEstimand(moved, { threadId: 't', estimand: { ...page, text: '' }, now: at }).project;
    expect(projectTree(blank, created.entries, route).estimands[0]).toMatchObject({ writing: false, question: 'No question yet', steps: ['estimand', 'model'] });
    const refocused = editEstimand(moved, { threadId: 't', estimand: { ...page, focus: { column: 'exper' } }, now: at }).project;
    expect(projectTree(refocused, created.entries, route).estimands[0]?.steps).toEqual(['estimand']);
  });

  test("on the question-first track, the first estimand's row shows its question before and after loading data", () => {
    const asked = newEstimand(createProject({ id: 'q', name: 'Q', track: 'question-first', now: at }), { threadId: 't', text: 'Q?', dataset: null, now: at });
    const route = { screen: 'start', groupId: null } as const;
    expect(projectTree(asked.project, asked.entries, route).estimands[0]?.writing).toBe(false);
    const loaded = addDataset(asked.project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });
    const picked = pickDataset(loaded.project, { threadId: 't', dataset: hash, now: at });
    expect(projectTree(picked.project, [...asked.entries, ...loaded.entries, ...picked.entries], route).estimands[0]?.writing).toBe(false);
  });

  test('on the question-first track, a new estimand is still being written once the first is removed (5.4)', () => {
    const asked = newEstimand(createProject({ id: 'q', name: 'Q', track: 'question-first', now: at }), { threadId: 't', text: 'Q?', dataset: null, now: at });
    const loaded = addDataset(asked.project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });
    const second = newEstimand(loaded.project, { threadId: 't2', text: '', dataset: hash, now: at });
    const log = [...asked.entries, ...loaded.entries, ...second.entries];
    const removed = removeEstimand(second.project, { threadId: 't', now: at, log });
    expect(projectTree(removed.project, [...log, ...removed.entries], { screen: 'start', groupId: null }).estimands).toMatchObject([{ id: 't2', writing: true, remove: 'now' }]);
  });

  test('an estimand started after a look on its dataset carries the compass and says why', () => {
    const first = newEstimand(added.project, { threadId: 't1', text: 'Does schooling raise wages?', dataset: hash, now: at });
    const look: LogEntry = { type: 'look', at, runId: 'r', threadId: 't1' };
    const second = newEstimand(first.project, { threadId: 't2', text: 'Is it higher for women?', dataset: hash, now: at });
    const tree = projectTree(second.project, [...added.entries, ...first.entries, look, ...second.entries], { screen: 'start', groupId: null });
    expect(tree.estimands[1]?.exploratory).toBe('Exploratory: set after seeing the result of “Does schooling raise wages?”');
  });
});

test('a copy onto data sharing its source’s rows says the share of the data it was asked on', () => {
  const project = createProject({ id: 'c', name: 'C', track: 'data-first', now: at });
  const wage1 = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });
  const second = { meta: { ...meta, name: 'wage2', hash: 'b'.repeat(64) }, clean: [], terms: [], overlap: [{ with: hash, share: 0.94, reverse: 0.9 }], recipeHistory: [], panel: null };
  const wage2 = addDataset(wage1.project, { dataset: second, now: at });
  const first = newEstimand(wage2.project, { threadId: 't1', text: 'Does schooling raise wages?', dataset: hash, now: at });
  const copy = askOnAnotherDataset(first.project, { from: 't1', threadId: 't2', dataset: second.meta.hash, rename: {}, now: at, newId: () => 'copied' });
  const tree = projectTree(copy.project, [wage1, wage2, first, copy].flatMap((c) => c.entries), { screen: 'start', groupId: null });
  expect(tree.estimands[1]?.exploratory).toBe('Exploratory: copied from “Does schooling raise wages?” and asked on data that shares 94% of its rows with the data it came from');
});

describe("the open project's folds and each entry's last step", () => {
  const data = { screen: 'dataset', dataset: hash, step: 'clean' } as const;
  const model = { screen: 'estimand', threadId: 't', step: 'model' } as const;

  test('a project starts with both sections open and no entry unfolded', () => {
    expect(FRESH_VIEW).toEqual({ open: ['datasets', 'estimands'], last: {} });
  });

  test('going to a step unfolds its section and its entry and records the step, and folds nothing', () => {
    const folded = toggled(toggled(FRESH_VIEW, 'datasets'), 'u');
    expect(folded.open).toEqual(['estimands', 'u']);
    const there = visited(folded, data);
    expect(there).toEqual({ open: ['estimands', 'u', 'datasets', hash], last: { [hash]: 'clean' } });
    const then = visited(there, model);
    expect(then).toEqual({ open: ['estimands', 'u', 'datasets', hash, 't'], last: { [hash]: 'clean', t: 'model' } });
  });

  test('going where the view already is gives the same view back, so nothing is saved again; Start and Settings change nothing', () => {
    const there = visited(FRESH_VIEW, data);
    expect(visited(there, data)).toBe(there);
    expect(visited(there, { screen: 'start', groupId: null })).toBe(there);
    expect(visited(there, { screen: 'settings', page: 'general' })).toBe(there);
  });

  test('only a toggle folds, and toggling twice is where it started', () => {
    const there = visited(FRESH_VIEW, model);
    expect(toggled(there, 't').open).toEqual(['datasets', 'estimands']);
    expect(toggled(toggled(there, 't'), 't').open).toEqual(there.open);
  });

  test("a row opens its entry's last step while that step is still listed, else its first", () => {
    expect(rowStep(['estimand', 'model', 'check'], 'check', 'estimand')).toBe('check');
    // Unlocking took Result away, or the page is no longer complete: the step the row can still open.
    expect(rowStep(['estimand', 'model', 'check'], 'result', 'estimand')).toBe('estimand');
    expect(rowStep(['estimand'], 'check', 'estimand')).toBe('estimand');
    expect(rowStep(['data', 'clean'], undefined, 'data')).toBe('data');
    expect(rowStep([], undefined, 'data')).toBe('data');
  });
});

describe("the sidebar's width", () => {
  test('stays between 220 and 420 points, in whole points', () => {
    expect([sidebarWidth(100), sidebarWidth(220), sidebarWidth(300.6), sidebarWidth(420), sidebarWidth(900)]).toEqual([220, 220, 301, 420, 420]);
  });
});

describe('the two sections swap as blocks', () => {
  // Groups from 0 to 100, a 20-point gap, Projects from 120 to 180.
  const groups = { top: 0, bottom: 100 };
  const projects = { top: 120, bottom: 180 };

  test('a block dragged down passes the other once its lower edge is past the other’s middle, and up once its upper edge is', () => {
    expect(blockPassed(groups, projects, 49)).toBe(false);
    expect(blockPassed(groups, projects, 51)).toBe(true);
    expect(blockPassed(projects, groups, -69)).toBe(false);
    expect(blockPassed(projects, groups, -71)).toBe(true);
    // Dragged the other way, it never passes.
    expect(blockPassed(groups, projects, -300)).toBe(false);
    expect(blockPassed(projects, groups, 300)).toBe(false);
  });

  test('once passed, the other slides into the place the dragged block left', () => {
    // Projects moves up to where Groups' top was.
    expect(slideBy(groups, projects)).toBe(-120);
    // Groups moves down so its bottom sits where Projects' bottom was.
    expect(slideBy(projects, groups)).toBe(80);
  });
});

describe('Search', () => {
  const wages: RecentProject = {
    ...recent('w', 5),
    name: 'Returns to education',
    datasets: [{ hash, name: 'WAGE1' }],
    estimands: [{ id: 't1', question: 'What is the effect of education on wages?' }],
  };
  const houses: RecentProject = { ...recent('h', 9), name: 'House prices', datasets: [{ hash: 'b'.repeat(64), name: 'HPRICE1' }], estimands: [] };
  const groups = [
    { id: 'g', name: 'Dissertation', projects: ['w'], archived: false },
    { id: 'e', name: 'Empty', projects: [], archived: false },
  ];
  const found = (tab: Parameters<typeof searchResults>[4], query: string, open: Parameters<typeof searchResults>[2] = null, archived: string[] = [], all = groups) =>
    searchResults([houses, wages], all, open, archived, tab, query).map((r) => [r.kind, r.name, ...('group' in r && r.group !== null ? [r.group] : [])]);

  test('an empty query lists everything in the tab, most recent first, a group beside its most recent project', () => {
    expect(found('all', '')).toEqual([
      ['project', 'House prices'],
      ['dataset', 'HPRICE1'],
      ['project', 'Returns to education'],
      ['estimand', 'What is the effect of education on wages?'],
      ['dataset', 'WAGE1'],
      ['group', 'Dissertation'],
      ['group', 'Empty'],
    ]);
    expect(found('project', '')).toEqual([
      ['project', 'House prices'],
      ['project', 'Returns to education'],
    ]);
  });

  test('matches a plain substring in any case: projects and groups by name, estimands by question, datasets by name', () => {
    expect(found('all', 'EDUC')).toEqual([
      ['project', 'Returns to education'],
      ['estimand', 'What is the effect of education on wages?'],
    ]);
    expect(found('dataset', 'wage')).toEqual([['dataset', 'WAGE1']]);
    expect(found('estimand', 'wage1')).toEqual([]);
    expect(found('group', 'diss')).toEqual([['group', 'Dissertation']]);
  });

  test('the open project comes first, as it is now, even before its first save', () => {
    const open = { id: 'new', name: 'Class size', path: null, createdAt: time(9), stage: 'datasets' as const, datasets: [], estimands: [{ id: 't9', question: 'Do smaller classes help?' }] };
    expect(found('all', 'class', open)).toEqual([
      ['project', 'Class size'],
      ['estimand', 'Do smaller classes help?'],
    ]);
    expect(found('project', '', { ...open, id: 'w', name: 'Wages renamed' })).toEqual([
      ['project', 'Wages renamed'],
      ['project', 'House prices'],
    ]);
  });

  test('an archived project, its estimands and its datasets show only under Archived, by name', () => {
    expect(found('all', '', null, ['w'])).toEqual([
      ['project', 'House prices'],
      ['dataset', 'HPRICE1'],
      ['group', 'Dissertation'],
      ['group', 'Empty'],
    ]);
    expect(found('archived', '', null, ['w'])).toEqual([['archived', 'Returns to education', 'Dissertation']]);
    expect(found('archived', 'house', null, ['w'])).toEqual([]);
    expect(found('archived', 'wages', null, ['w'])).toEqual([]);
  });

  test('an archived group leaves every tab but Archived, where it is listed first and its projects carry its name', () => {
    const archivedGroups = groups.map((g) => ({ ...g, archived: true }));
    expect(found('group', '', null, ['w'], archivedGroups)).toEqual([]);
    expect(found('archived', '', null, ['w'], archivedGroups)).toEqual([
      ['archivedGroup', 'Dissertation'],
      ['archivedGroup', 'Empty'],
      ['archived', 'Returns to education', 'Dissertation'],
    ]);
    expect(found('archived', 'emp', null, ['w'], archivedGroups)).toEqual([['archivedGroup', 'Empty']]);
    // A project restored on its own brought its group back: the others stay archived, under the group's name.
    expect(found('archived', '', null, ['w'])).toEqual([['archived', 'Returns to education', 'Dissertation']]);
  });
});
