// Both exported scripts hold what the report prints (P2-12): a project with every kind of model Phase 2 adds, built from
// the app's own reading of WAGEPAN and MROZ, exported as a replication package. Every number the report prints for a run is
// among that run's in analysis.py's rerun, and every test it prints under one is in both scripts. Of the interpretation
// readings only the variable of interest's exact percentage change is asked for. analysis.do runs in the engine tests'
// imitation of Stata and gives the reading's own size, that percentage and the smallest detectable effect as analysis.py does.
import type { LogEntry, ModelSpec, Project, TestRequest } from '@ceteris/contracts';
import { addRun, addTest, datasetOf, editEstimand, lock, markLooked, newEstimand, panelNow, promote, recipesOf, setPanel, threadOf, type Change } from '@ceteris/project';
import { expect, test } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { engine, python, unzipTo } from '../main/projects/rerun.test-util';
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

// A focus read at its own mean, since its square is in the model, which has no percentage.
const SQUARED: Model[] = [{ spec: SMALLER }, { spec: { ...SMALLER, ...cluster('nr') } }];
const ESTIMANDS = [['p', 'union', 'wagepan', WAGEPAN], ['m', 'educ', 'mroz', MROZ], ['x', 'exper', 'wagepan', SQUARED]] as const;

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
    const text = `What does ${focus} do to pay?`;
    make(newEstimand(now, { threadId, text, dataset: hashOf(name), now: at(1) }));
    make(editEstimand(now, { threadId, estimand: { ...threadOf(now, threadId).estimand, outcome: { column: 'lwage' }, focus: { column: focus }, unit: 'person', reading: 'causal' }, now: at(2) }));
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
  return { project: now, log: entries };
}

type Size = { estimate: number; se: number; t: number; p: number; ci: number[]; at?: Record<string, number>; exact?: { estimate: number; se: number; ci: number[] } };
type Rerun = { result: { mde: { value: number }; coefs: (Size & { term: string })[] }; effects: Size[]; tests: { test: string }[] };
type Printed = { run: string; cells: string[]; percents?: string[]; tests: string[] };

/** What the exported report prints of each run with every digit: its cells of numbers and its tests' questions. Of the interpretation readings (5.5) the scripts give only the variable of interest's exact percentage change (5.10). */
const printedIn = (html: string) =>
  app.page.evaluate<Printed[]>(`((html) => {
    const report = new DOMParser().parseFromString(html, 'text/html').querySelector('main.full');
    return [...report.querySelectorAll('.rep-estimand')].flatMap((estimand, i) => {
      const [thread, focus] = ${JSON.stringify(ESTIMANDS)}[i];
      const runIn = (text) => { const n = /Run (\\d+)/.exec(text); return n && thread + n[1]; };
      const cells = (root) => [...root.querySelectorAll('td.num, dd')].filter((cell) => !cell.closest('.readings')).map((cell) => cell.textContent);
      const own = new RegExp('\\\\b' + focus + '\\\\b.*: exact % change');
      const percents = (root) => [...root.querySelectorAll('.readings tbody tr')].filter((row) => own.test(row.textContent)).flatMap((row) => [...row.querySelectorAll('td.num')].map((cell) => cell.textContent));
      const tests = (root) => [...root.querySelectorAll('.tl-item > b')].map((b) => b.textContent);
      const sections = [...estimand.querySelectorAll('.rep-sec')];
      const headed = (start) => sections.filter((s) => s.querySelector('h3').textContent.startsWith(start));
      const locked = runIn(headed('Reported model')[0].querySelector('b').textContent);
      return [
        ...['Result', 'First stage', 'Reduced form'].flatMap(headed).map((s) => ({ run: locked, cells: [...cells(s), s.querySelector('h3').textContent], percents: percents(s), tests: tests(s) })),
        ...[...headed('Robustness')[0].querySelectorAll('tbody tr')].map((row) => ({ run: runIn(row.querySelector('th').textContent) ?? locked, cells: cells(row), tests: [] })),
        ...[...estimand.querySelectorAll('.rep-run')].map((s) => ({ run: runIn(s.querySelector('h4').textContent), cells: cells(s), tests: tests(s) })),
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

test('every number and test the report prints under each kind of Phase 2 model is in both scripts (P2-12)', async () => {
  test.setTimeout(420_000);
  await openSample(app, 'wagepan');
  await openSample(app, 'mroz');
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
  const printed = await printedIn(await readFile(path.join(unzipped, 'report.html'), 'utf8'));
  python(['-I', '-W', 'error', '-c', "import json, runpy\nwith open('../rerun.json', 'w') as out: json.dump(runpy.run_path('analysis.py')['results'], out)"], { cwd: unzipped });
  const rerun = JSON.parse(await readFile(path.join(dir, 'rerun.json'), 'utf8')) as Record<string, Rerun>;
  python(['-W', 'error', '-c', "import json, sys\nfrom pathlib import Path\nsys.path.insert(0, sys.argv[1])\nfrom stata import Stata\nruns = Stata(Path('.')).run(Path('analysis.do').read_text()).runs\nSIZES = ('effect', 'exact', 'detectable')\nwith open('../stata.json', 'w') as out: json.dump([[entry[size] for entry in run for size in SIZES if size in entry] for run in runs.values()], out)", path.join(engine, 'tests')], { cwd: unzipped });
  const sizes = JSON.parse(await readFile(path.join(dir, 'stata.json'), 'utf8')) as number[][][];
  const doFile = await readFile(path.join(unzipped, 'analysis.do'), 'utf8');
  const blocks = doFile.split(/^\* Run \d+: /m).slice(1);
  expect(blocks).toHaveLength(project.runs.length);

  // Every model is in the report twice: under the robustness table, and as the reported model or in a table of its own.
  const ids = project.runs.map((run) => run.id);
  for (const id of ids) expect(printed.filter(({ run }) => run === id).length, `${id} in the report`).toBeGreaterThanOrEqual(2);
  const lacks: string[] = [];
  for (const { run, cells, tests } of printed) {
    const given = numbersOf(rerun[run]);
    for (const cell of cells) for (const x of numbersIn(cell)) if (!given.some((y) => Math.abs(x - y) <= 1e-8 * Math.abs(x))) lacks.push(`analysis.py, ${run}: ${cell}`);
    for (const [kind, { asked, stata }] of Object.entries(PRINTED)) {
      const count = tests.filter((question) => asked.test(question)).length;
      if ((rerun[run]?.tests.filter((t) => t.test === kind).length ?? 0) < count) lacks.push(`analysis.py, ${run}: ${kind}`);
      if ((blocks[ids.indexOf(run)]?.match(stata)?.length ?? 0) < count) lacks.push(`analysis.do, ${run}: ${kind}`);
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
  // Every model of MROZ has a percentage, whose outcome the app reads as a log, and exper's effect is read at its mean.
  expect(ids.filter((id) => rerun[id]?.effects.some(({ exact }) => exact))).toEqual(['m1', 'm2', 'm3', 'm4']);
  const percents = printed.flatMap(({ run, percents: cells = [] }) => (cells.length > 0 ? [{ run, numbers: cells.flatMap(numbersIn) }] : []));
  expect(percents.map(({ run }) => run)).toEqual(['m1']);
  const exact = rerun.m1?.effects[0]?.exact;
  expect(alike(percents.map(({ numbers }) => numbers), exact ? [[exact.estimate, exact.se, ...exact.ci]] : [], 1e-8)).toBe(true);
  for (const id of ['x1', 'x2']) expect(rerun[id]?.effects.map(({ at = {} }) => Object.keys(at)), id).toEqual([['exper']]);
  // The Hausman tests of the four fixed and random effects models whose Check never opened are there because the report asks for them itself.
  expect(printed.flatMap(({ run, tests }) => (tests.some((question) => PRINTED.hausman.asked.test(question)) ? [run] : [])).sort()).toEqual(['p1', 'p4', 'p5', 'p6', 'p7']);
});
