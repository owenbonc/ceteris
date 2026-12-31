// Both exported scripts hold what the report prints (P2-12): a project with every kind of model Phase 2 adds, built from
// the app's own reading of WAGEPAN, MROZ and CARD, exported as a replication package. Every number the report prints for a run is
// among that run's in analysis.py's rerun, and every test it prints under one is in both scripts. Of the interpretation
// readings only the variable of interest's exact percentage change is asked for. analysis.do runs in the engine tests'
// imitation of Stata and gives the reading's own size, that percentage and the smallest detectable effect as analysis.py does.
// CARD's instrument for education, whose MROZ twin is instruments.e2e.ts, reads in the report as it does on Result (P2-30).
import type { LogEntry, ModelSpec, Project, TestRequest } from '@ceteris/contracts';
import { addRun, addTest, confirmCard, datasetOf, editEstimand, lock, markLooked, newEstimand, panelNow, promote, reach, recipesOf, setCard, setPanel, threadOf, type Change } from '@ceteris/project';
import { expect, test } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APART, engine, python, unzipTo } from '../main/projects/rerun.test-util';
import { launch, openFile, openSample, saveTo, type Launched } from './support';

let dir: string;
let app: Launched;

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-scripts-'));
  app = await launch(path.join(dir, 'user-data'));
});

test.afterAll(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

const fileMenu = (...labels: string[]) =>
  app.ceteris.evaluate(({ Menu }, names) => {
    let items = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items ?? [];
    let item: (typeof items)[number] | undefined;
    for (const label of names) {
      item = items.find((m) => m.label === label);
      items = item?.submenu?.items ?? [];
    }
    if (!item?.enabled) throw new Error(`File › ${names.join(' › ')} isn't there or isn't enabled.`);
    (item.click as () => void)();
  }, labels);
const written = (file: string) => expect.poll(() => readFile(file).then(() => true, () => false), { timeout: 120_000 }).toBe(true);

type Model = { spec: ModelSpec; tests?: TestRequest[] };
const cluster = (clusterBy: string) => ({ se: 'cluster', clusterBy }) as const;
const matter = (...terms: string[]): TestRequest => ({ kind: 'joint', terms });

const PANEL = ['educ', 'black', 'hisp', 'exper', 'expersq', 'married', 'union'];
const WITHIN = ['expersq', 'married', 'union'];
// The engine's hash of no Clean step and of no built term.
const NONE = createHash('sha256').update('[]').digest('hex');
const SMALLER: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq', 'union'], estimator: { kind: 'ols' }, se: 'HC1' };
const DIAGNOSTICS: TestRequest[] = [{ kind: 'reset' }, { kind: 'breuschPagan' }, { kind: 'white' }, { kind: 'jarqueBera' }];
// The Hausman test is asked of one model alone, as when the user opened that one's Check; the report asks it of the others.
const WAGEPAN: Model[] = [
  { spec: { outcome: 'lwage', regressors: PANEL, estimator: { kind: 're', unit: 'nr' }, ...cluster('nr') } },
  {
    spec: { outcome: 'lwage', regressors: PANEL, estimator: { kind: 'ols' }, ...cluster('nr') },
    tests: [
      ...DIAGNOSTICS,
      matter('black', 'hisp'),
      { kind: 'linear', combination: [{ term: 'union', weight: 1 }], value: 0.1, direction: '+' },
      { kind: 'restrictions', restrictions: [{ combination: [{ term: 'black', weight: 1 }, { term: 'hisp', weight: -1 }], value: 0 }, { combination: [{ term: 'married', weight: 1 }], value: 0.1 }] },
    ],
  },
  { spec: { outcome: 'lwage', regressors: PANEL, estimator: { kind: 'ols' }, se: 'HC1' }, tests: [{ kind: 'nested', against: { runId: 'p9', spec: SMALLER, pipelineHash: NONE, recipeHash: NONE } }] },
  { spec: { outcome: 'lwage', regressors: WITHIN, estimator: { kind: 'fe', unit: 'nr' }, ...cluster('nr') }, tests: [matter('married'), { kind: 'jarqueBera' }] },
  { spec: { outcome: 'lwage', regressors: WITHIN, estimator: { kind: 'fe', unit: 'nr' }, se: 'classical' } },
  { spec: { outcome: 'lwage', regressors: PANEL, estimator: { kind: 're', unit: 'nr' }, se: 'classical' }, tests: [{ kind: 'hausman', time: 'year' }] },
  { spec: { outcome: 'lwage', regressors: WITHIN, estimator: { kind: 're', unit: 'nr' }, ...cluster('educ') } },
  { spec: { outcome: 'lwage', regressors: ['educ', 'exper', 'union'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['black', 'hisp'] }, ...cluster('nr') }, tests: [{ kind: 'endogeneity' }, { kind: 'overid' }] },
  { spec: SMALLER },
];

const MINCER = ['educ', 'exper', 'expersq'];
const iv = (...instruments: string[]) => ({ kind: '2sls', endogenous: 'educ', instruments }) as const;
const MROZ: Model[] = [
  { spec: { outcome: 'lwage', regressors: MINCER, estimator: iv('motheduc', 'fatheduc', 'huseduc'), se: 'HC1' }, tests: [{ kind: 'overid' }, { kind: 'endogeneity' }, matter('exper', 'expersq')] },
  { spec: { outcome: 'lwage', regressors: MINCER, estimator: iv('motheduc', 'fatheduc', 'huseduc'), se: 'classical' }, tests: [{ kind: 'overid' }, { kind: 'endogeneity' }] },
  { spec: { outcome: 'lwage', regressors: MINCER, estimator: iv('motheduc'), ...cluster('age') }, tests: [{ kind: 'overid' }, { kind: 'endogeneity' }] },
  { spec: { outcome: 'lwage', regressors: MINCER, estimator: { kind: 'ols' }, se: 'HC1' } },
];

const CARD_CONTROLS = ['exper', 'expersq', 'black', 'smsa', 'south', 'smsa66', ...[2, 3, 4, 5, 6, 7, 8, 9].map((region) => `reg66${String(region)}`)];
// Wooldridge's Table 15.1, column 2, then the same model with a second instrument.
const CARD: Model[] = [
  { spec: { outcome: 'lwage', regressors: ['educ', ...CARD_CONTROLS], estimator: iv('nearc4'), se: 'classical' }, tests: [{ kind: 'endogeneity' }] },
  { spec: { outcome: 'lwage', regressors: ['educ', ...CARD_CONTROLS], estimator: iv('nearc2', 'nearc4'), se: 'HC1' }, tests: [{ kind: 'overid' }] },
];
const WHY = { only: 'A nearby college pays <b>no one</b> & hires few.', unrelated: 'Families near one differ, “perhaps”.' };

// A focus read at its own mean, since its square is in the model, which has no percentage.
const SQUARED: Model[] = [{ spec: SMALLER }, { spec: { ...SMALLER, ...cluster('nr') } }];
const ESTIMANDS = [['p', 'union', 'wagepan', WAGEPAN], ['m', 'educ', 'mroz', MROZ], ['c', 'educ', 'card', CARD], ['x', 'exper', 'wagepan', SQUARED]] as const;

/** What the report prints each kind of test under, and what the do-file runs or says for it. */
const PRINTED: Record<TestRequest['kind'], { asked: RegExp; stata: RegExp }> = {
  reset: { asked: /\(RESET\)$/, stata: /^\* RESET isn't here: /gm },
  breuschPagan: { asked: /\(Breusch-Pagan\)$/, stata: /^estat hettest, rhs iid$/gm },
  white: { asked: /\(White\)$/, stata: /^estat hettest ceteris_fitted ceteris_fitted2, iid$/gm },
  jarqueBera: { asked: /\(Jarque-Bera\)$/, stata: /^\* Jarque-Bera isn't here: /gm },
  joint: { asked: /^Do(es)? .* matter( together)?\?$/, stata: /^\* Are these coefficients all zero\?$/gm },
  linear: { asked: /^Is .* different from .*\?$/, stata: /^\* Does this sum of coefficients equal /gm },
  restrictions: { asked: /restrictions hold together\?$/, stata: /^\* Several restrictions together\.$/gm },
  nested: { asked: /^Test the difference: /, stata: /^\* The terms this run adds to a smaller one/gm },
  hausman: { asked: /\(Hausman\)$/, stata: /^ceteris_hausman /gm },
  overid: { asked: /\(overidentification\)$/, stata: /^(estat overid|\* One instrument: .*|\* No overidentification test .*)$/gm },
  endogeneity: { asked: /\(endogeneity\)$/, stata: /^ *test ceteris_stage$/gm },
};

const at = (minute: number) => `2026-12-26T09:${String(minute).padStart(2, '0')}:00.000Z`;

/** The project with every model estimated, tested and looked at, the first of each estimand locked and the others its robustness rows. */
function estimated(project: Project, log: LogEntry[]): { project: Project; log: LogEntry[] } {
  let now = project;
  const entries = [...log];
  const make = (change: Change) => {
    now = change.project;
    entries.push(...change.entries);
  };
  const hashOf = (name: string) => now.datasets.find((d) => d.meta.name.toLowerCase() === name)?.meta.hash ?? '';
  make(setPanel(now, { dataset: hashOf('wagepan'), panel: { unit: 'nr', time: 'year' }, now: at(0) }));
  for (const [threadId, focus, name, models] of ESTIMANDS) {
    const text = `What does ${focus} do to pay in ${name.toUpperCase()}?`;
    make(newEstimand(now, { threadId, text, dataset: hashOf(name), now: at(1) }));
    make(editEstimand(now, { threadId, estimand: { ...threadOf(now, threadId).estimand, outcome: { column: 'lwage' }, focus: { column: focus }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(2) } }, now: at(2) }));
    const dataset = datasetOf(now, hashOf(name));
    const under = { panel: panelNow(dataset), columnRecipes: recipesOf(dataset.meta.columns) };
    models.forEach(({ spec, tests = [] }, i) => {
      const id = `${threadId}${String(i + 1)}`;
      make(addRun(now, { run: { id, threadId, createdAt: at(3), spec, pipelineHash: NONE, recipeHash: NONE, ...under, tests: [] }, clean: [], terms: [], now: at(3) }));
      for (const asked of tests) now = addTest(now, { runId: id, test: asked });
    });
    make(lock(now, { threadId, runId: `${threadId}1`, openCards: [], now: at(4), log: entries }));
    models.forEach((_, i) => {
      const runId = `${threadId}${String(i + 1)}`;
      if (i > 0) make(promote(now, { threadId, runId, lockedRunId: `${threadId}1`, now: at(5) }));
      now = markLooked(now, { runId, at: at(5) });
      entries.push({ type: 'look', at: at(5), runId, threadId });
    });
  }
  const instruments = [{ instrument: { column: 'nearc4' }, endogenous: { column: 'educ' }, reasoned: true, only: 'yes', onlyWhy: WHY.only, unrelated: 'unsure', unrelatedWhy: WHY.unrelated }];
  now = setCard(now, { threadId: 'c', card: { card: 'iv4', status: 'cant-test', answers: { instruments } } });
  // Its page is complete, No others pressed, so its steps open from the sidebar.
  now = setCard(now, { threadId: 'c', card: confirmCard(threadOf(now, 'c')) });
  for (const step of ['model', 'result', 'report'] as const) now = reach(now, { threadId: 'c', step });
  return { project: now, log: entries };
}

type Size = { estimate: number; se: number; t: number; p: number; ci: number[]; at?: Record<string, number>; exact?: { estimate: number; se: number; ci: number[] } };
type Rerun = { result: { mde: { value: number }; coefs: (Size & { term: string })[] }; effects: Size[]; tests: { test: string }[] };
/** runs: the one the numbers are of, or in a block of runs that differ only in SE type (5.10) every one they can be of. */
type Printed = { runs: string[]; cells: string[]; percents?: string[]; tests: string[] };

const ESTIMATORS = { ols: 'OLS', fe: 'fixed effects', re: 'random effects', '2sls': '2SLS' };
/** Every model as the report names it: by its heading, and by its SE type among those that share one (5.10). */
const NAMED = ESTIMANDS.map(([thread, focus, dataset, models]) => ({
  focus,
  models: models.map(({ spec }: Model, i) => ({
    id: `${thread}${String(i + 1)}`,
    heading: [
      `${spec.outcome} on ${spec.regressors.join(', ')}`,
      ...(spec.estimator.kind === '2sls' ? [`instruments: ${spec.estimator.instruments.join(', ')}`] : []),
      `${spec.estimator.kind === 'ols' && dataset === 'wagepan' ? 'pooled ' : ''}${ESTIMATORS[spec.estimator.kind]}${'unit' in spec.estimator ? ` by ${spec.estimator.unit}` : ''}`,
    ].join(' · '),
    se: spec.se === 'cluster' ? `clustered by ${spec.clusterBy}` : spec.se,
  })),
}));

/** What the exported report prints of each run with every digit: its cells of numbers and its tests' questions. Of the interpretation readings (5.5) the scripts give only the variable of interest's exact percentage change (5.10). */
const printedIn = (html: string) =>
  app.page.evaluate<Printed[]>(`((html) => {
    const report = new DOMParser().parseFromString(html, 'text/html').querySelector('main.full');
    return [...report.querySelectorAll('.rep-estimand')].flatMap((estimand, i) => {
      const { focus, models } = ${JSON.stringify(NAMED)}[i];
      const locked = models[0];
      const headedBy = (heading) => models.filter((model) => model.heading === heading);
      // A column or row beside a run's own SE type is that run's (rule 10).
      const underSe = (same, text) => same.find(({ se }) => (text.split('beside ')[1] ?? text).includes(se))?.id;
      const cells = (root) => [...root.querySelectorAll('td.num, dd')].filter((cell) => !cell.closest('.readings')).map((cell) => cell.textContent);
      const own = new RegExp('\\\\b' + focus + '\\\\b.*: exact % change');
      const percents = (root) => [...root.querySelectorAll('.readings tbody tr')].filter((row) => own.test(row.textContent)).flatMap((row) => [...row.querySelectorAll('td.num')].map((cell) => cell.textContent));
      const tests = (root) => [...root.querySelectorAll('.tl-item > b')].map((b) => b.textContent);
      const sections = [...estimand.querySelectorAll('.rep-sec')];
      const headed = (start) => sections.filter((s) => s.querySelector('h3').textContent.startsWith(start));
      // A block's first table has a column per SE type beside the numbers all of its runs share; its other tables have an SE type to a row or to a table.
      const inBlock = (block) => {
        const title = block.querySelector('h4').textContent;
        const same = headedBy(title.startsWith('The reported model’s equation') ? locked.heading : title);
        const runIn = (text) => underSe(same, text);
        const [first, ...more] = block.querySelectorAll('.rep-copied table');
        const own = [...first.querySelectorAll('thead th')].slice(2).map((th) => runIn(th.textContent));
        const every = [...new Set(own)];
        const byRun = (row) => runIn(row.querySelector('th').textContent) ?? runIn(row.closest('table').querySelector('thead th').textContent);
        return [
          ...[...first.querySelectorAll('tbody tr')].flatMap((row) => [...row.querySelectorAll('td.num')].map((cell, at) => ({ runs: at === 0 ? every : [own[at - 1]], cells: [cell.textContent], tests: [] })).concat(row.closest('.rep-fit') ? every.map((run) => ({ runs: [run], cells: cells(row), tests: [] })) : [])),
          ...more.flatMap((table) => [...table.querySelectorAll('tbody tr')]).filter((row) => row.querySelector('td')).map((row) => ({ runs: [byRun(row)], cells: cells(row), tests: [] })),
          { runs: every, cells: [...block.querySelectorAll('.res-fit td.num, .tl td.num')].map((cell) => cell.textContent), tests: tests(block) },
        ];
      };
      const reported = headed('Reported model')[0].textContent;
      if (!reported.includes(locked.heading) || !reported.includes('SE type: ' + locked.se)) throw new Error('Another model is reported: ' + reported);
      // The locked model, then its rows as they were added.
      const rows = [...headed('Robustness')[0].querySelectorAll('tbody tr')];
      if (rows.length !== models.length || rows.some((row, at) => !row.querySelector('td').textContent.includes(models[at].se))) throw new Error('Robustness has other rows.');
      return [
        ...['Result', 'First stage', 'Reduced form'].flatMap(headed).map((s) => ({ runs: [locked.id], cells: [...cells(s), s.querySelector('h3').textContent], percents: percents(s), tests: tests(s) })),
        ...rows.map((row, at) => ({ runs: [models[at].id], cells: cells(row), tests: [] })),
        ...[...estimand.querySelectorAll('.rep-run')].flatMap((s) => (s.matches('.rep-block') ? inBlock(s) : [{ runs: headedBy(s.querySelector('h4').textContent).map(({ id }) => id), cells: cells(s), tests: tests(s) }])),
      ];
    });
  })(${JSON.stringify(html)})`);

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** The numbers in a cell, as formatExact writes them: "F(3, 544) = 9.96", "−1.5 × 10⁻⁷". */
const numbersIn = (cell: string) =>
  [...cell.matchAll(/(−?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?: × 10([⁻⁰¹²³⁴-⁹]+))?/g)].map(([, minus, digits = '', power = '0']) =>
    Number(`${minus ? '-' : ''}${digits.replaceAll(',', '')}e${power.replace('⁻', '-').replace(/[⁰¹²³⁴-⁹]/g, (c) => String(SUPERSCRIPT.indexOf(c)))}`),
  );
const numbersOf = (value: unknown): number[] => (typeof value === 'number' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(numbersOf) : []);
/** Whether a holds b's numbers, each in its place. */
const alike = (a: number[][], b: number[][], within: number) =>
  a.length === b.length && b.every((row, i) => a[i]?.length === row.length && row.every((x, j) => Math.abs(x - (a[i]?.[j] ?? NaN)) <= within * Math.abs(x)));

test.describe.configure({ mode: 'serial' });

test('every number and test the report prints under each kind of Phase 2 model is in both scripts (P2-12)', async () => {
  test.setTimeout(420_000);
  await openSample(app, 'wagepan');
  await openSample(app, 'mroz');
  await openSample(app, 'card');
  const loaded = path.join(dir, 'loaded.ctrs');
  await saveTo(app.ceteris, loaded);
  await fileMenu('Save');
  await written(loaded);
  await fileMenu('Close Project');
  await expect(app.page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible({ timeout: 30_000 });
  const files = unzipSync(await readFile(loaded));
  const text = (name: string) => new TextDecoder().decode(files[name]);
  const { project, log } = estimated({ ...(JSON.parse(text('recipe.json')) as Project), id: 'scripts', name: 'Every kind of model' }, text('log.jsonl').split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry));
  const bytes = (value: string) => new TextEncoder().encode(value);
  const made = path.join(dir, 'made.ctrs');
  await writeFile(made, zipSync({ ...files, 'recipe.json': bytes(JSON.stringify(project)), 'log.jsonl': bytes(log.map((entry) => `${JSON.stringify(entry)}\n`).join('')), 'results.json': bytes('{}') }));
  await openFile(app.ceteris, made);
  await expect(app.page.getByRole('main')).toContainText('What does', { timeout: 60_000 });

  const zip = path.join(dir, 'package.zip');
  await saveTo(app.ceteris, zip);
  await fileMenu('Export', 'Replication Package…');
  await expect.poll(() => readFile(zip).then(() => true, () => false), { timeout: 240_000 }).toBe(true);
  const unzipped = path.join(dir, 'unzipped');
  await unzipTo(zip, unzipped);
  // Export > Python Script saves the package's own two files, side by side.
  const alone = path.join(dir, 'alone');
  await mkdir(alone);
  await saveTo(app.ceteris, path.join(alone, 'analysis.py'));
  await fileMenu('Export', 'Python Script');
  await expect.poll(() => readdir(alone).then((names) => names.sort()), { timeout: 60_000 }).toEqual(['analysis.py', 'ctrs_func.py']);
  for (const name of ['analysis.py', 'ctrs_func.py']) expect(await readFile(path.join(alone, name))).toEqual(await readFile(path.join(unzipped, name)));
  const printed = await printedIn(await readFile(path.join(unzipped, 'report.html'), 'utf8'));
  python([...APART, '-W', 'error', '-c', "import json, runpy\nwith open('../rerun.json', 'w') as out: json.dump(runpy.run_path('analysis.py')['results'], out)"], { cwd: unzipped });
  const rerun = JSON.parse(await readFile(path.join(dir, 'rerun.json'), 'utf8')) as Record<string, Rerun>;
  python(['-W', 'error', '-c', "import json, sys\nfrom pathlib import Path\nsys.path.insert(0, sys.argv[1])\nfrom stata import Stata\nruns = Stata(Path('.')).run(Path('analysis.do').read_text()).runs\nSIZES = ('effect', 'exact', 'detectable')\nwith open('../stata.json', 'w') as out: json.dump([[entry[size] for entry in run for size in SIZES if size in entry] for run in runs.values()], out)", path.join(engine, 'tests')], { cwd: unzipped });
  const sizes = JSON.parse(await readFile(path.join(dir, 'stata.json'), 'utf8')) as number[][][];
  const doFile = await readFile(path.join(unzipped, 'analysis.do'), 'utf8');
  const blocks = doFile.split(/^\* Run \d+: /m).slice(1);
  expect(blocks).toHaveLength(project.runs.length);

  // Every model is in the report twice: under the robustness table, and as the reported model, in a table of its own or in a block's.
  const ids = project.runs.map((run) => run.id);
  for (const id of ids) expect(printed.filter(({ runs }) => runs.includes(id)).length, `${id} in the report`).toBeGreaterThanOrEqual(2);
  const lacks: string[] = [];
  for (const { runs, cells, tests } of printed) {
    const run = runs.join(' or ');
    const reruns = runs.map((id) => rerun[id]);
    const given = numbersOf(reruns);
    for (const cell of cells) for (const x of numbersIn(cell)) if (!given.some((y) => Math.abs(x - y) <= 1e-8 * Math.abs(x))) lacks.push(`analysis.py, ${run}: ${cell}`);
    for (const [kind, { asked, stata }] of Object.entries(PRINTED)) {
      const count = tests.filter((question) => asked.test(question)).length;
      if (reruns.flatMap((of) => of?.tests.filter((t) => t.test === kind) ?? []).length < count) lacks.push(`analysis.py, ${run}: ${kind}`);
      if (runs.flatMap((id) => blocks[ids.indexOf(id)]?.match(stata) ?? []).length < count) lacks.push(`analysis.do, ${run}: ${kind}`);
    }
    for (const question of tests) expect(Object.values(PRINTED).filter(({ asked }) => asked.test(question)), question).toHaveLength(1);
  }
  ids.forEach((id, i) => {
    const model = rerun[id];
    if (!model) throw new Error(`analysis.py has no ${id}`);
    const focus = ESTIMANDS.find(([thread]) => id.startsWith(thread))?.[1];
    // Without an effect of its own, the reading's size is the coefficient.
    const read = model.effects.length > 0 ? model.effects : model.result.coefs.filter(({ term }) => term === focus);
    expect(read, id).toHaveLength(1);
    const wanted = read.flatMap(({ estimate, se, t, p, ci, exact }) => [[estimate, se, t, p, ...ci], ...(exact ? [[exact.estimate, exact.se, ...exact.ci]] : [])]);
    if (!alike(sizes[i] ?? [], [...wanted, [model.result.mde.value]], 1e-6)) lacks.push(`analysis.do, ${id}: ${JSON.stringify(sizes[i])}`);
  });
  expect(lacks).toEqual([]);
  // Every model of MROZ and CARD has a percentage, whose outcome the app reads as a log, and exper's effect is read at its mean.
  expect(ids.filter((id) => rerun[id]?.effects.some(({ exact }) => exact))).toEqual(['m1', 'm2', 'm3', 'm4', 'c1', 'c2']);
  const percents = printed.flatMap(({ runs: [run = ''], percents: cells = [] }) => (cells.length > 0 ? [{ run, numbers: cells.flatMap(numbersIn) }] : []));
  expect(percents.map(({ run }) => run)).toEqual(['m1', 'c1']);
  const exacts = percents.flatMap(({ run }) => rerun[run]?.effects.flatMap(({ exact }) => (exact ? [[exact.estimate, exact.se, ...exact.ci]] : [])) ?? []);
  expect(alike(percents.map(({ numbers }) => numbers), exacts, 1e-8)).toBe(true);
  for (const id of ['x1', 'x2']) expect(rerun[id]?.effects.map(({ at = {} }) => Object.keys(at)), id).toEqual([['exper']]);
  // The Hausman tests of the four fixed and random effects models whose Check never opened are there because the report asks for them itself.
  // It is the same for the runs of one block, so it prints once for them, and under the result alone where the reported model is one.
  expect(printed.flatMap(({ runs, tests }) => (tests.some((question) => PRINTED.hausman.asked.test(question)) ? [runs.join()] : [])).sort()).toEqual(['p1', 'p4,p5', 'p7']);
});

test('the report of CARD’s 2SLS model prints the first stage, the reduced form and both questions of its instrument, as Result does, on screen and in the file (P2-30)', async () => {
  test.setTimeout(240_000);
  const { page } = app;
  const stages = (inside: string, root = 'document') =>
    page.evaluate<string[][][]>(`[...${root}.querySelectorAll('${inside} :is(.stage-table, .stage-strength) table')].map((table) => [...table.rows].map((row) => [...row.cells].map((cell) => cell.textContent)))`);
  await page.locator('.side').getByRole('button', { name: 'What does educ do to pay in CARD? On CARD.' }).click();
  await page.locator('.side').getByText('Result', { exact: true }).click();
  await expect(page.locator('.result-spec')).toContainText('instruments: nearc4', { timeout: 120_000 });
  await expect(page.getByRole('region', { name: /^First stage · F = / })).toBeVisible({ timeout: 60_000 });
  // The book's estimate and its SE.
  await expect(page.locator('.res-table').first().getByRole('row', { name: /^educ\b/ })).toContainText('0.1320.055');
  const onResult = await stages('.stage');
  expect(onResult).toHaveLength(3);
  expect(onResult[0]?.[1]?.[0]).toBe('nearc4');

  await page.locator('.side').getByText('Report', { exact: true }).click();
  const section = (heading: RegExp) => page.locator('.rep-sec').filter({ has: page.getByRole('heading', { name: heading }) });
  await expect(section(/^First stage · F = /)).toBeVisible({ timeout: 120_000 });
  await expect(section(/^Reduced form · F\(1, 2,994\) = /)).toBeVisible();
  expect(await stages('.rep-col')).toEqual(onResult);
  const questions = [`Does nearc4 affect lwage only through educ? Yes · “${WHY.only}”`, `Is nearc4 unrelated to what the model leaves out, such as ability? Unsure · “${WHY.unrelated}”`];
  await expect(section(/^Reasoning for the instruments/).locator('li p')).toHaveText(questions);

  // The package's report, whose every number the first test finds in analysis.py's rerun.
  const file = await readFile(path.join(dir, 'unzipped', 'report.html'), 'utf8');
  const inFile = `[...new DOMParser().parseFromString(${JSON.stringify(file)}, 'text/html').querySelectorAll('main.display .rep-estimand')].find((estimand) => estimand.textContent.includes('in CARD?'))`;
  expect(await stages('.rep-sec', inFile)).toEqual(onResult);
  expect(await page.evaluate<string[]>(`[...${inFile}.querySelectorAll('li p')].map((p) => p.textContent)`)).toEqual(expect.arrayContaining(questions));
});
