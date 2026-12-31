import { READING } from '@ceteris/contracts/reading.test-util';
import type { ChannelInput, ChannelOutput, LogEntry, Project, ProjectGroup, TestRequest } from '@ceteris/contracts';
import type { RunResults } from '@ceteris/contracts/engine';
import { addDataset, createProject, newEstimand, recordRun } from '@ceteris/project';
import { unzipSync, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call } from '../ipc';
import { projectFiles, type ProjectChannel } from './index';
import { APART, engine, python, unzipTo } from './rerun.test-util';

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn(), showOpenDialog: vi.fn(), showMessageBox: vi.fn() }));
const shell = vi.hoisted(() => ({ showItemInFolder: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: {}, dialog, shell }));
// Lets a test stop a save between writing its temporary file and renaming it over the old one, as a kill would, and
// hold a read to interleave two jobs.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename), readFile: vi.fn(fs.readFile), rm: vi.fn(fs.rm), stat: vi.fn(fs.stat), open: vi.fn(fs.open) };
});
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const at = (minute: number) => `2026-12-12T14:${String(minute).padStart(2, '0')}:00.000Z`;
const csv = new TextEncoder().encode('wage,lwage,educ,exper\n3.10,1.131,11,2\n3.24,1.175,12,22\n3.00,1.099,11,2\n');
const hash = sha(csv);
const pipelineHash = 'b'.repeat(64);
const recipeHash = 'c'.repeat(64);

/** A WAGE1-like project with one dataset, one estimand and one run, as the store would have built it. */
function story(id = 'p1'): { project: Project; entries: LogEntry[] } {
  let project = createProject({ id, name: 'Returns to education', track: 'data-first', now: at(0) });
  const meta = { name: 'wage1.csv', format: 'csv' as const, rows: 3, hash, reading: READING, columns: [] };
  const added = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) });
  const created = newEstimand(added.project, { threadId: 't1', text: 'What is the effect of education on wages?', dataset: hash, now: at(2) });
  const run = { id: 'A', threadId: 't1', createdAt: at(3), spec: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash, recipeHash, panel: null, columnRecipes: {}, tests: [] };
  const recorded = recordRun(created.project, { run, clean: [], terms: [], n: 3, now: at(3) });
  project = recorded.project;
  return { project, entries: [...added.entries, ...created.entries, ...recorded.entries] };
}

const results: RunResults = {
  result: {
    estimator: 'ols',
    n: 3,
    df: 0,
    rowsLost: {},
    coefs: [{ term: 'educ', estimate: 0.0827, se: 0.0076, classicalSe: 0.0076, t: 10.9, p: 0.0001, ci: [0.0678, 0.0976], ownSignificant: true, conclusion: { significant: true, borderline: false } }],
    binary: [],
    r2: 0.316,
    adjR2: 0.312,
    f: { stat: 80.4, p: 0.0001, df: [1, 0], robust: true },
    seType: 'HC1',
    mde: { value: 0.0213, se: 0.0074, unit: 'level' },
  },
  tests: [],
  smallSample: true,
};

// The head of the engine's analysis.py, which both readmes take the Python version and the pip line from.
const PINS = 'pip install numpy==2.4.6 scipy==1.18.0 pandas==3.0.2 statsmodels==0.14.6 patsy==1.0.2 python-calamine==0.6.2';
const script = `# -*- coding: utf-8 -*-
# Ceteris analysis script for the project Returns to education.
#
# Ceteris ran Python 3.14.2 with these libraries; other versions can change the last digits of a result:
#     ${PINS}
import pandas
`;
const helper = '# This is Ceteris’s own code\n';
// The head of analysis.do, and the note in its place when the engine couldn't write it.
const doFile = '* Ceteris do-file for the project Returns to education.\nversion 17\n';
const doFallback = '* Ceteris couldn’t write this script: the engine stopped.\n* second line\n';
const noScripts = { python: '', helper: '', stata: '' };
const fallback = "# Ceteris couldn't write this script: the engine stopped.\n# Ceteris ran Python 3.14.2 with these libraries:\n#     pip install other\n";

const KEPT = '“Returns to education” had changes in Ceteris that this file doesn’t, so Ceteris kept them as a separate project with no file, in the sidebar under the same name.';
const UNCHECKED = 'Ceteris couldn’t read its own copy of this project, so it changed nothing. Try again.';
const EARLIER = 'This project was saved by an earlier build of Ceteris and can’t be opened in this one.';
// results.json as an earlier build wrote it, before the estimate named its 0/1 regressors.
const earlierResults = () => JSON.stringify({ A: { result: { ...results.result, binary: undefined }, tests: [] } });

const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };

let dir: string;
let userData: string;
let projects: ReturnType<typeof projectFiles>;
const handlers = () => {
  projects = projectFiles({ userData, window: () => null, version: '0.1.0' });
  return projects.handlers;
};
let main: ReturnType<typeof handlers>;
// Through main's own parsing of every input and answer; TypeScript can't narrow the handler set to one generic channel.
const invoke = <C extends ProjectChannel>(name: C, ...input: ChannelInput<C> extends undefined ? [] : [ChannelInput<C>]): Promise<ChannelOutput<C>> =>
  call(main as never, name, input[0]);

const saveTo = (file: string) => dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
const answer = (response: number) => dialog.showMessageBox.mockResolvedValueOnce({ response, checkboxChecked: false });
const unzipped = async (file: string) => unzipSync(await readFile(file));
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const lines = (bytes: Uint8Array | undefined): unknown[] => text(bytes).split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown);

/** Creates the story's project and fills its working copy the way the store does. */
async function started(id = 'p1', groupId: string | null = null) {
  const { project, entries } = story(id);
  await invoke('project:create', { project: createProject({ id, name: project.name, track: 'data-first', now: at(0) }), groupId, entries: [] });
  await invoke('project:addData', { projectId: id, hash, name: 'wage1.csv', bytes: csv });
  await invoke('project:appendLog', { projectId: id, entries });
  await invoke('project:recordResults', { projectId: id, runId: 'A', results });
  await invoke('project:write', { project });
  return { project, entries };
}

/** Every write to file fails, as on a full disk, until the function it returns is called. */
function writesFail(file: string) {
  vi.mocked(rename).mockImplementation((from, to) => (to === file ? Promise.reject(Object.assign(new Error('no space left'), { code: 'ENOSPC' })) : fs.rename(from, to)));
  return () => vi.mocked(rename).mockImplementation(fs.rename);
}
/** The list takes one more write, then its disk is full, until the function it returns is called. */
function secondListWriteFails() {
  let written = false;
  vi.mocked(rename).mockImplementation((from, to) => {
    if (to !== list()) return fs.rename(from, to);
    if (written) return Promise.reject(new Error('no space left'));
    written = true;
    return fs.rename(from, to);
  });
  return () => vi.mocked(rename).mockImplementation(fs.rename);
}
/** Every removal of one file of a project's working copy fails, as when another program holds it, until the function it returns is called. */
function removalsFail(id: string, name: 'recipe.json' | 'where.json') {
  const held = path.join(userData, 'working', id, name);
  vi.mocked(rm).mockImplementation((target, options) => (target === held ? Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })) : fs.rm(target, options)));
  return () => vi.mocked(rm).mockImplementation(fs.rm);
}
/** The next check for a project's working copy fails as a failing disk does, once. */
function checkFails(id: string) {
  const recipe = path.join(userData, 'working', id, 'recipe.json');
  let failed = false;
  vi.mocked(stat).mockImplementation(((target: string) => {
    if (target !== recipe || failed) return fs.stat(target);
    failed = true;
    return Promise.reject(Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' }));
  }) as typeof stat);
}
/** One read of a working copy's recipe.json fails as a failing disk does: the nth from now, once. */
function recipeReadFails(id: string, nth: number) {
  const recipe = path.join(userData, 'working', id, 'recipe.json');
  let reads = 0;
  vi.mocked(readFile).mockImplementation(((target: string, ...rest: []) =>
    target === recipe && ++reads === nth ? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })) : fs.readFile(target, ...rest)) as typeof readFile);
}
/** The project's file changed outside Ceteris's folder, as on another computer. */
async function renamedElsewhere(file: string, name: string) {
  const files = await unzipped(file);
  const recipe = JSON.parse(text(files['recipe.json'])) as Project;
  await writeFile(file, zipSync({ ...files, 'recipe.json': new TextEncoder().encode(JSON.stringify({ ...recipe, name })) }));
}
const nameIn = async (file: string) => (JSON.parse(text((await unzipped(file))['recipe.json'])) as Project).name;
const list = () => path.join(userData, 'projects.json');
const copies = () => readdir(path.join(userData, 'working'));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-projects-'));
  userData = path.join(dir, 'user-data');
  await mkdir(userData);
  main = handlers();
});

afterEach(async () => {
  vi.resetAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('saving a project', () => {
  it('writes a zip with 5.11’s layout: data byte for byte under its hash, recipe, log, results, script, versions, readme', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    expect(await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: script, helper, stata: doFile }, versions })).toEqual({ path: file, projectId: 'p1' });
    const files = await unzipped(file);
    expect(Object.keys(files).sort()).toEqual(
      ['README.txt', 'analysis.do', 'analysis.py', 'ctrs_func.py', `data/${hash}/wage1.csv`, 'log.jsonl', 'recipe.json', 'results.json', 'versions.json'].sort(),
    );
    expect(files[`data/${hash}/wage1.csv`]).toEqual(csv);
    expect(JSON.parse(text(files['recipe.json']))).toEqual(project);
    expect(lines(files['log.jsonl'])).toEqual(entries);
    expect(JSON.parse(text(files['results.json']))).toEqual({ A: results });
    expect(text(files['analysis.py'])).toBe(script);
    expect(text(files['ctrs_func.py'])).toBe(helper);
    expect(text(files['analysis.do'])).toBe(doFile);
    expect(JSON.parse(text(files['versions.json']))).toEqual({ app: '0.1.0', ...versions });
    expect(text(files['README.txt'])).toContain(`install Python 3.14.2 and the libraries Ceteris ran with:\n\n    ${PINS}\n`);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: file, name: 'Returns to education' }]);
  });

  it('says in README.txt that the script couldn’t be written when analysis.py is the fallback note, and pins nothing', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: fallback, helper: '', stata: doFile }, versions });
    const readme = text((await unzipped(file))['README.txt']);
    expect(readme).toContain('Ceteris couldn’t write analysis.py');
    expect(readme).not.toContain('pip install');
    expect(readme).toContain('do analysis.do');
  });

  it('says the same of analysis.do when it is the fallback note, and still says how to run analysis.py', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: script, helper: '', stata: doFallback }, versions });
    const readme = text((await unzipped(file))['README.txt']);
    expect(readme).toContain('Ceteris couldn’t write analysis.do');
    expect(readme).not.toContain('do analysis.do');
    expect(readme).toContain('run "python analysis.py"');
  });

  it('reopens with every run intact, and a re-save’s log begins with the old log unchanged', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await invoke('project:recoverable')).toEqual([]);
    const oldLog = (await unzipped(file))['log.jsonl'];

    main = handlers();
    expect(await invoke('project:open', { path: file, groupId: null, versions })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });
    expect(await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).toEqual({ path: file, projectId: 'p1' });
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1);
    const newLog = (await unzipped(file))['log.jsonl'];
    expect(newLog?.subarray(0, oldLog?.length)).toEqual(oldLog);
    expect(lines(newLog?.subarray(oldLog?.length))).toEqual([look]);
    expect(new Uint8Array(await invoke('project:readData', { projectId: 'p1', hash }))).toEqual(csv);
  });

  it.each(['write', 'sync'] as const)('takes back what an append whose %s failed had written, so its entries land together or not at all (5.11)', async (step) => {
    const { entries } = await started();
    const at9 = { at: at(9), runId: 'A', threadId: 't1' };
    const together: LogEntry[] = [{ type: 'lock', ...at9, openCards: [] }, { type: 'look', ...at9 }];
    vi.mocked(open).mockImplementationOnce(async (...asked) => {
      const handle = await fs.open(...asked);
      const written = handle.writeFile.bind(handle);
      // A full disk takes the first line and part of the second.
      if (step === 'write') handle.writeFile = async (text) => { await written((text as string).slice(0, -20)); throw new Error('no space left'); };
      else handle.sync = () => Promise.reject(new Error('no space left'));
      return handle;
    });
    const log = path.join(userData, 'working', 'p1', 'log.jsonl');
    await expect(invoke('project:appendLog', { projectId: 'p1', entries: together })).rejects.toThrow('no space left');
    expect(lines(await readFile(log))).toEqual(entries);
    await invoke('project:appendLog', { projectId: 'p1', entries: together });
    expect(lines(await readFile(log))).toEqual([...entries, ...together]);
  });

  it('starts the next append on a line of its own when what a failed one wrote couldn’t be taken back', async () => {
    const { entries } = await started();
    const log = path.join(userData, 'working', 'p1', 'log.jsonl');
    await appendFile(log, '{"type":"lo');
    const next: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [next] });
    expect(lines(await readFile(log))).toEqual([...entries, next]);
  });

  it('an append whose file won’t close stands once it is on disk', async () => {
    const { entries } = await started();
    vi.mocked(open).mockImplementationOnce(async (...asked) => {
      const handle = await fs.open(...asked);
      const close = handle.close.bind(handle);
      handle.close = async () => { await close(); throw new Error('no answer'); };
      return handle;
    });
    const next: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [next] });
    expect(lines(await readFile(path.join(userData, 'working', 'p1', 'log.jsonl')))).toEqual([...entries, next]);
  });

  it('leaves the previous file intact, and no temporary file, when a save fails before replacing it', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: 'first\n', helper: '', stata: '' }, versions });
    const before = await readFile(file);

    vi.mocked(rename).mockRejectedValueOnce(new Error('disk full'));
    await expect(invoke('project:save', { projectId: 'p1', as: false, analysis: { python: 'second\n', helper: '', stata: '' }, versions })).rejects.toThrow('disk full');
    expect(await readFile(file)).toEqual(before);
    expect(await readdir(dir)).toEqual(['returns.ctrs', 'user-data']);
  });

  it('saves over the half-written temporary file an app killed mid-save leaves', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    await writeFile(path.join(dir, '.returns.ctrs.tmp'), 'half a zip');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: 'whole\n', helper: '', stata: '' }, versions });
    expect(text((await unzipped(file))['analysis.py'])).toBe('whole\n');
    expect(await readdir(dir)).toEqual(['returns.ctrs', 'user-data']);
  });

  it('saves as another file under a new id, filed in the same group, and leaves the first file as it was', async () => {
    const group = await invoke('groups:create', { name: 'Dissertation' });
    const { project } = await started('p1', group.id);
    const first = path.join(dir, 'returns.ctrs');
    saveTo(first);
    expect(await invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).toEqual({ path: first, projectId: 'p1' });
    const before = await readFile(first);

    const second = path.join(dir, 'returns-hc3.ctrs');
    saveTo(second);
    const saved = await invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions });
    const copy = saved?.projectId ?? '';
    expect(saved).toEqual({ path: second, projectId: expect.not.stringMatching(/^p1$/) as unknown });
    expect(await readFile(first)).toEqual(before);
    const files = await unzipped(second);
    expect(JSON.parse(text(files['recipe.json']))).toEqual({ ...project, id: copy });
    expect(JSON.parse(text(files['results.json']))).toEqual({ A: results });
    expect(files[`data/${hash}/wage1.csv`]).toEqual(csv);
    expect(await invoke('project:recent')).toMatchObject([{ id: copy, path: second }, { id: 'p1', path: first }]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1', copy] }]);

    await expect(invoke('project:write', { project })).rejects.toThrow('isn’t open');
    await invoke('project:write', { project: { ...project, id: copy, name: 'Wages, HC3' } });
    expect(await readdir(path.join(userData, 'working'))).toEqual([copy]);
  });

  it('leaves no copy behind when Save As to another file can’t write it, and the first project as it was', async () => {
    await started();
    const first = path.join(dir, 'returns.ctrs');
    saveTo(first);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    saveTo(path.join(dir, 'gone', 'returns-hc3.ctrs'));
    await expect(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).rejects.toThrow('its folder is gone');
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
    expect(await invoke('project:recoverable')).toEqual([]);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: first }]);
    await invoke('project:write', { project: story().project });
  });

  it('keeps the first project open and whole when Save As wrote the new file but not the list, and says what happened', async () => {
    const group = await invoke('groups:create', { name: 'Dissertation' });
    const { project } = await started('p1', group.id);
    const first = path.join(dir, 'returns.ctrs');
    saveTo(first);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const second = path.join(dir, 'returns-hc3.ctrs');
    const freeDisk = writesFail(list());
    saveTo(second);
    await expect(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).rejects.toThrow(
      'Ceteris wrote returns-hc3.ctrs, but couldn’t update its own records: the disk is full. Your project is still open as returns.ctrs, with all your work: use File › Save As again to work in the new file.',
    );
    freeDisk();
    expect(await copies()).toEqual(['p1']);
    expect(await unzipped(second)).toHaveProperty(['recipe.json']);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: first }]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'] }]);

    await expect(invoke('project:write', { project: { ...project, name: 'Wages' } })).resolves.toBeUndefined();
    expect(await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).toEqual({ path: first, projectId: 'p1' });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(JSON.parse(text((await unzipped(first))['recipe.json']))).toMatchObject({ id: 'p1', name: 'Wages' });
    expect(projects.isOpen()).toBe(false);
  });

  it('leaves a project with no file as one when its first save can’t be listed, so it still closes and saves', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    const freeDisk = writesFail(list());
    saveTo(file);
    await expect(invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).rejects.toThrow(
      'Ceteris wrote returns.ctrs, but couldn’t update its own records: the disk is full. Your project is still open, with all your work: save it again.',
    );
    freeDisk();
    await invoke('project:write', { project });
    // The renderer holds no path for it, so it closes it as a project with no file.
    await expect(invoke('project:close', { projectId: 'p1', file: null, place: null })).resolves.toBeUndefined();
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null }]);
    await invoke('project:restore', { projectId: 'p1' });
    saveTo(file);
    expect(await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).toEqual({ path: file, projectId: 'p1' });
  });

  it('says a re-save wrote the file when only the list couldn’t be updated, and saves again to the same file', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    const save = () => invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await save();
    const freeDisk = writesFail(list());
    await expect(save()).rejects.toThrow(
      'Ceteris wrote returns.ctrs, but couldn’t update its own records: the disk is full. Your project is still open, with all your work: save it again.',
    );
    freeDisk();
    expect(await save()).toEqual({ path: file, projectId: 'p1' });
  });

  it('leaves no copy behind when Save As can’t finish copying the project, and the first project open', async () => {
    const { project } = await started();
    saveTo(path.join(dir, 'returns.ctrs'));
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    vi.mocked(rename).mockImplementation((from, to) => (path.basename(String(to)) === 'results.json' ? Promise.reject(new Error('no space left')) : fs.rename(from, to)));
    saveTo(path.join(dir, 'returns-hc3.ctrs'));
    await expect(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).rejects.toThrow('no space left');
    vi.mocked(rename).mockImplementation(fs.rename);
    expect(await copies()).toEqual(['p1']);
    await expect(invoke('project:write', { project })).resolves.toBeUndefined();
  });

  it('opens the first file as it was after Save As, and as it is when changed elsewhere, though the first project’s copy couldn’t be removed', async () => {
    const { project } = await started();
    const first = path.join(dir, 'returns.ctrs');
    saveTo(first);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:write', { project: { ...project, name: 'Wages, HC3' } });
    const release = removalsFail('p1', 'recipe.json');
    const second = path.join(dir, 'returns-hc3.ctrs');
    saveTo(second);
    const copy = (await invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions }))?.projectId ?? '';
    await expect(invoke('project:write', { project: { ...project, id: copy, name: 'Wages, HC3' } })).resolves.toBeUndefined();
    await invoke('project:close', { projectId: copy, file: { analysis: noScripts, versions }, place: null });
    release();
    expect(await copies()).toEqual(['p1']);

    main = handlers();
    expect(await invoke('project:recoverable')).toEqual([]);
    expect(await invoke('project:open', { path: first, groupId: null, versions })).toMatchObject({ project: { id: 'p1', name: 'Returns to education' }, path: first });
    const releaseAgain = removalsFail('p1', 'recipe.json');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    releaseAgain();
    expect(await nameIn(first)).toBe('Returns to education');
    expect(await nameIn(second)).toBe('Wages, HC3');

    await renamedElsewhere(first, 'Newer');
    expect((await invoke('project:open', { path: first, groupId: null, versions })).project.name).toBe('Newer');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await nameIn(first)).toBe('Newer');
  });

  it('keeps the first project open and linked when Save As can’t unlink its copy, and leaves no other copy', async () => {
    const { project } = await started();
    const first = path.join(dir, 'returns.ctrs');
    saveTo(first);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const release = removalsFail('p1', 'where.json');
    const second = path.join(dir, 'returns-hc3.ctrs');
    saveTo(second);
    await expect(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).rejects.toThrow('Ceteris wrote returns-hc3.ctrs, but couldn’t update its own records: another program has the file open. Your project is still open as returns.ctrs');
    release();
    expect(await copies()).toEqual(['p1']);
    await expect(invoke('project:write', { project: { ...project, name: 'Wages' } })).resolves.toBeUndefined();
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await nameIn(first)).toBe('Wages');
    expect((await invoke('project:open', { path: second, groupId: null, versions })).project.name).toBe('Returns to education');
  });

  it('never opens the copy of a failed Save As in place of its file when that copy can’t be removed either', async () => {
    await started();
    saveTo(path.join(dir, 'returns.ctrs'));
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const freeDisk = writesFail(list());
    vi.mocked(rm).mockImplementation((target, options) => (path.basename(String(target)) === 'recipe.json' ? Promise.reject(new Error('busy')) : fs.rm(target, options)));
    const second = path.join(dir, 'returns-hc3.ctrs');
    saveTo(second);
    await expect(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions })).rejects.toThrow('Ceteris wrote returns-hc3.ctrs');
    freeDisk();
    vi.mocked(rm).mockImplementation(fs.rm);
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await renamedElsewhere(second, 'Newer');
    expect((await invoke('project:open', { path: second, groupId: null, versions })).project.name).toBe('Newer');
  });
});

describe('the replication package', () => {
  const report = '<!DOCTYPE html><title>Returns to education</title>';

  it('zips the combined report, analysis.py, the data as loaded, the log, the versions and a README, from the working copy', async () => {
    const { entries } = await started();
    const file = path.join(dir, 'returns replication.zip');
    saveTo(file);
    expect(await invoke('project:exportPackage', { projectId: 'p1', report, analysis: { python: script, helper, stata: doFile }, versions })).toBe(file);
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('contains its datasets') as unknown }));
    const files = await unzipped(file);
    expect(Object.keys(files).sort()).toEqual(['README.txt', 'analysis.do', 'analysis.py', 'ctrs_func.py', `data/${hash}/wage1.csv`, 'log.jsonl', 'report.html', 'versions.json'].sort());
    expect(files[`data/${hash}/wage1.csv`]).toEqual(csv);
    expect(files['log.jsonl']).toEqual(new Uint8Array(await readFile(path.join(userData, 'working', 'p1', 'log.jsonl'))));
    expect(lines(files['log.jsonl'])).toEqual(entries);
    expect(text(files['report.html'])).toBe(report);
    expect(text(files['analysis.py'])).toBe(script);
    expect(text(files['ctrs_func.py'])).toBe(helper);
    expect(text(files['analysis.do'])).toBe(doFile);
    expect(JSON.parse(text(files['versions.json']))).toEqual({ app: '0.1.0', ...versions });
    const readme = text(files['README.txt']);
    for (const name of ['report.html', 'analysis.py', 'ctrs_func.py', 'analysis.do', 'data/', 'log.jsonl', 'versions.json']) expect(readme).toContain(name);
    expect(readme).toContain(`install Python 3.14.2 and the libraries Ceteris ran with:\n\n    ${PINS}\n`);
    expect(await readdir(dir)).toEqual(['returns replication.zip', 'user-data']);
  });

  it('reruns outside the app: unzipped, its analysis.py run by the engine’s own Python, and its analysis.do by the tests’ small Stata, reproduce WAGE1’s educ estimate', { timeout: 120_000 }, async () => {
    const wage1 = new Uint8Array(await readFile(path.join(engine, 'ceteris_engine', 'samples', 'wage1.csv')));
    const header = text(wage1).split('\n')[0]?.trim().split(',') ?? [];
    const data = sha(wage1);
    const meta = { name: 'WAGE1', format: 'sample' as const, rows: 526, hash: data, reading: READING, columns: header.map((name) => ({ name, kind: 'numeric' as const })) };
    const created = createProject({ id: 'p1', name: 'Returns to education', track: 'data-first', now: at(0) });
    const added = addDataset(created, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) });
    const asked = newEstimand(added.project, { threadId: 't1', text: 'What is the effect of education on wages?', dataset: data, now: at(2) });
    const thread = asked.project.threads[0];
    if (!thread) throw new Error('No estimand.');
    const spec = { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
    const run = { id: 'A', threadId: 't1', createdAt: at(3), spec, pipelineHash, recipeHash, panel: null, columnRecipes: {}, tests: [] };
    const withFocus = { ...asked.project, threads: [{ ...thread, estimand: { ...thread.estimand, focus: { column: 'educ' } } }] };
    const { project } = recordRun(withFocus, { run, clean: [], terms: [], n: 526, now: at(3) });
    await invoke('project:create', { project: created, groupId: null, entries: [] });
    await invoke('project:addData', { projectId: 'p1', hash: data, name: 'wage1.csv', bytes: wage1 });
    await invoke('project:write', { project });
    const scripts = 'import json, sys; from ceteris_engine.export import export_python, replication; from ceteris_engine.export_stata import export_stata; p = json.load(sys.stdin); json.dump({"python": export_python(p), "helper": replication(), "stata": export_stata(p)}, sys.stdout)';
    const analysis = JSON.parse(python(['-c', scripts], { cwd: engine, input: JSON.stringify(project) })) as { python: string; helper: string; stata: string };
    const file = path.join(dir, 'replication.zip');
    saveTo(file);
    await invoke('project:exportPackage', { projectId: 'p1', report, analysis, versions });
    const folder = path.join(dir, 'unzipped');
    await unzipTo(file, folder);
    // Wooldridge Example 3.2 (equation 3.19): log(wage) on educ, exper and tenure gives educ .092.
    expect(python([...APART, 'analysis.py'], { cwd: folder })).toMatch(/\beduc\b.*0\.09203/);
    // No Stata here, so the engine's tests' reading of the commands runs the do-file as unzipped, from its folder.
    const stata = 'import sys; sys.path.append(sys.argv[1]); from pathlib import Path; from stata import Stata; print(Stata(Path(".")).run(Path("analysis.do").read_text("utf-8")).runs[1][0]["coefs"]["educ"][0])';
    expect(Number(python(['-c', stata, path.join(engine, 'tests')], { cwd: folder }))).toBeCloseTo(0.0920290, 6);
    // The engine's own header, read by the readme: a change to its wording fails here.
    const pins = python(['-c', 'import numpy, scipy, pandas, statsmodels, patsy as p; print(" ".join(f"{m.__name__}=={m.__version__}" for m in (numpy, scipy, pandas, statsmodels, p)))']);
    const native = python(['-c', 'import platform; print(platform.python_version())']).trim();
    expect(text((await unzipped(file))['README.txt'])).toContain(`install Python ${native} and the libraries Ceteris ran with:\n\n    pip install ${pins.trim()}\n`);
  });

  it('says in its README.txt that the script couldn’t be written when analysis.py is the fallback note', async () => {
    await started();
    const file = path.join(dir, 'returns replication.zip');
    saveTo(file);
    await invoke('project:exportPackage', { projectId: 'p1', report, analysis: { python: fallback, helper: '', stata: doFile }, versions });
    const readme = text((await unzipped(file))['README.txt']);
    expect(readme).toContain('Ceteris couldn’t write analysis.py');
    expect(readme).not.toContain('pip install');
  });

  it('writes only where the dialog answers, and nothing when it is cancelled', async () => {
    await started();
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await invoke('project:exportPackage', { projectId: 'p1', report, analysis: noScripts, versions })).toBeNull();
    expect(await readdir(dir)).toEqual(['user-data']);
    await expect(call(main as never, 'project:exportPackage', { projectId: 'p1', report, analysis: noScripts, versions, path: path.join(dir, 'chosen.zip') })).rejects.toThrow();
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1);
    expect(await readdir(dir)).toEqual(['user-data']);
  });

  it('adds .zip to a name without it', async () => {
    await started();
    saveTo(path.join(dir, 'returns'));
    expect(await invoke('project:exportPackage', { projectId: 'p1', report, analysis: noScripts, versions })).toBe(path.join(dir, 'returns.zip'));
  });

  it('leaves an existing package as it was, and no temporary file, when the write fails midway', async () => {
    await started();
    const file = path.join(dir, 'returns.zip');
    await writeFile(file, 'the old package');
    saveTo(file);
    vi.mocked(rename).mockRejectedValueOnce(new Error('disk full'));
    await expect(invoke('project:exportPackage', { projectId: 'p1', report, analysis: noScripts, versions })).rejects.toThrow('disk full');
    expect(await readFile(file, 'utf8')).toBe('the old package');
    expect(await readdir(dir)).toEqual(['returns.zip', 'user-data']);
  });
});

describe('the words of a failed export or read (5.11)', () => {
  const systems = (code: string, syscall = 'open') => Object.assign(new Error(`${code}: some system words, ${syscall} '/Users/someone/secret'`), { code, syscall });
  const exporting = () => {
    saveTo(path.join(dir, 'returns.zip'));
    return invoke('project:exportPackage', { projectId: 'p1', report: '', analysis: noScripts, versions });
  };

  it.each([
    ['ENOSPC', 'Ceteris couldn’t write returns.zip: the disk is full'],
    ['EIO', 'Ceteris couldn’t write returns.zip: the system refused it (EIO)'],
  ])('a replication package’s name the file and why, on %s', async (code, said) => {
    await started();
    vi.mocked(open).mockRejectedValueOnce(systems(code));
    await expect(exporting()).rejects.toThrow(new Error(said));
  });

  it('a dataset the project’s own copy can’t give name it and why, when it is read, exported or saved', async () => {
    await started();
    const copy = path.join(userData, 'working', 'p1', 'data', hash, 'wage1.csv');
    vi.mocked(readFile).mockImplementation(((target: string, ...rest: []) => (target === copy ? Promise.reject(systems('EACCES')) : fs.readFile(target, ...rest))) as typeof readFile);
    const said = 'Ceteris couldn’t read its copy of wage1.csv: Ceteris isn’t allowed to read it';
    await expect(invoke('project:readData', { projectId: 'p1', hash })).rejects.toThrow(new Error(said));
    await expect(exporting()).rejects.toThrow(new Error(said));
    saveTo(path.join(dir, 'returns.ctrs'));
    await expect(invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).rejects.toThrow(`Ceteris couldn’t write returns.ctrs: ${said}. Your work is safe`);
  });

  it.each(['log.jsonl', 'results.json', 'where.json'])('a save whose project’s own %s can’t be read says so in the app’s words', async (part) => {
    await started();
    vi.mocked(readFile).mockImplementation(((target: string, ...rest: []) => (target === path.join(userData, 'working', 'p1', part) ? Promise.reject(systems('EACCES')) : fs.readFile(target, ...rest))) as typeof readFile);
    saveTo(path.join(dir, 'returns.ctrs'));
    await expect(invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).rejects.toThrow(new Error(UNCHECKED));
  });

  it.each(['recipe.json', 'log.jsonl'])('a package whose project’s own %s can’t be read say so, not that it can’t be written', async (part) => {
    await started();
    vi.mocked(readFile).mockImplementation(((target: string, ...rest: []) => (target === path.join(userData, 'working', 'p1', part) ? Promise.reject(systems('EACCES')) : fs.readFile(target, ...rest))) as typeof readFile);
    await expect(exporting()).rejects.toThrow(new Error(UNCHECKED));
  });
});

describe('results.json', () => {
  it('keeps a run’s test results when it is refit or tested again, one result per request', async () => {
    await started();
    const reset: TestRequest = { kind: 'reset' };
    const linear: TestRequest = { kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0 };
    const outcome = (test: 'reset' | 'linear', statistic: number) => ({ test, statistic, p: 0.5, reading: 'No evidence against it at 5 percent.', conclusion: { significant: false, borderline: false } });
    const record = (result: RunResults['result'], tests: RunResults['tests']) => invoke('project:recordResults', { projectId: 'p1', runId: 'A', results: { ...results, result, tests } });
    await record(results.result, [{ request: reset, result: outcome('reset', 1) }]);
    await record(results.result, [{ request: linear, result: outcome('linear', 2) }]);
    const refit = { ...results.result, mde: { value: 0.03, se: 0.0074, unit: 'level' as const } };
    await record(refit, []);
    await record(refit, [{ request: { value: 0, combination: [{ weight: 1, term: 'educ' }], kind: 'linear' }, result: outcome('linear', 3) }]);

    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    expect(JSON.parse(text((await unzipped(file))['results.json']))).toEqual({
      A: { result: refit, tests: [{ request: reset, result: outcome('reset', 1) }, { request: linear, result: outcome('linear', 3) }], smallSample: true },
    });
  });

  it('loses an entry whose run the project doesn’t hold when the project closes, in its file and in a copy with no file, but not on a save, whose run may still be coming', async () => {
    const file = path.join(dir, 'twice.ctrs');
    const kept = async () => Object.keys(JSON.parse(text((await unzipped(file))['results.json'])) as object);
    await started();
    await invoke('project:recordResults', { projectId: 'p1', runId: 'B', results });
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    expect(await kept()).toEqual(['A', 'B']);
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await kept()).toEqual(['A']);

    await started('p2');
    await invoke('project:recordResults', { projectId: 'p2', runId: 'B', results });
    await invoke('project:close', { projectId: 'p2', file: null, place: null });
    expect(JSON.parse(await readFile(path.join(userData, 'working', 'p2', 'results.json'), 'utf8'))).toEqual({ A: results });
  });

  describe('of an estimand under the small-sample rule (rule 10)', () => {
    const reset = { request: { kind: 'reset' as const }, result: { test: 'reset' as const, statistic: 1, p: 0.5, reading: 'No evidence against it at 5 percent.', conclusion: { significant: false, borderline: false } } };
    const linear = { ...reset, request: { kind: 'linear' as const, combination: [{ term: 'educ', weight: 1 }], value: 0 } };
    const before: RunResults = { result: results.result, tests: [reset] };
    const under: RunResults = { ...results, tests: [linear] };
    const record = (value: RunResults) => invoke('project:recordResults', { projectId: 'p1', runId: 'A', results: value });
    const stored = async () => JSON.parse(await readFile(path.join(userData, 'working', 'p1', 'results.json'), 'utf8')) as unknown;
    /** p1 with its run's results not yet recorded. */
    const empty = async () => {
      const made = await started();
      await rm(path.join(userData, 'working', 'p1', 'results.json'));
      return made;
    };

    it('a refit under the rule drops the tests run before it, and nothing from before it goes over that refit', async () => {
      await empty();
      await record(before);
      await record(under);
      expect(await stored()).toEqual({ A: under });
      await record(before);
      expect(await stored()).toEqual({ A: under });
      await record({ ...under, tests: [reset] });
      expect(await stored()).toEqual({ A: { ...under, tests: [linear, reset] } });
    });

    it('a file leaves out what was computed before the rule, on a save, a Save As and a close, and keeps the rest', async () => {
      const made = await empty();
      // Its other estimand, with run B, never comes under the rule.
      const [threads, runs] = [made.project.threads.slice(0, 1), made.project.runs.slice(0, 1)];
      const project = {
        ...made.project,
        threads: [...threads, ...threads.map((t) => ({ ...t, id: 't2', smallSample: false, lockedRunId: null, lockLog: [], robustness: {} }))],
        runs: [...runs, ...runs.map((r) => ({ ...r, id: 'B', threadId: 't2' }))],
      };
      await record(before);
      await invoke('project:recordResults', { projectId: 'p1', runId: 'B', results: before });
      const [first, second] = [path.join(dir, 'first.ctrs'), path.join(dir, 'second.ctrs')];
      const held = async (file: string) => JSON.parse(text((await unzipped(file))['results.json'])) as unknown;
      // The same entry in an estimand without the rule is kept as it is.
      await invoke('project:write', { project: { ...project, threads: project.threads.map((t) => ({ ...t, smallSample: false })) } });
      saveTo(first);
      await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
      expect(await held(first)).toEqual({ A: before, B: before });
      await invoke('project:write', { project });
      await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
      expect(await held(first)).toEqual({ B: before });
      saveTo(second);
      const copy = await invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions });
      expect(await held(second)).toEqual({ B: before });
      await invoke('project:close', { projectId: copy?.projectId ?? '', file: { analysis: noScripts, versions }, place: null });
      expect(await held(second)).toEqual({ B: before });
    });
  });

  it('that can’t lose an unused entry never holds a close', async () => {
    await started();
    await invoke('project:recordResults', { projectId: 'p1', runId: 'B', results });
    const fixed = writesFail(path.join(userData, 'working', 'p1', 'results.json'));
    await invoke('project:close', { projectId: 'p1', file: null, place: null });
    fixed();
    expect(projects.isOpen()).toBe(false);
  });
});

describe('a run holding a coefficient whose SE the data can’t give (section 8)', () => {
  it('saves, reopens with no warning, and saves again with the same results', async () => {
    const { project, entries } = await started();
    const none = { unavailable: 'The outcome doesn’t vary where d1 is 1.' };
    const kept = { estimate: 0.1, classicalSe: 0.02 };
    const column = { se: 0.01, t: 10, p: 0.0001, ci: [0.08, 0.12] as [number, number] };
    const own = { ...column, ownSignificant: true };
    const unavailable: RunResults = {
      result: {
        ...results.result,
        coefs: [
          { term: 'educ', ...kept, ...none, hc3: column },
          { term: 'exper', ...kept, ...own, hc3: none },
          { term: 'const', ...kept, ...none, classicalSe: none, hc3: none },
        ],
        mde: none,
      },
      tests: [{ request: { kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0 }, result: { test: 'linear', ...none } }],
      smallSample: true,
    };
    await invoke('project:recordResults', { projectId: 'p1', runId: 'A', results: unavailable });
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    main = handlers();
    expect(await invoke('project:open', { path: file, groupId: null, versions })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    expect(JSON.parse(text((await unzipped(file))['results.json']))).toEqual({ A: unavailable });
  });
});

it('a project that can’t be made leaves no trace of it in its group', async () => {
  const group = await invoke('groups:create', { name: 'Dissertation' });
  secondListWriteFails();
  const { project } = story();
  // Whatever the list still takes, none of it may name the project.
  await invoke('project:create', { project, groupId: group.id, entries: [] }).catch(() => undefined);
  const { projects: filed } = (await invoke('groups:list'))[0] ?? {};
  expect(filed).toEqual((await invoke('project:recent')).map((r) => r.id));
});

describe('a system error on a project’s files says in plain words what couldn’t be done, and why (5.11)', () => {
  const full = (file: string) => Object.assign(new Error(`ENOSPC: no space left on device, open '${file}'`), { code: 'ENOSPC', syscall: 'open' });
  /** Every file opened to be written under a folder fails, as on a full disk. */
  const fullUnder = (folder: string) =>
    vi.mocked(open).mockImplementation((file, flags, mode) => (String(file).startsWith(folder) ? Promise.reject(full(String(file))) : fs.open(file, flags, mode)));
  /** p1 saved to a file and closed. */
  async function listed() {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    return file;
  }
  const close = () => invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
  const said = (answer: Promise<unknown>) => answer.then(() => 'went through', (error: unknown) => (error as Error).message);
  afterEach(() => vi.mocked(open).mockImplementation(fs.open));

  it('opening or renaming a listed file that is gone', async () => {
    const file = await listed();
    await close();
    await rm(file);
    expect(await said(invoke('project:open', { path: file, groupId: null, versions }))).toBe('Ceteris couldn’t read returns.ctrs: it was moved or deleted');
    expect(await said(invoke('project:rename', { projectId: 'p1', name: 'Wages' }))).toBe('Ceteris couldn’t read returns.ctrs: it was moved or deleted');
  });

  it('unpacking a file, and renaming one, on a full disk', async () => {
    const file = await listed();
    await close();
    fullUnder(dir);
    expect(await said(invoke('project:open', { path: file, groupId: null, versions }))).toBe('Ceteris couldn’t open returns.ctrs: the disk is full');
    expect(await said(invoke('project:rename', { projectId: 'p1', name: 'Wages' }))).toBe('Ceteris couldn’t write returns.ctrs: the disk is full');
  });

  it('opening a file that the list can’t take on a full disk', async () => {
    const file = await listed();
    await close();
    fullUnder(path.join(userData, '.projects.json'));
    expect(await said(invoke('project:open', { path: file, groupId: null, versions }))).toBe('Ceteris couldn’t open returns.ctrs: the disk is full');
  });

  it('renaming a project with no file on a full disk', async () => {
    await started();
    await invoke('project:close', { projectId: 'p1', file: null, place: null });
    fullUnder(path.join(userData, 'working'));
    expect(await said(invoke('project:rename', { projectId: 'p1', name: 'Wages' }))).toBe('Ceteris couldn’t rename “Returns to education”: the disk is full');
  });

  it('a Save As whose copy can’t be made, which leaves the project open', async () => {
    const file = await listed();
    fullUnder(path.join(userData, 'working'));
    saveTo(path.join(dir, 'again.ctrs'));
    expect(await said(invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions }))).toBe('Ceteris couldn’t save again.ctrs: the disk is full. Your project is still open as returns.ctrs, with all your work.');
    vi.mocked(open).mockImplementation(fs.open);
    await close();
    expect(await said(invoke('project:open', { path: file, groupId: null, versions }))).toBe('went through');
  });

  it('a change to its own list', async () => {
    fullUnder(userData);
    expect(await said(invoke('groups:create', { name: 'Labour' }))).toBe('Ceteris couldn’t update its own records: the disk is full');
  });
});

describe('opening a project', () => {
  async function saved(edit?: (files: Record<string, Uint8Array>) => Record<string, Uint8Array>) {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    if (edit) {
      await writeFile(file, zipSync(edit(await unzipped(file))));
    }
    main = handlers();
    return file;
  }

  it('refuses a file whose dataset no longer matches its hash', async () => {
    const file = await saved((files) => ({ ...files, [`data/${hash}/wage1.csv`]: new TextEncoder().encode('wage,lwage,educ,exper\n9.99,2.302,16,2\n') }));
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no longer matches its SHA-256 hash');
    expect(await readdir(path.join(userData, 'working')).catch(() => [])).toEqual([]);
  });

  it('refuses a file an earlier build wrote with one plain sentence, the schema’s detail going only to the developer log', async () => {
    const file = await saved((files) => ({ ...files, 'results.json': new TextEncoder().encode(earlierResults()) }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const refused = await invoke('project:open', { path: file, groupId: null, versions }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(EARLIER);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('results.json'), expect.anything());
    expect(JSON.stringify(log.mock.calls)).not.toContain('wage1.csv');
    expect(projects.isOpen()).toBe(false);
    expect(await readdir(path.join(userData, 'working')).catch(() => [])).toEqual([]);
  });

  it.each<[string, (saved: Project) => object]>([
    [
      'as Phase 1 wrote it, with no panel or estimator',
      (saved) => ({
        ...saved,
        workflow: 'regression-cross-section',
        datasets: saved.datasets.map((d) => ({ ...d, panel: undefined })),
        runs: saved.runs.map((run) => ({ ...run, spec: { ...run.spec, estimator: undefined } })),
      }),
    ],
    ['whose only difference is Phase 1’s workflow', (saved) => ({ ...saved, workflow: 'regression-cross-section' })],
  ])('refuses a Phase 1 project %s, as one an earlier build saved', async (_, phase1) => {
    const file = await saved((files) => {
      const recipe = JSON.parse(text(files['recipe.json'])) as Project;
      return { ...files, 'recipe.json': new TextEncoder().encode(JSON.stringify(phase1(recipe))) };
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Caught, so a file that opens fails the assertion with what it opened.
    const refused = await invoke('project:open', { path: file, groupId: null, versions }).catch((error: unknown) => error);
    expect(refused).toEqual(new Error(EARLIER));
    expect(projects.isOpen()).toBe(false);
  });

  it('refuses a file missing a dataset, and one that isn’t a project', async () => {
    const file = await saved((files) => Object.fromEntries(Object.entries(files).map(([name, data]) => [name.replace(hash, 'd'.repeat(64)), data])));
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('wage1.csv is missing');
    await writeFile(file, 'not a zip');
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('doesn’t open as a zip');
  });

  it('reopens a project saved with no dataset, as it was saved', async () => {
    const project = createProject({ id: 'q1', name: 'Untitled', track: 'question-first', now: at(0) });
    await invoke('project:create', { project, groupId: null, entries: [] });
    const file = path.join(dir, 'q.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'q1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'q1', file: { analysis: noScripts, versions }, place: null });
    expect(await readdir(path.join(userData, 'working'))).toEqual([]);
    main = handlers();
    await expect(invoke('project:open', { path: file, groupId: null, versions })).resolves.toMatchObject({ project, path: file, log: [] });
    expect(projects.isOpen()).toBe(true);
  });

  it('warns when the file was saved with other library versions', async () => {
    const file = await saved();
    const opened = await invoke('project:open', { path: file, groupId: null, versions: { ...versions, pandas: '3.1.0' } });
    expect(opened.warnings).toEqual([
      'This project was saved with Pyodide 314.0.8, pandas 3.0.2 and statsmodels 0.14.6; this copy of Ceteris runs Pyodide 314.0.8, pandas 3.1.0 and statsmodels 0.14.6, so results may differ slightly.',
    ]);
  });

  it('reads only the entries Ceteris writes, so no entry reaches outside the working copy', async () => {
    const x = new TextEncoder().encode('x');
    const file = await saved((files) => ({ ...files, '../escaped.txt': x, [`data/${hash}/../../../escaped.txt`]: x }));
    await invoke('project:open', { path: file, groupId: null, versions });
    expect(await readdir(dir)).not.toContain('escaped.txt');
    expect(await readdir(userData)).not.toContain('escaped.txt');
  });

  it('picks the file with the open dialog, and picks nothing when it is cancelled', async () => {
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/projects/returns.ctrs'] });
    expect(await invoke('project:pick')).toBe('/projects/returns.ctrs');
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await invoke('project:pick')).toBeNull();
  });
});

describe('the working copy', () => {
  it('is offered after a crash and restores whole, dropping a log line the crash cut short', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const log = path.join(userData, 'working', 'p1', 'log.jsonl');
    await appendFile(log, '{"type":"look","at":"2026-12');

    main = handlers();
    expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'p1', name: 'Returns to education' }]);
    expect(await invoke('project:restore', { projectId: 'p1' })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
    expect(await invoke('project:recoverable')).toEqual([]);
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });
    expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual([...entries, look]);
  });

  describe('after a power cut kept a lock’s or a row’s line and lost its look’s (5.11, rule 5)', () => {
    const own = { at: at(9), runId: 'A', threadId: 't1' };
    const LOCK: LogEntry = { type: 'lock', ...own, openCards: [] };
    const ROW: LogEntry = { type: 'robustness', ...own, lockedRunId: 'B' };
    const LOOK: LogEntry = { type: 'look', ...own };
    const file = () => path.join(userData, 'working', 'p1', 'log.jsonl');
    const line = (entry: LogEntry) => `${JSON.stringify(entry)}\n`;

    it.each([
      ['a lock', LOCK, ''],
      ['a row', ROW, ''],
      ['a lock and part of its look', LOCK, '{"type":"look","at":"2026-12'],
    ])('drops %s, whose result never showed, and the next entry starts clean', async (_what, entry, part) => {
      const { entries } = await started();
      await appendFile(file(), line(entry) + part);
      main = handlers();
      expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual(entries);
      expect(lines(await readFile(file()))).toEqual(entries);
      await invoke('project:appendLog', { projectId: 'p1', entries: [LOCK, LOOK] });
      expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual([...entries, LOCK, LOOK]);
    });

    it.each([
      ['a lock', LOCK],
      ['a row', ROW],
    ])('keeps %s of a run looked at before, which writes no look of its own', async (_what, entry) => {
      const { entries } = await started();
      await invoke('project:appendLog', { projectId: 'p1', entries: [LOOK, entry] });
      main = handlers();
      expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual([...entries, LOOK, entry]);
    });

    it('goes by the run’s own look, and cuts at the right byte whatever the log’s letters', async () => {
      const { entries } = await started();
      const others: LogEntry[] = [{ type: 'lock', at: at(8), runId: 'B', threadId: 't1', openCards: [], reason: 'löner påverkas' }, { type: 'look', at: at(8), runId: 'B', threadId: 't1' }];
      await invoke('project:appendLog', { projectId: 'p1', entries: others });
      await appendFile(file(), line(LOCK));
      const copy = await readFile(file());
      main = handlers();
      expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual([...entries, ...others]);
      expect(lines(await readFile(file()))).toEqual([...entries, ...others]);
      await writeFile(file(), copy);
      await invoke('project:appendLog', { projectId: 'p1', entries: [LOCK, LOOK] });
      expect(lines(await readFile(file()))).toEqual([...entries, ...others, LOCK, LOOK]);
    });

    it('drops one a failed append left behind before the next append, so no later entry follows a lock with no look', async () => {
      const { entries } = await started();
      await appendFile(file(), line(LOCK));
      await invoke('project:appendLog', { projectId: 'p1', entries: [ROW, LOOK] });
      expect(lines(await readFile(file()))).toEqual([...entries, ROW, LOOK]);
    });
  });

  it('restores instead of overwriting when a crashed project’s file is opened', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });

    main = handlers();
    const opened = await invoke('project:open', { path: file, groupId: null, versions });
    expect(opened.log.at(-1)).toEqual(look);
    expect(opened.warnings).toEqual(['Ceteris restored the changes made to this project before it last closed unexpectedly.']);
    expect(projects.isOpen()).toBe(true);
    expect((await invoke('project:recent')).map((r) => r.id)).toEqual(['p1']);
  });

  it('is kept as a separate project with no file when another file of the project is opened, which opens as itself', async () => {
    const group = await invoke('groups:create', { name: 'Dissertation' });
    const { project, entries } = await started('p1', group.id);
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });
    await appendFile(path.join(userData, 'working', 'p1', 'log.jsonl'), '{"type":"look","at":"2026-12');
    const log = await readFile(path.join(userData, 'working', 'p1', 'log.jsonl'));
    const saved = await readFile(file);

    main = handlers();
    const opened = await invoke('project:open', { path: other, groupId: null, versions });
    expect(opened).toMatchObject({ project, path: other, log: entries });
    expect(opened.warnings).toEqual([KEPT]);
    const kept = (await invoke('project:recent')).find((r) => r.id !== 'p1');
    expect(kept).toMatchObject({ path: null, name: 'Returns to education' });
    expect(await readFile(path.join(userData, 'working', kept?.id ?? '', 'log.jsonl'))).toEqual(log);
    expect((await invoke('groups:list'))[0]?.projects.sort()).toEqual(['p1', kept?.id].sort());
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await invoke('project:restore', { projectId: kept?.id ?? '' })).toMatchObject({ path: null, log: [...entries, look] });
    await invoke('project:close', { projectId: kept?.id ?? '', file: { analysis: noScripts, versions }, place: null });
    expect(await readFile(file)).toEqual(saved);
  });

  it('is kept once when the same crash is left again: the copy already kept is the one, and another file opens as itself', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:appendLog', { projectId: 'p1', entries: [{ type: 'look', at: at(9), runId: 'A', threadId: 't1' }] });
    const stale = path.join(userData, 'working', 'p1');
    // A dataset loaded after the copy left this file behind, which only the copy holds.
    await mkdir(path.join(stale, 'data', 'd'.repeat(64)));
    await writeFile(path.join(stale, 'data', 'd'.repeat(64), 'later.csv'), 'x\n1\n');
    const crash = path.join(dir, 'crash');
    await cp(stale, crash, { recursive: true });

    main = handlers();
    await invoke('project:open', { path: other, groupId: null, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const kept = (await invoke('project:recent')).find((r) => r.id !== 'p1')?.id ?? '';
    const keptLog = await readFile(path.join(userData, 'working', kept, 'log.jsonl'));
    await cp(crash, stale, { recursive: true });

    main = handlers();
    const opened = await invoke('project:open', { path: other, groupId: null, versions });
    expect(opened).toMatchObject({ project: { id: 'p1' }, path: other, warnings: [KEPT] });
    expect((await readdir(path.join(userData, 'working'))).sort()).toEqual(['p1', kept].sort());
    expect((await invoke('project:recent')).filter((r) => r.id !== 'p1').map((r) => r.id)).toEqual([kept]);
    expect(await readFile(path.join(userData, 'working', kept, 'log.jsonl'))).toEqual(keptLog);
    expect(await readdir(path.join(stale, 'data'))).toEqual([hash]);
  });

  it('refuses the open and changes nothing when the folder its copy would be kept in holds something else', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:appendLog', { projectId: 'p1', entries: [{ type: 'look', at: at(9), runId: 'A', threadId: 't1' }] });
    const stale = path.join(userData, 'working', 'p1');
    const crash = path.join(dir, 'crash');
    await cp(stale, crash, { recursive: true });

    main = handlers();
    await invoke('project:open', { path: other, groupId: null, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const kept = (await invoke('project:recent')).find((r) => r.id !== 'p1')?.id ?? '';
    await appendFile(path.join(userData, 'working', kept, 'log.jsonl'), `${JSON.stringify({ type: 'look', at: at(10), runId: 'A', threadId: 't1' })}\n`);
    await cp(crash, stale, { recursive: true });
    const before = await Promise.all(['recipe.json', 'where.json', 'log.jsonl'].map((name) => readFile(path.join(stale, name))));
    const list = await readFile(path.join(userData, 'projects.json'));

    main = handlers();
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toThrow(
      `Ceteris can’t keep the unsaved copy in ${stale} apart, because ${path.join(userData, 'working', kept)} is already there and holds something else. Nothing was changed.`,
    );
    expect(await Promise.all(['recipe.json', 'where.json', 'log.jsonl'].map((name) => readFile(path.join(stale, name))))).toEqual(before);
    expect(await readFile(path.join(userData, 'projects.json'))).toEqual(list);
  });

  it('restores when its own file is opened by another spelling of its path, such as through a symlinked folder', async () => {
    await started();
    await mkdir(path.join(dir, 'real'));
    await symlink(path.join(dir, 'real'), path.join(dir, 'link'));
    const file = path.join(dir, 'real', 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });

    main = handlers();
    const opened = await invoke('project:open', { path: path.join(dir, 'link', 'returns.ctrs'), groupId: null, versions });
    expect(opened.log.at(-1)).toEqual(look);
    expect(opened.warnings).toEqual(['Ceteris restored the changes made to this project before it last closed unexpectedly.']);
    expect((await invoke('project:recent')).map((r) => r.id)).toEqual(['p1']);
  });

  it('keeps one copy apart however often the open is retried after a step fails', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:appendLog', { projectId: 'p1', entries: [{ type: 'look', at: at(9), runId: 'A', threadId: 't1' }] });

    main = handlers();
    const list = path.join(userData, 'projects.json');
    let failed = false;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to === list && !failed) {
        failed = true;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return fs.rename(from, to);
    });
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toThrow('disk full');
    vi.mocked(rename).mockImplementation(fs.rename);
    await invoke('project:open', { path: other, groupId: null, versions });
    expect(await readdir(path.join(userData, 'working'))).toHaveLength(2);
    expect((await invoke('project:recent')).filter((r) => r.id !== 'p1')).toHaveLength(1);
  });

  it('leaves no copy when an open that unpacked its file can’t be listed, so a newer file opens and closes as itself', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const freeDisk = writesFail(list());
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    // Its folder can stay behind: what is left is unlinked, so it can't open in place of the file.
    const release = removalsFail('p1', 'recipe.json');
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    release();
    freeDisk();
    expect(projects.isOpen()).toBe(false);
    await renamedElsewhere(file, 'Newer');
    expect((await invoke('project:open', { path: file, groupId: null, versions })).project.name).toBe('Newer');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await nameIn(file)).toBe('Newer');
  });

  it('removes the copy a failed open unpacked', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const freeDisk = writesFail(list());
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    freeDisk();
    expect(await copies()).toEqual([]);
  });

  it('a failed open unpacked stays when a restore of the project gets there first, open and linked to its file', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const restoring = Promise.withResolvers<ChannelOutput<'project:restore'>>();
    let failed = false;
    vi.mocked(rename).mockImplementation((from, to) => {
      if (to !== list() || failed) return fs.rename(from, to);
      failed = true;
      restoring.resolve(invoke('project:restore', { projectId: 'p1' }));
      return Promise.reject(new Error('no space left'));
    });
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    expect(await restoring.promise).toMatchObject({ project, path: file });
    expect(await copies()).toEqual(['p1']);
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await nameIn(file)).toBe('Wages');
  });

  it('is removed when an open can’t finish unpacking it', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const freeDisk = writesFail(path.join(userData, 'working', 'p1', 'where.json'));
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    freeDisk();
    expect(await copies()).toEqual([]);
  });

  it('survives a failed open of its file with its unsaved work, and is still offered back', async () => {
    const { entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });

    main = handlers();
    const freeDisk = writesFail(list());
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toMatchObject({ message: 'no space left' });
    freeDisk();
    expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'p1' }]);
    expect(await invoke('project:restore', { projectId: 'p1' })).toMatchObject({ path: file, log: [...entries, look] });
  });

  it('with unsaved work is never unpacked over when the disk can’t say whether it is there, and restores once it can', async () => {
    const { entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
    await invoke('project:appendLog', { projectId: 'p1', entries: [look] });
    const copy = () => Promise.all(['recipe.json', 'where.json', 'log.jsonl', 'results.json'].map((name) => readFile(path.join(userData, 'working', 'p1', name))));
    const before = await copy();

    main = handlers();
    checkFails('p1');
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow(UNCHECKED);
    expect(projects.isOpen()).toBe(false);
    expect(await copy()).toEqual(before);
    expect(await invoke('project:open', { path: file, groupId: null, versions })).toMatchObject({
      log: [...entries, look],
      warnings: ['Ceteris restored the changes made to this project before it last closed unexpectedly.'],
    });
  });

  it('of a project with no file survives a failed open of a file holding the same, still with no file', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    const freeDisk = writesFail(list());
    saveTo(file);
    await expect(invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions })).rejects.toThrow('Ceteris wrote returns.ctrs');
    freeDisk();
    await invoke('project:close', { projectId: 'p1', file: null, place: null });
    const full = writesFail(list());
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow('no space left');
    full();
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null }]);
    expect(await copies()).toEqual(['p1']);
    expect(await invoke('project:restore', { projectId: 'p1' })).toMatchObject({ project, path: null, log: entries });
  });

  /** A copy with unsaved work left by a crash, and a colleague's file of the same project. */
  async function crashed() {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:appendLog', { projectId: 'p1', entries: [{ type: 'look', at: at(9), runId: 'A', threadId: 't1' }] });
    main = handlers();
    return other;
  }

  it('is said to be kept apart when the open that kept it can’t be listed, after why the open failed', async () => {
    const other = await crashed();
    secondListWriteFails();
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toMatchObject({ message: `no space left. ${KEPT}` });
    expect((await invoke('project:recent')).find((r) => r.id !== 'p1')).toMatchObject({ path: null, name: 'Returns to education' });
  });

  it('is said where it was moved when it can’t be read and the open that moved it can’t unpack its file', async () => {
    const other = await crashed();
    await writeFile(path.join(userData, 'working', 'p1', 'recipe.json'), '{"id":');
    writesFail(path.join(userData, 'working', 'p1', 'results.json'));
    const failure: unknown = await invoke('project:open', { path: other, groupId: null, versions }).catch((error: unknown) => error);
    const [aside = ''] = await copies();
    expect(failure).toMatchObject({
      message: `no space left. An unsaved copy of this project in Ceteris couldn’t be read, so Ceteris moved it aside as it was, to ${path.join(userData, 'working', aside)}.`,
    });
    expect(await readFile(path.join(userData, 'working', aside, 'recipe.json'), 'utf8')).toBe('{"id":');
  });

  it.each([1, 2])('stays as it was when read %i of its recipe fails as another file opens, and is kept apart once it can be read', async (nth) => {
    const other = await crashed();
    const copy = () => Promise.all(['recipe.json', 'where.json', 'log.jsonl', 'results.json'].map((name) => readFile(path.join(userData, 'working', 'p1', name))));
    const [before, listed] = [await copy(), await readFile(list())];
    recipeReadFails('p1', nth);
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toThrow(UNCHECKED);
    expect(projects.isOpen()).toBe(false);
    expect(await copies()).toEqual(['p1']);
    expect(await copy()).toEqual(before);
    expect(await readFile(list())).toEqual(listed);

    expect(await invoke('project:open', { path: other, groupId: null, versions })).toMatchObject({ path: other, warnings: [KEPT] });
    const kept = (await invoke('project:recent')).find((r) => r.id !== 'p1')?.id ?? '';
    expect((await copies()).sort()).toEqual(['p1', kept].sort());
    expect(await readFile(path.join(userData, 'working', kept, 'log.jsonl'))).toEqual(before[2]);
    expect((await invoke('project:restore', { projectId: kept })).project.id).toBe(kept);
  });

  /** A crashed copy of returns.ctrs named Wages, already kept apart when a colleague's file was opened, left again. */
  async function leftAgain() {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    const stale = path.join(userData, 'working', 'p1');
    const crash = path.join(dir, 'crash');
    await cp(stale, crash, { recursive: true });
    main = handlers();
    await invoke('project:open', { path: other, groupId: null, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await cp(crash, stale, { recursive: true });
    main = handlers();
    return { file, other, stale };
  }

  it('already kept apart doesn’t stop another file from opening when it can’t be removed', async () => {
    const { other } = await leftAgain();
    removalsFail('p1', 'recipe.json');
    await expect(invoke('project:open', { path: other, groupId: null, versions })).resolves.toMatchObject({
      project: { name: 'Returns to education' },
      path: other,
      warnings: [KEPT.replace('Returns to education', 'Wages')],
    });
  });

  it('already kept apart is never said to hold something else when only its recipe couldn’t be read', async () => {
    const { other } = await leftAgain();
    const kept = (await copies()).find((id) => id !== 'p1') ?? '';
    recipeReadFails(kept, 1);
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toThrow(UNCHECKED);
    await expect(invoke('project:open', { path: other, groupId: null, versions })).resolves.toMatchObject({ path: other });
    expect((await copies()).sort()).toEqual(['p1', kept].sort());
  });

  it.each([
    ['recipe.json', 'other'],
    ['where.json', 'file'],
  ] as const)('already kept apart never opens in place of a file when the app stops as it unpacks over it, at %s', async (name, opens) => {
    const paths = await leftAgain();
    const release = removalsFail('p1', 'recipe.json');
    // From this write on nothing on disk changes, as if the app had been killed.
    vi.mocked(rename).mockImplementation((from, to) => {
      if (to !== path.join(paths.stale, name)) return fs.rename(from, to);
      vi.mocked(rm).mockRejectedValue(new Error('killed'));
      return Promise.reject(new Error('killed'));
    });
    await expect(invoke('project:open', { path: paths.other, groupId: null, versions })).rejects.toThrow('killed');
    vi.mocked(rename).mockImplementation(fs.rename);
    release();
    main = handlers();
    await renamedElsewhere(paths[opens], 'Newer');
    expect((await invoke('project:open', { path: paths[opens], groupId: null, versions })).project.name).toBe('Newer');
  });

  it('keeps one copy apart when a move stopped midway is redone', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    await invoke('project:appendLog', { projectId: 'p1', entries: [{ type: 'look', at: at(9), runId: 'A', threadId: 't1' }] });

    main = handlers();
    const stale = path.join(userData, 'working', 'p1');
    let failed = false;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (from === stale && !failed) {
        failed = true;
        throw Object.assign(new Error('the app was stopped'), { code: 'EINTR' });
      }
      return fs.rename(from, to);
    });
    await expect(invoke('project:open', { path: other, groupId: null, versions })).rejects.toThrow('the app was stopped');
    vi.mocked(rename).mockImplementation(fs.rename);
    await invoke('project:open', { path: other, groupId: null, versions });
    expect(await readdir(path.join(userData, 'working'))).toHaveLength(2);
    expect((await invoke('project:recent')).filter((r) => r.id !== 'p1')).toHaveLength(1);
  });

  it('is kept apart byte for byte when its data can’t be read and another file of the project is opened, which opens as itself', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    const stale = path.join(userData, 'working', 'p1');
    await writeFile(path.join(stale, 'data', hash, 'wage1.csv'), 'wage,lwage,educ,exper\n9.99,2.302,16,2\n');
    await appendFile(path.join(stale, 'log.jsonl'), '{"type":"look","at":"2026-12');
    const log = await readFile(path.join(stale, 'log.jsonl'));

    main = handlers();
    const opened = await invoke('project:open', { path: other, groupId: null, versions });
    expect(opened).toMatchObject({ project, path: other, log: entries, warnings: [KEPT] });
    const kept = (await invoke('project:recent')).find((r) => r.id !== 'p1')?.id ?? '';
    expect(await readFile(path.join(userData, 'working', kept, 'log.jsonl'))).toEqual(log);

    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(JSON.parse(text((await unzipped(other))['recipe.json']))).toMatchObject({ id: 'p1' });
    expect((await invoke('project:restore', { projectId: kept })).project.id).toBe(kept);
    await expect(invoke('project:readData', { projectId: kept, hash })).rejects.toThrow('wage1.csv no longer matches its SHA-256 hash');
  });

  it('is moved aside unchanged when even its recipe can’t be read, and another file of the project opens as itself', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const other = path.join(dir, 'returns from a colleague.ctrs');
    await writeFile(other, await readFile(file));
    const stale = path.join(userData, 'working', 'p1');
    await writeFile(path.join(stale, 'recipe.json'), '{"id":');
    const log = await readFile(path.join(stale, 'log.jsonl'));

    main = handlers();
    const opened = await invoke('project:open', { path: other, groupId: null, versions });
    expect(opened).toMatchObject({ project, path: other });
    const aside = (await readdir(path.join(userData, 'working'))).find((id) => id !== 'p1') ?? '';
    expect(opened.warnings).toEqual([
      `An unsaved copy of this project in Ceteris couldn’t be read, so Ceteris moved it aside as it was, to ${path.join(userData, 'working', aside)}.`,
    ]);
    expect(await readFile(path.join(userData, 'working', aside, 'recipe.json'), 'utf8')).toBe('{"id":');
    expect(await readFile(path.join(userData, 'working', aside, 'log.jsonl'))).toEqual(log);
  });

  it('is checked on open as a file is: one an earlier build left is offered as refused, and neither restores nor opens', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await writeFile(path.join(userData, 'working', 'p1', 'results.json'), earlierResults());
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    main = handlers();
    expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'p1', name: 'Returns to education', refused: EARLIER }]);
    await expect(invoke('project:restore', { projectId: 'p1' })).rejects.toThrow(EARLIER);
    await expect(invoke('project:open', { path: file, groupId: null, versions })).rejects.toThrow(EARLIER);
    expect(projects.isOpen()).toBe(false);
  });

  it('has a change saved though the list couldn’t take it, and the list catches up with the next one', async () => {
    const { project } = await started();
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    const fixed = writesFail(list());
    await expect(invoke('project:write', { project: { ...project, name: 'Renamed' } })).resolves.toBeUndefined();
    fixed();
    expect(JSON.parse(await readFile(path.join(userData, 'working', 'p1', 'recipe.json'), 'utf8'))).toMatchObject({ name: 'Renamed' });
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Returns to education' }]);
    await invoke('project:write', { project: { ...project, name: 'Renamed' } });
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Renamed' }]);
  });

  it('says in plain words why a change, a dataset or a model’s results couldn’t be written to it (5.11)', async () => {
    const { project, entries } = await started();
    const fixed = writesFail(path.join(userData, 'working', 'p1', 'recipe.json'));
    await expect(invoke('project:write', { project })).rejects.toThrow(/^the disk is full$/);
    fixed();
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' }));
    await expect(invoke('project:appendLog', { projectId: 'p1', entries })).rejects.toThrow(/^Ceteris isn’t allowed to write there$/);
    const other = Buffer.from('y\n1\n');
    const otherHash = sha(other);
    writesFail(path.join(userData, 'working', 'p1', 'data', otherHash, 'other.csv'));
    await expect(invoke('project:addData', { projectId: 'p1', hash: otherHash, name: 'other.csv', bytes: other })).rejects.toThrow(/^the disk is full$/);
    writesFail(path.join(userData, 'working', 'p1', 'results.json'));
    await expect(invoke('project:recordResults', { projectId: 'p1', runId: 'A', results })).rejects.toThrow(/^the disk is full$/);
  });

  it('is changed only for the open project, and only with bytes that match their hash', async () => {
    await started();
    const other = createProject({ id: 'p2', name: 'Other', track: 'data-first', now: at(0) });
    await expect(invoke('project:write', { project: other })).rejects.toThrow('isn’t open');
    await expect(invoke('project:addData', { projectId: 'p1', hash: 'e'.repeat(64), name: 'x.csv', bytes: csv })).rejects.toThrow('don’t match');
    await expect(invoke('project:addData', { projectId: 'p1', hash, name: '../x.csv', bytes: csv })).rejects.toThrow('plain file name');
    await expect(invoke('project:create', { project: { ...other, id: '../escape' }, groupId: null, entries: [] })).rejects.toThrow('project id');
  });

  it('refuses to read a dataset whose bytes were changed in the working copy, naming it', async () => {
    await started();
    await writeFile(path.join(userData, 'working', 'p1', 'data', hash, 'wage1.csv'), 'wage,lwage,educ,exper\n9.99,2.302,16,2\n');
    await expect(invoke('project:readData', { projectId: 'p1', hash })).rejects.toThrow('wage1.csv no longer matches its SHA-256 hash');
  });

  it('is never started over: creating a project whose id has a working copy is refused and changes nothing', async () => {
    const { project, entries } = await started();
    const group = await invoke('groups:create', { name: 'Dissertation' });
    main = handlers();
    const again = createProject({ id: 'p1', name: 'Untitled', track: 'question-first', now: at(5) });
    await expect(invoke('project:create', { project: again, groupId: group.id, entries: [] })).rejects.toThrow('already has a working copy');
    expect(projects.isOpen()).toBe(false);
    expect(await invoke('groups:list')).toEqual([group]);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', name: 'Returns to education' }]);
    expect(await invoke('project:restore', { projectId: 'p1' })).toEqual({ project, path: null, log: entries, warnings: [], place: null });
  });
});

describe('closing and quitting', () => {
  it('keeps a project with no file whole, in the list and out of the restore offers, and asks nothing', async () => {
    const group = await invoke('groups:create', { name: 'Dissertation' });
    const { project, entries } = await started('p1', group.id);
    const place = { screen: 'estimand' as const, threadId: 't1', step: 'model' as const };
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place });
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(projects.isOpen()).toBe(false);

    main = handlers();
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null, name: 'Returns to education', stage: 'datasets', datasets: [{ hash, name: 'wage1.csv' }] }]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'] }]);
    expect(await invoke('project:recoverable')).toEqual([]);
    expect(await invoke('project:restore', { projectId: 'p1' })).toEqual({ project, path: null, log: entries, warnings: [], place });
    expect(new Uint8Array(await invoke('project:readData', { projectId: 'p1', hash }))).toEqual(csv);
  });

  it('is in the list from its first moment, and after a crash is simply there with no restore offer', async () => {
    await invoke('project:create', { project: createProject({ id: 'p1', name: 'Untitled', track: 'question-first', now: at(0) }), groupId: null, entries: [] });
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null, name: 'Untitled' }]);
    await started('p2');
    main = handlers();
    expect((await invoke('project:recent')).map((r) => r.id).sort()).toEqual(['p1', 'p2']);
    expect(await invoke('project:recoverable')).toEqual([]);
    expect((await invoke('project:restore', { projectId: 'p2' })).project).toEqual(story('p2').project);
  });

  it('offers a working copy no list entry knows, so a lost list never hides a project', async () => {
    await started();
    await rm(path.join(userData, 'projects.json'), { force: true });
    main = handlers();
    expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'p1', name: 'Returns to education' }]);
    await invoke('project:restore', { projectId: 'p1' });
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null }]);
  });

  it('is safe twice: a second close of the same project changes nothing', async () => {
    await started();
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null }]);
  });

  it('writes a linked project’s file with no question, and drops its working copy only once the file is written', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    await invoke('project:close', { projectId: 'p1', file: { analysis: { python: 'closed\n', helper: '', stata: '' }, versions }, place: null });
    expect(dialog.showSaveDialog).toHaveBeenCalledTimes(1);
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    const files = await unzipped(file);
    expect(JSON.parse(text(files['recipe.json']))).toMatchObject({ name: 'Wages' });
    expect(text(files['analysis.py'])).toBe('closed\n');
    expect(await readdir(path.join(userData, 'working'))).toEqual([]);
  });

  it('never offers or restores a working copy whose removal stopped midway: its file opens as written', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const copy = path.join(userData, 'working', 'p1');
    // Removing the copy stops part-way: its data is gone, the rest is not.
    vi.mocked(rm).mockImplementation(async (target, options) => {
      if (target !== copy) return fs.rm(target, options);
      await fs.rm(path.join(copy, 'data'), { recursive: true });
      throw new Error('busy');
    });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(projects.isOpen()).toBe(false);
    vi.mocked(rm).mockReset();

    main = handlers();
    expect(await invoke('project:recoverable')).toEqual([]);
    expect(await invoke('project:open', { path: file, groupId: null, versions })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
    expect(new Uint8Array(await invoke('project:readData', { projectId: 'p1', hash }))).toEqual(csv);
  });

  it('fails the save and keeps the working copy and the old file when the log can’t be read, never writing it empty', async () => {
    const { entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const before = await readFile(file);
    const log = path.join(userData, 'working', 'p1', 'log.jsonl');
    // The read of the log's bytes for the file fails as a scanner holding it would; the earlier read as text succeeds.
    vi.mocked(readFile).mockImplementation((async (target: string, encoding?: BufferEncoding) => {
      if (encoding !== undefined) return fs.readFile(target, encoding);
      if (target === log) throw Object.assign(new Error('i/o error'), { code: 'EIO' });
      return fs.readFile(target);
    }) as typeof readFile);
    await expect(invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null })).rejects.toThrow(`Ceteris couldn’t write returns.ctrs: ${UNCHECKED} Your work is safe`);
    vi.mocked(readFile).mockReset();
    vi.mocked(readFile).mockImplementation(fs.readFile);

    expect(projects.isOpen()).toBe(true);
    expect(await readFile(file)).toEqual(before);
    expect((await invoke('project:restore', { projectId: 'p1' })).log).toEqual(entries);
  });

  it('refuses to close a linked project without its script, leaving the file and the working copy as they were', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const before = await readFile(file);
    await expect(invoke('project:close', { projectId: 'p1', file: null, place: null })).rejects.toThrow('Ceteris didn’t write returns.ctrs: the close came without its script.');
    expect(projects.isOpen()).toBe(true);
    expect(await readFile(file)).toEqual(before);
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
  });

  it('keeps the project open with its working copy when the file can’t be written, and says to use Save As', async () => {
    const { project } = await started();
    const file = path.join(dir, 'gone', 'returns.ctrs');
    await mkdir(path.dirname(file));
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    await rm(path.dirname(file), { recursive: true });
    await expect(invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null })).rejects.toThrow(
      /couldn’t write returns\.ctrs: its folder is gone\. .*Save As/,
    );
    expect(projects.isOpen()).toBe(true);
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
    expect((await invoke('project:restore', { projectId: 'p1' })).project.name).toBe('Wages');
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: file, name: 'Wages' }]);

    const elsewhere = path.join(dir, 'elsewhere.ctrs');
    saveTo(elsewhere);
    await invoke('project:save', { projectId: 'p1', as: true, analysis: noScripts, versions });
    expect(JSON.parse(text((await unzipped(elsewhere))['recipe.json']))).toMatchObject({ name: 'Wages' });
  });

  it.each(['with a file', 'with no file'])('keeps a project %s open, its working copy whole, when the list can’t be written, and closes it when asked again', async (kind) => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    const linked = kind === 'with a file';
    if (linked) {
      saveTo(file);
      await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    }
    const close = () => invoke('project:close', { projectId: 'p1', file: linked ? { analysis: noScripts, versions } : null, place: null });
    const freeDisk = writesFail(list());
    await expect(close()).rejects.toThrow(
      `Ceteris ${linked ? 'wrote returns.ctrs, but ' : ''}couldn’t update its own records: the disk is full. Your project is still open, with all your work: close it again.`,
    );
    freeDisk();
    expect(projects.isOpen()).toBe(true);
    expect(await copies()).toEqual(['p1']);
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    await close();
    expect(projects.isOpen()).toBe(false);
    const reopened = linked ? await invoke('project:open', { path: file, groupId: null, versions }) : await invoke('project:restore', { projectId: 'p1' });
    expect(reopened).toMatchObject({ project: { name: 'Wages' }, log: entries });
  });

  it('keeps a project open when the list takes its entry but not the step it closed at', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const close = () => invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: { screen: 'estimand', threadId: 't1', step: 'model' } });
    const freeDisk = secondListWriteFails();
    await expect(close()).rejects.toThrow('no space left');
    freeDisk();
    expect(projects.isOpen()).toBe(true);
    await invoke('project:write', { project });
    await close();
    expect(await copies()).toEqual([]);
  });

  it('opens the file, changed elsewhere or not, after a close whose working copy couldn’t be removed', async () => {
    const { project, entries } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const close = async () => {
      const release = removalsFail('p1', 'recipe.json');
      await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
      release();
      expect(projects.isOpen()).toBe(false);
      expect(await copies()).toContain('p1');
      main = handlers();
      expect(await invoke('project:recoverable')).toEqual([]);
    };
    await close();
    expect(await invoke('project:open', { path: file, groupId: null, versions })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
    expect(await copies()).toEqual(['p1']);
    expect(await invoke('project:recent')).toHaveLength(1);

    await close();
    await renamedElsewhere(file, 'Newer');
    expect((await invoke('project:open', { path: file, groupId: null, versions })).project.name).toBe('Newer');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await nameIn(file)).toBe('Newer');
  });

  it('keeps a project open and linked when its copy can’t be unlinked, and closes it when asked again', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const close = () => invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    const release = removalsFail('p1', 'where.json');
    await expect(close()).rejects.toThrow(
      'Ceteris wrote returns.ctrs, but couldn’t update its own records: another program has the file open. Your project is still open, with all your work: close it again.',
    );
    release();
    expect(projects.isOpen()).toBe(true);
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    await close();
    expect(await nameIn(file)).toBe('Wages');
    expect(await copies()).toEqual([]);
  });

  it('opens nothing when a restored project’s last step can’t be read, so it can be tried again', async () => {
    const { project } = await started();
    await invoke('project:close', { projectId: 'p1', file: null, place: null });
    let listed = false;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      await fs.rename(from, to);
      listed ||= to === list();
    });
    vi.mocked(readFile).mockImplementation(((target: string, ...rest: []) => (listed && target === list() ? Promise.reject(new Error('i/o error')) : fs.readFile(target, ...rest))) as typeof readFile);
    await expect(invoke('project:restore', { projectId: 'p1' })).rejects.toThrow('i/o error');
    expect(projects.isOpen()).toBe(false);
    vi.mocked(rename).mockImplementation(fs.rename);
    vi.mocked(readFile).mockImplementation(fs.readFile);
    expect((await invoke('project:restore', { projectId: 'p1' })).project).toEqual(project);
  });

  it.each([`data/${hash}/wage1.csv`, 'log.jsonl', 'recipe.json'])('makes nothing of a new project whose %s can’t be written, in the list, a group or on disk, so it can be tried again (5.11)', async (part) => {
    const group = await invoke('groups:create', { name: 'Wages' });
    const { project, entries } = story('p1');
    const data = { hash, name: 'wage1.csv', bytes: csv };
    const freeDisk = writesFail(path.join(userData, 'working', 'p1', part));
    await expect(invoke('project:create', { project, groupId: group.id, entries, data })).rejects.toThrow(/^the disk is full$/);
    expect(projects.isOpen()).toBe(false);
    expect(await invoke('project:recent')).toEqual([]);
    expect(await invoke('groups:list')).toEqual([group]);
    expect(await readdir(path.join(userData, 'working'))).toEqual([]);
    freeDisk();
    await invoke('project:create', { project, groupId: group.id, entries, data });
    expect(await invoke('project:readData', { projectId: 'p1', hash })).toEqual(Buffer.from(csv));
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'] }]);
    await invoke('project:close', { projectId: 'p1', file: null, place: null });
    expect(await invoke('project:restore', { projectId: 'p1' })).toMatchObject({ project, log: entries });
  });

  it.each([`data/${hash}/wage1.csv`, 'log.jsonl'])('never lists a new project whose %s couldn’t be written, even when its folder can’t go (5.11)', async (part) => {
    const project = createProject({ id: 'p1', name: 'wage1', track: 'data-first', now: at(0) });
    writesFail(path.join(userData, 'working', 'p1', ...part.split('/')));
    vi.mocked(rm).mockImplementation((target, options) => (String(target).endsWith('.tmp') ? fs.rm(target, options) : Promise.reject(new Error('busy'))));
    await expect(invoke('project:create', { project, groupId: null, entries: [], data: { hash, name: 'wage1.csv', bytes: csv } })).rejects.toThrow(/^the disk is full$/);
    vi.mocked(rm).mockImplementation(fs.rm);
    main = handlers();
    expect(await invoke('project:recoverable')).toEqual([]);
    expect(await invoke('project:recent')).toEqual([]);
  });

  it('opens nothing when a new project or a restored one can’t be listed, so either can be tried again', async () => {
    const created = createProject({ id: 'p1', name: 'Untitled', track: 'question-first', now: at(0) });
    let freeDisk = writesFail(list());
    await expect(invoke('project:create', { project: created, groupId: null, entries: [] })).rejects.toThrow(/^the disk is full$/);
    expect(projects.isOpen()).toBe(false);
    expect(await invoke('project:recoverable')).toEqual([]);
    freeDisk();
    await invoke('project:create', { project: created, groupId: null, entries: [] });

    main = handlers();
    freeDisk = writesFail(list());
    await expect(invoke('project:restore', { projectId: 'p1' })).rejects.toThrow('no space left');
    expect(projects.isOpen()).toBe(false);
    freeDisk();
    expect((await invoke('project:restore', { projectId: 'p1' })).project).toEqual(created);
  });
});

describe('deleting a project with no file', () => {
  it('asks first, naming the project, with Cancel the default, and on Cancel keeps everything', async () => {
    const group = await invoke('groups:create', { name: 'Dissertation' });
    await started('p1', group.id);
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    answer(1);
    expect(await invoke('project:confirmDelete', { projectId: 'p1' })).toBe(false);
    await expect(invoke('project:delete', { projectId: 'p1' })).rejects.toThrow('only once you confirm it');
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Delete “Returns to education”?', detail: expect.stringContaining('can’t be undone') as unknown, buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 }),
    );
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1' }]);

    answer(0);
    expect(await invoke('project:confirmDelete', { projectId: 'p1' })).toBe(true);
    await invoke('project:delete', { projectId: 'p1' });
    expect(await readdir(path.join(userData, 'working'))).toEqual([]);
    expect(await invoke('project:recent')).toEqual([]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: [] }]);
  });

  it('is asked of the open project, which stays as it is until it is closed', async () => {
    await started('p1');
    answer(0);
    expect(await invoke('project:confirmDelete', { projectId: 'p1' })).toBe(true);
    await expect(invoke('project:delete', { projectId: 'p1' })).rejects.toThrow('close it before deleting');
    expect(await readdir(path.join(userData, 'working'))).toEqual(['p1']);
  });

  it('is remembered for each project, so asking about another while one still closes loses neither answer', async () => {
    await started('p1');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await started('p2');
    await invoke('project:close', { projectId: 'p2', file: { analysis: noScripts, versions }, place: null });
    for (const projectId of ['p1', 'p2']) {
      answer(0);
      await invoke('project:confirmDelete', { projectId });
    }
    for (const projectId of ['p1', 'p2']) await invoke('project:delete', { projectId });
    expect(await invoke('project:recent')).toEqual([]);
  });

  it('is refused once a save after the question has given the project a file', async () => {
    await started('p1');
    answer(0);
    await invoke('project:confirmDelete', { projectId: 'p1' });
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await expect(invoke('project:delete', { projectId: 'p1' })).rejects.toThrow('has a file');
    expect(await readFile(file)).toBeTruthy();
  });

  it('is refused for one with a file, asking nothing and keeping it', async () => {
    await started('p1');
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await expect(invoke('project:confirmDelete', { projectId: 'p1' })).rejects.toThrow('has a file');
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(await readFile(file)).toBeTruthy();
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: file }]);
  });
});

describe('project groups', () => {
  const ids = (groups: ProjectGroup[]) => Object.fromEntries(groups.map((g) => [g.name, g.projects]));

  it('are created, renamed and deleted, and deleting one keeps its projects', async () => {
    const thesis = await invoke('groups:create', { name: 'Thesis' });
    const work = await invoke('groups:create', { name: 'Work' });
    await invoke('groups:rename', { groupId: thesis.id, name: 'Dissertation' });
    await started('p1', thesis.id);
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    expect(ids(await invoke('groups:list'))).toEqual({ Dissertation: ['p1'], Work: [] });

    await invoke('groups:delete', { groupId: thesis.id });
    expect(await invoke('groups:list')).toEqual([work]);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: file }]);
    expect(await readFile(file)).toBeTruthy();
    await expect(invoke('groups:rename', { groupId: thesis.id, name: 'Back' })).rejects.toThrow('no longer exists');
  });

  it('hold a project in at most one group, and move it out of all of them', async () => {
    const a = await invoke('groups:create', { name: 'A' });
    const b = await invoke('groups:create', { name: 'B' });
    await invoke('groups:move', { projectId: 'p1', groupId: a.id });
    await invoke('groups:move', { projectId: 'p1', groupId: b.id });
    await invoke('groups:move', { projectId: 'p1', groupId: b.id });
    expect(ids(await invoke('groups:list'))).toEqual({ A: [], B: ['p1'] });
    await invoke('groups:move', { projectId: 'p1', groupId: null });
    expect(ids(await invoke('groups:list'))).toEqual({ A: [], B: [] });
    await expect(invoke('groups:move', { projectId: 'p1', groupId: 'gone' })).rejects.toThrow('no longer exists');
  });

  it('live in the settings folder, never in a project file', async () => {
    const group = await invoke('groups:create', { name: 'Competition cases' });
    await started('p1', group.id);
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    const inside = Object.values(await unzipped(file)).map(text).join('\n');
    expect(inside).not.toContain(group.id);
    expect(inside).not.toContain('Competition cases');
    expect(JSON.parse(await readFile(path.join(userData, 'projects.json'), 'utf8'))).toMatchObject({ groups: [{ ...group, projects: ['p1'] }] });
  });

  it('set an unreadable list aside instead of overwriting it, and start a fresh one', async () => {
    await writeFile(path.join(userData, 'projects.json'), '{"recent": [');
    expect(await invoke('groups:list')).toEqual([]);
    const group = await invoke('groups:create', { name: 'Thesis' });
    expect(await invoke('groups:list')).toEqual([group]);
    const aside = (await readdir(userData)).filter((name) => /^projects\.unreadable-.+\.json$/.test(name));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(userData, aside[0] ?? ''), 'utf8')).toBe('{"recent": [');
  });

  it('keep the recent list’s names current and forget a file without deleting it', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:write', { project: { ...project, name: 'Wages' } });
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Wages' }]);
    await expect(invoke('project:forget', { projectId: 'p1' })).rejects.toThrow('close it before removing');
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await invoke('project:forget', { projectId: 'p1' });
    expect(await invoke('project:recent')).toEqual([]);
    expect(await readFile(file)).toBeTruthy();
  });

  it('never forgets a project with no file, which only Delete project removes', async () => {
    await started();
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await expect(invoke('project:forget', { projectId: 'p1' })).rejects.toThrow('has no file');
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1' }]);
  });
});

describe('the recent list', () => {
  /** The story saved to returns.ctrs and closed, as a project that isn't open. */
  async function closed(groupId: string | null = null) {
    await started('p1', groupId);
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    return file;
  }

  it('records each project’s stage, datasets by name and estimands by question when it is written and closed', async () => {
    const { project } = await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    // toEqual, so a field holding a count or any statistic fails it (rule 5).
    expect(await invoke('project:recent')).toEqual([
      {
        id: 'p1',
        path: file,
        name: 'Returns to education',
        openedAt: expect.any(String) as unknown,
        createdAt: at(0),
        stage: 'datasets',
        datasets: [{ hash, name: 'wage1.csv' }],
        estimands: [{ id: 't1', question: 'What is the effect of education on wages?' }],
      },
    ]);
    const thread = project.threads[0];
    if (!thread) throw new Error('The story has no estimand.');
    const reaching = (...steps: ('model' | 'result')[]) => ({ ...project, threads: [{ ...thread, reached: [...thread.reached, ...steps] }] });
    await invoke('project:write', { project: reaching('model') });
    expect(await invoke('project:recent')).toMatchObject([{ stage: 'specify' }]);
    await invoke('project:write', { project: reaching('model', 'result') });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect(await invoke('project:recent')).toMatchObject([{ stage: 'conclude' }]);
  });

  it('keeps the step a project closed at beside it, never in its file, and hands it back on open', async () => {
    const file = await closed();
    main = handlers();
    await invoke('project:open', { path: file, groupId: null, versions });
    const place = { screen: 'estimand' as const, threadId: 't1', step: 'model' as const };
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place });
    expect(Object.values(await unzipped(file)).map(text).join('\n')).not.toContain('"step"');
    expect((await invoke('project:open', { path: file, groupId: null, versions })).place).toEqual(place);
    // Closed from a screen outside the project, it keeps the step recorded before.
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    expect((await invoke('project:open', { path: file, groupId: null, versions })).place).toEqual(place);
  });

  it('files an imported project in the picked group, and with no group picked leaves it in the group it has', async () => {
    const thesis = await invoke('groups:create', { name: 'Thesis' });
    const work = await invoke('groups:create', { name: 'Work' });
    const file = await closed(thesis.id);
    // A rewrite of the same bytes still replaces the file, so its inode or time changes.
    const untouched = async () => {
      const { ino, mtimeMs } = await stat(file);
      return { bytes: await readFile(file), ino, mtimeMs };
    };
    const before = await untouched();
    await invoke('project:open', { path: file, groupId: null, versions });
    expect(await untouched()).toEqual(before);
    expect((await invoke('groups:list')).find((g) => g.id === thesis.id)?.projects).toEqual(['p1']);
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await invoke('project:open', { path: file, groupId: work.id, versions });
    expect(Object.fromEntries((await invoke('groups:list')).map((g) => [g.name, g.projects]))).toEqual({ Thesis: [], Work: ['p1'] });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    // A group deleted meanwhile stops the import before anything opens.
    await expect(invoke('project:open', { path: file, groupId: 'gone', versions })).rejects.toThrow('no longer exists');
    expect(projects.isOpen()).toBe(false);
  });

  it('files an imported project in the same write that lists it, so none is listed outside the group picked', async () => {
    const [thesis, work] = [await invoke('groups:create', { name: 'Thesis' }), await invoke('groups:create', { name: 'Work' })];
    const file = await closed(thesis.id);
    secondListWriteFails();
    await invoke('project:open', { path: file, groupId: work.id, versions });
    expect(Object.fromEntries((await invoke('groups:list')).map((g) => [g.name, g.projects]))).toEqual({ Thesis: [], Work: ['p1'] });
  });

  it('leaves the project closed when its group goes before it is filed', async () => {
    const thesis = await invoke('groups:create', { name: 'Thesis' });
    const work = await invoke('groups:create', { name: 'Work' });
    const file = await closed(thesis.id);
    const settings = path.join(userData, 'projects.json');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let deleted = false;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (!deleted && to !== settings) {
        deleted = true;
        await invoke('groups:delete', { groupId: work.id });
      }
      await fs.rename(from, to);
    });
    await expect(invoke('project:open', { path: file, groupId: work.id, versions })).rejects.toThrow('no longer exists');
    expect(projects.isOpen()).toBe(false);
    expect(await copies()).toEqual([]);
    await expect(invoke('project:rename', { projectId: 'p1', name: 'Wages' })).resolves.toBeUndefined();
    expect((await invoke('project:open', { path: file, groupId: null, versions })).project.name).toBe('Wages');
  });

  it('leaves the groups as they were when the import fails to unpack', async () => {
    const thesis = await invoke('groups:create', { name: 'Thesis' });
    const work = await invoke('groups:create', { name: 'Work' });
    const file = await closed(thesis.id);
    const settings = path.join(userData, 'projects.json');
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (to !== settings) throw new Error('disk full');
      await fs.rename(from, to);
    });
    await expect(invoke('project:open', { path: file, groupId: work.id, versions })).rejects.toThrow('disk full');
    expect(Object.fromEntries((await invoke('groups:list')).map((g) => [g.name, g.projects]))).toEqual({ Thesis: ['p1'], Work: [] });
    expect(projects.isOpen()).toBe(false);
  });
});

describe('renaming a project that isn’t open', () => {
  async function closed() {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: { python: 'import pandas\n', helper: '', stata: '' }, versions });
    await invoke('project:close', { projectId: 'p1', file: { analysis: { python: 'import pandas\n', helper: '', stata: '' }, versions }, place: null });
    return file;
  }

  it('renames it in its file and the recent list, and changes nothing else in the file', async () => {
    const file = await closed();
    const before = await unzipped(file);
    await invoke('project:rename', { projectId: 'p1', name: 'Wages and schooling' });
    const after = await unzipped(file);
    expect(JSON.parse(text(after['recipe.json']))).toEqual({ ...JSON.parse(text(before['recipe.json'])), name: 'Wages and schooling' });
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    for (const name of Object.keys(before).filter((n) => n !== 'recipe.json')) expect(after[name]).toEqual(before[name]);
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', name: 'Wages and schooling' }]);
  });

  it('trims the name and refuses a blank one, leaving the file as it was', async () => {
    const file = await closed();
    await invoke('project:rename', { projectId: 'p1', name: '  Wages  ' });
    expect(JSON.parse(text((await unzipped(file))['recipe.json']))).toMatchObject({ name: 'Wages' });
    const before = await readFile(file);
    await expect(invoke('project:rename', { projectId: 'p1', name: '' })).rejects.toThrow();
    await expect(invoke('project:rename', { projectId: 'p1', name: '   ' })).rejects.toThrow('needs a name');
    expect(await readFile(file)).toEqual(before);
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Wages' }]);
  });

  it('refuses a project that isn’t in the list', async () => {
    await closed();
    await expect(invoke('project:rename', { projectId: 'p2', name: 'Wages' })).rejects.toThrow('isn’t in the list');
  });

  it('renames a project with no file in its working copy and the list', async () => {
    await started();
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });
    await invoke('project:rename', { projectId: 'p1', name: 'Wages' });
    expect(await invoke('project:recent')).toMatchObject([{ id: 'p1', path: null, name: 'Wages' }]);
    expect((await invoke('project:restore', { projectId: 'p1' })).project.name).toBe('Wages');
  });

  it('is refused when an open of the same file starts first, and the open sees the new name when it starts after', async () => {
    const file = await closed();
    const [opening, renaming] = await Promise.allSettled([
      invoke('project:open', { path: file, groupId: null, versions }),
      invoke('project:rename', { projectId: 'p1', name: 'Wages' }),
    ]);
    expect(renaming).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('That project is open') as unknown } });
    expect(opening).toMatchObject({ status: 'fulfilled', value: { project: { name: 'Returns to education' } } });
    expect(JSON.parse(text((await unzipped(file))['recipe.json']))).toMatchObject({ name: 'Returns to education' });
    await invoke('project:close', { projectId: 'p1', file: { analysis: noScripts, versions }, place: null });

    const [renamed, opened] = await Promise.all([
      invoke('project:rename', { projectId: 'p1', name: 'Wages' }),
      invoke('project:open', { path: file, groupId: null, versions }),
    ]);
    expect(renamed).toBeUndefined();
    expect(opened.project.name).toBe('Wages');
  });

  it('leaves the file as it was when the write stops midway', async () => {
    const file = await closed();
    const before = await readFile(file);
    vi.mocked(rename).mockRejectedValueOnce(new Error('killed'));
    await expect(invoke('project:rename', { projectId: 'p1', name: 'Wages and schooling' })).rejects.toThrow('killed');
    expect(await readFile(file)).toEqual(before);
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Returns to education' }]);
  });

  it('is refused when the file now holds another project, leaving it as it was', async () => {
    const file = await closed();
    const files = await unzipped(file);
    const recipe = JSON.parse(text(files['recipe.json'])) as Project;
    await writeFile(file, zipSync({ ...files, 'recipe.json': new TextEncoder().encode(JSON.stringify({ ...recipe, id: 'p2' })) }));
    const before = await readFile(file);
    await expect(invoke('project:rename', { projectId: 'p1', name: 'Wages' })).rejects.toThrow('holds another project');
    expect(await readFile(file)).toEqual(before);
  });

  it('renames the working copy a crash left too, so restoring it keeps the new name', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    main = handlers();
    await invoke('project:rename', { projectId: 'p1', name: 'Wages' });
    expect((await invoke('project:restore', { projectId: 'p1' })).project.name).toBe('Wages');
  });

  it('changes nothing when the disk can’t say whether a crash left a working copy, so the file and the copy never differ in name', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    main = handlers();
    checkFails('p1');
    await expect(invoke('project:rename', { projectId: 'p1', name: 'Wages' })).rejects.toThrow(UNCHECKED);
    expect(await nameIn(file)).toBe('Returns to education');
    expect(await invoke('project:recent')).toMatchObject([{ name: 'Returns to education' }]);
    expect((await invoke('project:restore', { projectId: 'p1' })).project.name).toBe('Returns to education');
  });

  it('is refused when a restore of the project gets there first', async () => {
    await started();
    const file = path.join(dir, 'returns.ctrs');
    saveTo(file);
    await invoke('project:save', { projectId: 'p1', as: false, analysis: noScripts, versions });
    main = handlers();
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const recipe = path.join(userData, 'working', 'p1', 'recipe.json');
    const settings = path.join(userData, 'projects.json');
    const held = Promise.withResolvers<undefined>();
    const listed = Promise.withResolvers<undefined>();
    vi.mocked(readFile).mockImplementation((async (target: string, ...rest: []) => {
      if (target === recipe) await held.promise;
      const read = await fs.readFile(target, ...rest);
      if (target === settings) listed.resolve(undefined);
      return read;
    }) as typeof readFile);
    const restoring = invoke('project:restore', { projectId: 'p1' });
    const renaming = invoke('project:rename', { projectId: 'p1', name: 'Wages' });
    // The rename has read the recent list and gone as far as it can before the restore lets go.
    await listed.promise;
    await new Promise(setImmediate);
    held.resolve(undefined);
    const [restored, renamed] = await Promise.allSettled([restoring, renaming]);
    expect(renamed).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining('That project is open') as unknown } });
    expect(restored).toMatchObject({ status: 'fulfilled', value: { project: { name: 'Returns to education' } } });
    expect(JSON.parse(text((await unzipped(file))['recipe.json']))).toMatchObject({ name: 'Returns to education' });
  });

  it('is refused for the open project, which renames through its own writes', async () => {
    const file = await closed();
    await invoke('project:open', { path: file, groupId: null, versions });
    await expect(invoke('project:rename', { projectId: 'p1', name: 'Wages' })).rejects.toThrow('That project is open');
  });
});

describe('archiving and the sidebar’s layout', () => {
  /** Two projects saved and closed: p1 in returns.ctrs, p2 in houses.ctrs. */
  async function two() {
    const files = [];
    for (const [id, name] of [['p1', 'returns'], ['p2', 'houses']] as const) {
      await started(id);
      const file = path.join(dir, `${name}.ctrs`);
      saveTo(file);
      await invoke('project:save', { projectId: id, as: false, analysis: noScripts, versions });
      await invoke('project:close', { projectId: id, file: { analysis: noScripts, versions }, place: null });
      files.push(file);
    }
    return files;
  }
  // A rewrite of the same bytes still replaces the file, so its inode or time changes.
  const untouched = async (file: string) => {
    const { ino, mtimeMs } = await stat(file);
    return { bytes: await readFile(file), ino, mtimeMs };
  };

  it('archives and restores a project without reading or writing its file, and keeps the mark beside the recent list', async () => {
    const [returns = ''] = await two();
    const before = await untouched(returns);
    vi.mocked(readFile).mockClear();
    await invoke('project:archive', { projectId: 'p1', archived: true });
    expect(await invoke('project:archived')).toEqual(['p1']);
    expect(JSON.parse(await readFile(path.join(userData, 'projects.json'), 'utf8'))).toMatchObject({ archived: ['p1'] });
    await invoke('project:archive', { projectId: 'p1', archived: true });
    expect(await invoke('project:archived')).toEqual(['p1']);
    await invoke('project:archive', { projectId: 'p1', archived: false });
    expect(await invoke('project:archived')).toEqual([]);
    expect(vi.mocked(readFile).mock.calls.map(([target]) => target)).not.toContain(returns);
    expect(await untouched(returns)).toEqual(before);
    expect(await invoke('project:recent')).toHaveLength(2);
  });

  it('brings an archived project back when it is opened, and drops the mark with Remove from list', async () => {
    const [returns = ''] = await two();
    await invoke('project:archive', { projectId: 'p1', archived: true });
    await invoke('project:archive', { projectId: 'p2', archived: true });
    await invoke('project:open', { path: returns, groupId: null, versions });
    expect(await invoke('project:archived')).toEqual(['p2']);
    await invoke('project:forget', { projectId: 'p2' });
    expect(await invoke('project:archived')).toEqual([]);
  });

  it('refuses the open project and a project not in the list', async () => {
    const [returns = ''] = await two();
    await invoke('project:open', { path: returns, groupId: null, versions });
    await expect(invoke('project:archive', { projectId: 'p1', archived: true })).rejects.toThrow('close it before archiving');
    await expect(invoke('project:archive', { projectId: 'gone', archived: true })).rejects.toThrow('isn’t in the list');
    expect(await invoke('project:archived')).toEqual([]);
  });

  it('Archive group archives every project in it and the group’s row, touching no file; restoring one project brings the row back', async () => {
    const [returns = '', houses = ''] = await two();
    const group = await invoke('groups:create', { name: 'Dissertation' });
    const empty = await invoke('groups:create', { name: 'Coursework' });
    await invoke('groups:move', { projectId: 'p1', groupId: group.id });
    await invoke('groups:move', { projectId: 'p2', groupId: group.id });
    const before = [await untouched(returns), await untouched(houses)];
    vi.mocked(readFile).mockClear();
    await invoke('groups:archive', { groupId: group.id, archived: true });
    await invoke('groups:archive', { groupId: empty.id, archived: true });
    expect((await invoke('project:archived')).toSorted()).toEqual(['p1', 'p2']);
    expect(await invoke('groups:list')).toEqual([
      { ...group, projects: ['p1', 'p2'], archived: true },
      { ...empty, archived: true },
    ]);
    expect(vi.mocked(readFile).mock.calls.map(([target]) => target)).not.toContain(returns);
    expect([await untouched(returns), await untouched(houses)]).toEqual(before);

    await invoke('project:archive', { projectId: 'p2', archived: false });
    expect(await invoke('project:archived')).toEqual(['p1']);
    expect((await invoke('groups:list'))[0]).toEqual({ ...group, projects: ['p1', 'p2'], archived: false });

    await invoke('groups:archive', { groupId: group.id, archived: true });
    await invoke('project:open', { path: returns, groupId: null, versions });
    expect(await invoke('project:archived')).toEqual(['p2']);
    expect((await invoke('groups:list'))[0]).toMatchObject({ projects: ['p1', 'p2'], archived: false });
  });

  it('restores a whole group with every project in it, and refuses a group holding the open project or a group that is gone', async () => {
    const [returns = ''] = await two();
    const group = await invoke('groups:create', { name: 'Dissertation' });
    await invoke('groups:move', { projectId: 'p1', groupId: group.id });
    await invoke('groups:archive', { groupId: group.id, archived: true });
    await invoke('groups:archive', { groupId: group.id, archived: false });
    expect(await invoke('project:archived')).toEqual([]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'], archived: false }]);

    await invoke('project:open', { path: returns, groupId: null, versions });
    await expect(invoke('groups:archive', { groupId: group.id, archived: true })).rejects.toThrow('close it before archiving');
    await expect(invoke('groups:archive', { groupId: 'gone', archived: true })).rejects.toThrow('That group no longer exists');
    expect(await invoke('project:archived')).toEqual([]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'], archived: false }]);
  });

  it('never archives the open project when it is moved into a group as the group is archived', async () => {
    const [returns = ''] = await two();
    const group = await invoke('groups:create', { name: 'Dissertation' });
    await invoke('project:open', { path: returns, groupId: null, versions });
    await Promise.all([invoke('groups:archive', { groupId: group.id, archived: true }), invoke('groups:move', { projectId: 'p1', groupId: group.id })]);
    expect(await invoke('project:archived')).toEqual([]);
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p1'], archived: false }]);
  });

  it('brings an archived group back when a project not archived is moved into it, and keeps it hidden for an archived one', async () => {
    await two();
    const group = await invoke('groups:create', { name: 'Dissertation' });
    await invoke('groups:archive', { groupId: group.id, archived: true });
    await invoke('project:archive', { projectId: 'p2', archived: true });
    await invoke('groups:move', { projectId: 'p2', groupId: group.id });
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p2'], archived: true }]);
    await invoke('groups:move', { projectId: 'p1', groupId: group.id });
    expect(await invoke('groups:list')).toEqual([{ ...group, projects: ['p2', 'p1'], archived: false }]);
    expect(await invoke('project:archived')).toEqual(['p2']);
  });

  it('Show in Finder reveals the file main has listed for the project, open or not, and never takes a path from the renderer', async () => {
    const [returns = ''] = await two();
    await invoke('project:reveal', { projectId: 'p1' });
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(returns);
    await invoke('project:open', { path: returns, groupId: null, versions });
    await invoke('project:reveal', { projectId: 'p1' });
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(returns);
    await expect(invoke('project:reveal', { projectId: 'p1', path: '/etc/passwd' } as never)).rejects.toThrow();
    expect(shell.showItemInFolder).toHaveBeenCalledTimes(2);
  });

  it('Show in Finder says so plainly for a file that has gone, a project with no file and one not in the list', async () => {
    const [, houses = ''] = await two();
    await rm(houses);
    await expect(invoke('project:reveal', { projectId: 'p2' })).rejects.toThrow('houses.ctrs is no longer where Ceteris last saw it');
    await started('p3');
    await expect(invoke('project:reveal', { projectId: 'p3' })).rejects.toThrow('That project has no file yet');
    await expect(invoke('project:reveal', { projectId: 'gone' })).rejects.toThrow('isn’t in the list');
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('keeps the section order, sort and folds across a restart, and accepts only the choices the sidebar offers', async () => {
    expect(await invoke('sidebar:get')).toEqual({ first: 'groups', sort: 'recent', folded: { groups: false, projects: false } });
    await invoke('sidebar:set', { first: 'projects', sort: 'name', folded: { groups: true, projects: false } });
    main = handlers();
    expect(await invoke('sidebar:get')).toEqual({ first: 'projects', sort: 'name', folded: { groups: true, projects: false } });
    await expect(invoke('sidebar:set', { first: 'projects', sort: 'size' } as never)).rejects.toThrow();
    await expect(invoke('sidebar:set', { first: 'middle', sort: 'name' } as never)).rejects.toThrow();
    await expect(invoke('sidebar:set', { first: 'projects', sort: 'name' } as never)).rejects.toThrow('folded');
    expect(await invoke('sidebar:get')).toEqual({ first: 'projects', sort: 'name', folded: { groups: true, projects: false } });
  });

  it('sets aside a list with a sort it doesn’t know, or without the archived marks and layout, as unreadable', async () => {
    const settings = path.join(userData, 'projects.json');
    const aside = async () => (await readdir(userData)).filter((name) => /^projects\.unreadable-.+\.json$/.test(name));
    const unknownSort = JSON.stringify({ recent: [], archived: [], groups: [], places: {}, sidebar: { first: 'groups', sort: 'size', folded: { groups: false, projects: false } } });
    await writeFile(settings, unknownSort);
    expect(await invoke('sidebar:get')).toEqual({ first: 'groups', sort: 'recent', folded: { groups: false, projects: false } });
    expect(await aside()).toHaveLength(1);
    await rm(path.join(userData, (await aside())[0] ?? ''));
    const older = JSON.stringify({ recent: [], groups: [{ id: 'g', name: 'Thesis', projects: [] }], places: {} });
    await writeFile(settings, older);
    expect(await invoke('groups:list')).toEqual([]);
    const [kept = ''] = await aside();
    expect(await readFile(path.join(userData, kept), 'utf8')).toBe(older);
  });
});
