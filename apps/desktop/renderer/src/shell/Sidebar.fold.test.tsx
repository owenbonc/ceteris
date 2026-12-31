// @vitest-environment jsdom
// The sidebar's two sections fold alike, and a folded one shows only what the user is working in (4.1). Inside the open
// project nothing folds by itself, and a dataset's or estimand's row opens the step last open in it.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { LogEntry, Project, ProjectGroup, RecentProject } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, newEstimand, reach, setCard } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Session } from '../state';
import { focusedMenu } from '../ui/menu.testing';
import { expectIconButtonsTipped } from '../ui/tips.testing';

const open = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock('../state', async (original) => ({ ...(await original<typeof import('../state')>()), useSession: () => open.session }));

const { actions, useRoute } = await import('../state');
const { TipProvider } = await import('../ui/buttons');
const { Sidebar } = await import('./Sidebar');

const project = (id: string, name: string, daysAgo: number): RecentProject => ({
  id,
  path: `/p/${id}.ctrs`,
  name,
  openedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  createdAt: '2026-12-01T09:00:00.000Z',
  stage: 'datasets',
  datasets: [],
  estimands: [],
});
const wages = project('w', 'Returns to education', 0);
const crime = project('c', 'Crime and police', 1);
const houses = project('h', 'House prices', 2);
const rents = project('r', 'Rents', 3);
const groups: ProjectGroup[] = [
  { id: 'g', name: 'Dissertation', projects: ['h', 'r'], archived: false },
  { id: 'k', name: 'Coursework', projects: [], archived: false },
];
const unfolded = { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } } as const;

const invoke = vi.fn((channel: string, _input?: unknown) => Promise.resolve(answers[channel]));
const answers: Record<string, unknown> = {
  'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
  'sidebar:get': unfolded,
  'project:recent': [wages, crime, houses, rents],
  'project:archived': [],
  'groups:list': groups,
  'project:recoverable': [],
};
const menuListeners: ((command: unknown) => void)[] = [];

const show = () =>
  render(
    <TipProvider>
      <Sidebar />
    </TipProvider>,
  );
/** Opens the project with this id, as the store would hold it. */
const working = (recent: RecentProject | null) => {
  open.session = recent && { project: createProject({ id: recent.id, name: recent.name, track: 'data-first', now: recent.createdAt }), path: recent.path, log: [], warnings: [] };
};

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ceteris', {
    invoke,
    on: (event: string, listener: (command: unknown) => void) => {
      if (event !== 'app:menu') return () => undefined;
      menuListeners.push(listener);
      return () => menuListeners.splice(menuListeners.indexOf(listener), 1);
    },
  });
  working(null);
  show();
  await act(() => Promise.resolve());
});

afterEach(async () => {
  cleanup();
  await act(() => actions.setSidebarLayout(unfolded));
  invoke.mockClear();
});

const heading = (name: 'Groups' | 'Projects') => screen.getByRole('button', { name });
const expanded = (name: 'Groups' | 'Projects') => heading(name).getAttribute('aria-expanded');
/** The project and group rows under a section's heading, top to bottom. */
const under = (section: 'groups' | 'projects') => [...document.querySelectorAll(`[data-section="${section}"] :is(.sess, .gh) .nm`)].map((row) => row.textContent);
const saved = () => invoke.mock.calls.filter(([channel]) => channel === 'sidebar:set').at(-1)?.[1];

test('the Projects heading folds and unfolds as the Groups heading does, by click and from the keyboard', async () => {
  const user = userEvent.setup();
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['true', 'true']);
  expect(heading('Projects').querySelector('.tw')).not.toBeNull();
  expect(heading('Projects').innerHTML.replace('Projects', 'Groups')).toBe(heading('Groups').innerHTML);

  await user.click(heading('Projects'));
  expect(expanded('Projects')).toBe('false');
  expect(under('projects')).toEqual([]);
  expect(expanded('Groups')).toBe('true');

  heading('Projects').focus();
  await user.keyboard('{Enter}');
  expect(expanded('Projects')).toBe('true');
  expect(under('projects')).toEqual(['Returns to education', 'Crime and police']);
  await user.keyboard(' ');
  expect(expanded('Projects')).toBe('false');

  heading('Groups').focus();
  await user.keyboard('{Enter}');
  expect(expanded('Groups')).toBe('false');
  expect(under('groups')).toEqual([]);
});

test('each fold is saved with the layout and is still there when the sidebar mounts again', async () => {
  const user = userEvent.setup();
  await user.click(heading('Projects'));
  await waitFor(() => { expect(saved()).toEqual({ ...unfolded, folded: { groups: false, projects: true } }); });
  await user.click(heading('Groups'));
  await waitFor(() => { expect(saved()).toEqual({ ...unfolded, folded: { groups: true, projects: true } }); });

  cleanup();
  show();
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['false', 'false']);
});

test('folded, Projects shows only the open project when it is in no group, with its own rows, and Groups shows nothing', async () => {
  const user = userEvent.setup();
  await user.click(heading('Projects'));
  await user.click(heading('Groups'));
  cleanup();
  working(wages);
  show();
  expect(under('projects')).toEqual(['Returns to education']);
  expect(under('groups')).toEqual([]);
  expect(within(document.querySelector('[data-section="projects"]') ?? document.body).getByRole('button', { name: 'Datasets' })).toBeTruthy();
});

test('folded, Groups shows the open project’s group with that project alone, and opening another swaps the one shown', async () => {
  const user = userEvent.setup();
  await user.click(heading('Projects'));
  await user.click(heading('Groups'));
  cleanup();
  working(rents);
  const view = show();
  expect(under('groups')).toEqual(['Dissertation', 'Rents']);
  expect(under('projects')).toEqual([]);

  working(crime);
  view.rerender(
    <TipProvider>
      <Sidebar />
    </TipProvider>,
  );
  expect(under('groups')).toEqual([]);
  expect(under('projects')).toEqual(['Crime and police']);
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['false', 'false']);
});

test('a folded section’s plus and menus still work: the plus unfolds Groups to name a group, and a row keeps its menu', async () => {
  const user = userEvent.setup();
  await user.click(heading('Projects'));
  await user.click(heading('Groups'));
  cleanup();
  working(rents);
  show();

  await user.click(screen.getByRole('button', { name: 'Rents: project menu' }));
  expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  fireEvent.contextMenu(heading('Projects'));
  await focusedMenu('Sidebar menu');
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  await user.click(screen.getByRole('button', { name: 'New group' }));
  await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name the new group' })); });
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['true', 'false']);
  // Recent's order holds: opening Rents never moved it above House prices.
  expect(under('groups')).toEqual(['Dissertation', 'House prices', 'Rents', 'Coursework']);
});

test('Collapse all and Expand all act on the groups and leave each section’s fold as it is', async () => {
  const user = userEvent.setup();
  const fromMenu = (command: string) => { act(() => { for (const listener of menuListeners) listener({ command }); }); };
  await user.click(heading('Groups'));
  fromMenu('expandAll');
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['false', 'true']);
  fromMenu('collapseAll');
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['false', 'true']);

  await user.click(heading('Groups'));
  await user.click(heading('Projects'));
  fromMenu('expandAll');
  expect([expanded('Groups'), expanded('Projects')]).toEqual(['true', 'false']);
  expect(under('groups')).toEqual(['Dissertation', 'House prices', 'Rents', 'Coursework']);
});

test('a folded heading still moves its section with Alt and an arrow', async () => {
  const user = userEvent.setup();
  await user.click(heading('Projects'));
  heading('Projects').focus();
  await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
  await waitFor(() => { expect(saved()).toEqual({ first: 'projects', sort: 'recent', folded: { groups: false, projects: true } }); });
  expect(expanded('Projects')).toBe('false');
});

describe("the open project's tree", () => {
  const at = '2026-12-13T10:00:00.000Z';
  const hash = 'a'.repeat(64);
  const page = { text: 'Does schooling raise wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: 'causal' as const, expected: { sign: '+' as const, at } };
  /** WAGE1 at Clean, and an estimand on it at Check. */
  const seeded = (): Project => {
    const loaded = addDataset(createProject({ id: 'w', name: 'Returns to education', track: 'data-first', now: at }), { dataset: { meta: { name: 'WAGE1', format: 'sample', rows: 526, hash, reading: READING, columns: ['lwage', 'educ', 'exper'].map((name) => ({ name, kind: 'numeric' as const })) }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });
    const asked = newEstimand(reach(loaded.project, { dataset: hash, step: 'clean' }), { threadId: 't', text: page.text, dataset: hash, now: at });
    const filled = editEstimand(asked.project, { threadId: 't', estimand: page, now: at }).project;
    const confirmed = filled.threads.reduce((p, t) => setCard(p, { threadId: t.id, card: confirmCard(t) }), filled);
    return reach(reach(confirmed, { threadId: 't', step: 'model' }), { threadId: 't', step: 'check' });
  };
  let where: ReturnType<typeof useRoute> | null = null;
  function Where() {
    where = useRoute();
    return null;
  }
  const mount = (project: Project, log: LogEntry[] = []) => {
    open.session = { project, path: wages.path, log, warnings: [] };
    cleanup();
    return render(
      <TipProvider>
        <Sidebar />
        <Where />
      </TipProvider>,
    );
  };
  const row = (name: string | RegExp) => screen.getByRole('button', { name });
  /** An entry's arrow, the control that folds it and says whether it is open. */
  const arrow = (name: string) => screen.getByRole('button', { name: `Steps of ${name}` });
  const stepsUnder = (name: string | RegExp) => [...(row(name).closest('.ent')?.querySelectorAll('.steps > .nav') ?? [])].map((b) => b.textContent);
  const views = () => (invoke.mock.calls.filter(([channel]) => channel === 'settings:set').at(-1)?.[1] as { projectViews: Record<string, unknown> } | undefined)?.projectViews;

  afterEach(() => {
    act(() => { actions.navigate({ screen: 'start', groupId: null }); });
  });

  test('both sections start open; going to a dataset keeps the estimand unfolded; each row opens its last step', async () => {
    const user = userEvent.setup();
    mount(seeded());
    act(() => { actions.navigate({ screen: 'estimand', threadId: 't', step: 'check' }); });
    expect(row('Datasets').getAttribute('aria-expanded')).toBe('true');
    expect(row('Estimands').getAttribute('aria-expanded')).toBe('true');
    expect(stepsUnder(/^Does schooling/)).toEqual(['Estimand', 'Model', 'Check']);
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('false');

    // First time in, the dataset's row opens Data; nothing the user had open folds.
    await user.click(row('WAGE1'));
    expect(where).toEqual({ screen: 'dataset', dataset: hash, step: 'data' });
    expect(arrow(page.text).getAttribute('aria-expanded')).toBe('true');
    expect(stepsUnder('WAGE1')).toEqual(['Data', 'Clean']);
    await user.click(screen.getByRole('button', { name: 'Clean' }));

    await user.click(row(/^Does schooling/));
    expect(where).toEqual({ screen: 'estimand', threadId: 't', step: 'check' });
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('true');
    await user.click(row('WAGE1'));
    expect(where).toEqual({ screen: 'dataset', dataset: hash, step: 'clean' });
    await waitFor(() => { expect(views()?.w).toEqual({ open: ['datasets', 'estimands', 't', hash], last: { t: 'check', [hash]: 'clean' } }); });
  });

  test("only the user folds: a row clicked while in it folds its steps, and the folds and last steps come back with the project", async () => {
    const user = userEvent.setup();
    mount(seeded());
    act(() => { actions.navigate({ screen: 'dataset', dataset: hash, step: 'clean' }); });
    await user.click(row('WAGE1'));
    expect(where).toEqual({ screen: 'dataset', dataset: hash, step: 'clean' });
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('false');
    await user.click(row('Estimands'));
    expect(screen.queryByRole('button', { name: /^Does schooling/ })).toBeNull();

    // Closed and opened again: as the user left it.
    open.session = null;
    mount(seeded());
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('false');
    expect(row('Estimands').getAttribute('aria-expanded')).toBe('false');
    await user.click(row('Estimands'));
    await user.click(row(/^Does schooling/));
    expect(where).toEqual({ screen: 'estimand', threadId: 't', step: 'check' });
  });

  test('an entry’s arrow folds and unfolds it, current or not, and never navigates; its name opens it', async () => {
    const user = userEvent.setup();
    mount(seeded());
    act(() => { actions.navigate({ screen: 'estimand', threadId: 't', step: 'model' }); });
    const here = { screen: 'estimand', threadId: 't', step: 'model' };
    expect(arrow(page.text).getAttribute('aria-expanded')).toBe('true');

    await user.click(arrow(page.text));
    expect(where).toEqual(here);
    expect(arrow(page.text).getAttribute('aria-expanded')).toBe('false');
    expect(stepsUnder(/^Does schooling/)).toEqual([]);

    await user.click(arrow('WAGE1'));
    expect(where).toEqual(here);
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('true');
    expect(stepsUnder('WAGE1')).toEqual(['Data', 'Clean']);
    await user.click(arrow('WAGE1'));
    expect(where).toEqual(here);
    expect(stepsUnder('WAGE1')).toEqual([]);
    await waitFor(() => { expect((views()?.w as { open: string[] } | undefined)?.open).toEqual(['datasets', 'estimands']); });

    // Its last step, kept from the tests above.
    await user.click(row('WAGE1'));
    expect(where).toEqual({ screen: 'dataset', dataset: hash, step: 'clean' });
  });

  test('an entry’s arrow is reached from the keyboard after its row, and Enter and Space fold it', async () => {
    const user = userEvent.setup();
    mount(seeded());
    act(() => { actions.navigate({ screen: 'estimand', threadId: 't', step: 'model' }); });
    row('WAGE1').focus();
    await user.tab();
    expect(document.activeElement).toBe(arrow('WAGE1'));
    const before = arrow('WAGE1').getAttribute('aria-expanded');
    await user.keyboard('{Enter}');
    expect(arrow('WAGE1').getAttribute('aria-expanded')).not.toBe(before);
    await user.keyboard(' ');
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe(before);
    row(/^Does schooling/).focus();
    await user.tab();
    expect(document.activeElement).toBe(arrow(page.text));
    expect(where).toEqual({ screen: 'estimand', threadId: 't', step: 'model' });
  });

  test('every icon-only control in the sidebar and its rail has an accessible name and a tooltip in the same words (section 10)', async () => {
    mount(seeded());
    act(() => { actions.navigate({ screen: 'estimand', threadId: 't', step: 'model' }); });
    const names = await expectIconButtonsTipped(screen.getByRole('complementary', { name: 'Sidebar' }));
    expect(names).toEqual(expect.arrayContaining(['Collapse sidebar', 'Steps of WAGE1', `Steps of ${page.text}`]));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(await expectIconButtonsTipped(await screen.findByRole('complementary', { name: 'Sidebar, collapsed' }))).toEqual(['Expand sidebar', 'New project', 'Import project', 'Search', 'Settings']);
  });

  test('a project opened for the first time unfolds where it lands', () => {
    act(() => { actions.navigate({ screen: 'estimand', threadId: 't', step: 'model' }); });
    mount({ ...seeded(), id: 'fresh' });
    expect(arrow(page.text).getAttribute('aria-expanded')).toBe('true');
    expect(arrow('WAGE1').getAttribute('aria-expanded')).toBe('false');
  });

  /** What an entry's row shows, its folding arrow aside. */
  const rowText = (name: string | RegExp) => row(name).closest('.erow')?.textContent;

  test('an estimand names its dataset under its question only when the project has two or more datasets', () => {
    mount(seeded());
    expect(rowText(/^Does schooling/)).toBe(page.text);
    const wage2 = { meta: { name: 'WAGE2', format: 'sample' as const, rows: 935, hash: 'b'.repeat(64), reading: READING, columns: [] }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null };
    mount(addDataset(seeded(), { dataset: wage2, now: at }).project);
    expect(rowText(/^Does schooling/)).toBe(`${page.text}WAGE1`);
  });

  test('an exploratory estimand keeps its compass in its accessible name, and adds no line with one dataset', () => {
    // Started after a look at another estimand's result on the same data (5.4).
    const log: LogEntry[] = [
      { type: 'estimandCreated', at, threadId: 'x', dataset: hash },
      { type: 'look', at, runId: 'A', threadId: 'x' },
      { type: 'estimandCreated', at, threadId: 't', dataset: hash },
    ];
    mount(seeded(), log);
    expect(row(/^Does schooling/).getAttribute('aria-label')).toMatch(/^Does schooling raise wages\? On WAGE1\. Exploratory: /);
    expect(rowText(/^Does schooling/)).toBe(page.text);
  });

  test('group and dataset rows carry no icon of their own, while the Datasets and Estimands headings keep theirs', async () => {
    mount(seeded());
    await act(() => Promise.resolve());
    const own = (el: Element | null | undefined) => [...(el?.querySelectorAll('svg') ?? [])].filter((svg) => !svg.classList.contains('tw'));
    expect(own(screen.getByRole('button', { name: 'Dissertation' }))).toEqual([]);
    expect(own(row('WAGE1').closest('.erow'))).toEqual([]);
    expect(own(row('Datasets'))).toHaveLength(1);
    expect(own(row('Estimands'))).toHaveLength(1);
  });

  test('the open project’s menu offers Remove from the list, which says it closes it (4.1)', async () => {
    const user = userEvent.setup();
    const forget = vi.spyOn(actions, 'forgetProject').mockResolvedValue();
    mount(seeded());
    await user.click(row('Returns to education: project menu'));
    await user.click(await screen.findByRole('menuitem', { name: /^Remove from the list\s*Closes it; keeps the project file/ }));
    expect(forget.mock.calls).toEqual([['w']]);
  });

  test('Delete goes at once on a blank estimand and asks first on a written one, all from the keyboard, and focus stays in the tree (5.4)', async () => {
    const user = userEvent.setup();
    const remove = vi.spyOn(actions, 'removeEstimand').mockResolvedValue();
    mount(newEstimand(seeded(), { threadId: 'blank', text: '', dataset: hash, now: at }).project);
    act(() => { row('New estimand, being written').focus(); });
    await user.keyboard('{Shift>}{F10}{/Shift}');
    expect(within(await focusedMenu('Estimand menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Delete']);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(remove.mock.calls).toEqual([['blank']]);
    await waitFor(() => { expect(document.activeElement).toBe(row('Estimands')); });
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Estimand deleted.');

    for (const [answer, calls] of [['Cancel', 1], ['Delete', 2]] as const) {
      await user.click(row(`Menu of ${page.text}`));
      await user.click(await screen.findByRole('menuitem', { name: /^Delete/ }));
      const dialog = within(await screen.findByRole('alertdialog', { name: 'Delete this estimand?' }));
      expect(dialog.getByText(/^“Does schooling raise wages\?” and everything written for it leave the project/)).toBeTruthy();
      await user.click(dialog.getByRole('button', { name: answer }));
      await waitFor(() => { expect(screen.queryByRole('alertdialog')).toBeNull(); });
      expect(remove).toHaveBeenCalledTimes(calls);
    }
    expect(remove).toHaveBeenLastCalledWith('t');
    await waitFor(() => { expect(document.activeElement).toBe(row('Estimands')); });
  });

  test('an estimand with a run has no menu, and a right-click on its row opens the sidebar’s (5.4)', async () => {
    const spec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
    mount(seeded(), [{ type: 'run', at, runId: 'r', threadId: 't', spec, pipelineHash: hash, recipeHash: hash, panel: null }]);
    expect(screen.queryByRole('button', { name: /^Menu of/ })).toBeNull();
    fireEvent.contextMenu(row(/^Does schooling/));
    expect(await screen.findByRole('menu', { name: 'Sidebar menu' })).toBeTruthy();
  });

  test('a row opens only a step it still lists, through the same guard as a click on it: an incomplete page opens the page', async () => {
    const user = userEvent.setup();
    mount(seeded());
    act(() => { actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); });
    const refocused = editEstimand(seeded(), { threadId: 't', estimand: { ...page, focus: { column: 'exper' } }, now: at }).project;
    mount(refocused);
    expect(stepsUnder(/^Does schooling/)).toEqual(['Estimand']);
    await user.click(row(/^Does schooling/));
    expect(where).toEqual({ screen: 'estimand', threadId: 't', step: 'estimand' });
  });
});
