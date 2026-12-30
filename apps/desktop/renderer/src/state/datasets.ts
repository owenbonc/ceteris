import { SAMPLES, type Analysis, type CleanBlock, type ColumnRecipe, type Dataset, type DatasetMeta, type Estimand, type Panel, type PipelineResult, type Project, type TermRecipe } from '@ceteris/contracts';
import { wentUnanswered } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { adding, engine, fileFormatOf } from './engine';
import { fail, plainMessage, trying } from './failure';
import { api, current, navigate, newId, now, set, state, type DatasetSource, type LoadingDataset, type Route } from './store';
import { edit, open, persist, queued, save, saveShown, type OpenProject } from './writes';

/** The dataset's rows compared both ways with each of the others' (5.4). */
async function overlapWith(meta: DatasetMeta, bytes: Uint8Array<ArrayBuffer>, others: Dataset[]): Promise<Dataset['overlap']> {
  const share = async (a: DatasetMeta, b: DatasetMeta) => (await engine.request('compareRows', { a: domain.readAs(a), b: domain.readAs(b) })).share;
  const added = { meta, bytes };
  adding.add(added);
  return Promise.all(others.map(async ({ meta: other }) => ({ with: other.hash, share: await share(meta, other), reverse: await share(other, meta) }))).finally(() => adding.delete(added));
}

/** A dataset read by the engine, with the bytes and file name the project keeps in data/. */
export async function read(source: DatasetSource): Promise<{ meta: DatasetMeta; bytes: Uint8Array<ArrayBuffer>; name: string }> {
  if ('file' in source) {
    const { name, format, bytes } = source.file;
    return { meta: await engine.request('loadDataset', { name, format, firstRow: null, saved: null, bytes }), bytes, name };
  }
  const { meta, bytes } = await engine.request('loadSample', { name: source.sample });
  return { meta, bytes, name: `${source.sample}.csv` };
}

/** of: the project a dataset is being added to, null for one that a new project is started with. */
const loads: { shown: LoadingDataset; of: OpenProject | null }[] = [];
/** The latest load for the open project or one being started, so none for a closed project shows in the next (5.11). */
export const loadShown = (): LoadingDataset | null => loads.findLast((l) => l.of === null || l.of === open)?.shown ?? null;

/** Shows the Data step's skeleton while any load runs, the latest one's, until each has landed or failed (5.1). */
export async function loadingWhile<T>(source: DatasetSource, of: OpenProject | null, load: () => Promise<T>): Promise<T> {
  const shown: LoadingDataset = 'file' in source ? { ...source.file, bytes: source.file.bytes.length } : { name: SAMPLES[source.sample].label, format: 'sample', bytes: null };
  const mine = { shown, of };
  loads.push(mine);
  set({ loading: loadShown() });
  try {
    return await load();
  } finally {
    loads.splice(loads.indexOf(mine), 1);
    set({ loading: loadShown() });
  }
}

/** analysis.py, its ceteris_replication.py and analysis.do, regenerated on every save (5.10); a project still saves when the engine can't write one. */
export async function scripts(project: Project): Promise<Analysis> {
  const [python, stata] = await Promise.all([script('exportPython', project), script('exportStata', project)]);
  return { python: python.script, helper: python.helper, stata: stata.script };
}

async function script(type: 'exportPython' | 'exportStata', project: Project, again = true): Promise<{ script: string; helper: string }> {
  try {
    return { helper: '', ...(await engine.request(type, { project: domain.withPrintedTests(project) })) };
  } catch (error) {
    // Queued behind other work, it ends with that work's Stop or crash, through no fault of its own (section 8).
    if (again && wentUnanswered(error)) return script(type, project, false);
    // Python ends a line at \r\n, \r or \n, so each line of the message is commented, or its text would run.
    const note = `Ceteris couldn't write this script: ${error instanceof Error ? error.message : String(error)}`;
    const lines = note.split(/\r\n|\r|\n/);
    // Even in a comment Stata reads macros, and /* and /// carry it on to the next line.
    const commented = type === 'exportPython' ? lines.map((line) => `# ${line}`) : lines.map((line) => `* ${line.replace(/`/g, "'").replace(/\$/g, '$ ').replace(/(?<=[/*])(?=[/*])/g, ' ')}`);
    const text = `${commented.join('\n')}\n`;
    return { script: text, helper: text };
  }
}

/**
 * Opens the estimand made. One that is in the project though its save failed opens too, the failure said over it: left
 * where they were, the user would make it a second time (5.11).
 */
async function opensEstimand(threadId: string, made: Promise<unknown>): Promise<void> {
  const held = () => state.session?.project.threads.some((t) => t.id === threadId) ?? false;
  await made.catch((error: unknown) => {
    if (!held()) throw error;
    fail(error);
  });
  if (held()) navigate({ screen: 'estimand', threadId, step: 'estimand' });
}

export const datasetActions = {
  /**
   * Loads another dataset, comparing its rows with each of the project's both ways (5.4); the same file twice is the same
   * dataset. Answers its hash, or null when another project opened while it loaded, which it then leaves alone.
   */
  addDataset: (source: DatasetSource): Promise<string | null> =>
    loadingWhile(source, open, async () => {
      const opened = open;
      const { meta, bytes, name } = await read(source);
      if (opened !== open) return null;
      const { project } = current();
      if (!project.datasets.some((d) => d.meta.hash === meta.hash)) {
        let overlap = await overlapWith(meta, bytes, project.datasets);
        if (opened !== open) return null;
        // The bytes and the dataset in one turn, so a Save As in between can't leave the bytes behind under the old id.
        const landed = await queued(async () => {
          if (opened !== open) return false;
          const others = current().project.datasets.filter((d) => d.meta.hash !== meta.hash);
          // One added since was compared with nothing, and one read again since on rows it no longer has.
          if (others.some((d) => !project.datasets.some((was) => was.meta.hash === d.meta.hash && was.meta.reading === d.meta.reading))) overlap = await overlapWith(meta, bytes, others);
          await api().invoke('project:addData', { projectId: current().project.id, hash: meta.hash, name, bytes }).catch((error: unknown) => {
            throw new Error(`Ceteris couldn’t keep a copy of ${name} in the project, so it wasn’t added. Try again: ${plainMessage(error)}`, { cause: error });
          });
          await saveShown(domain.addDataset(current().project, { dataset: { meta, clean: [], terms: [], overlap, recipeHistory: [], panel: null }, now: now() }));
          return true;
        });
        if (!landed) return null;
      }
      navigate({ screen: 'dataset', dataset: meta.hash, step: 'data' });
      return meta.hash;
    }),

  /** Reads the dataset's file again with another first data row, while nothing is built on it (5.1). */
  setFirstRow: (hash: string, firstRow: number): Promise<void> =>
    trying(`first row ${hash}`, () =>
      open.queued(async () => {
        const { project } = current();
        const fixed = domain.readingFixed(project, hash);
        if (fixed) throw new Error(`The first data row can’t change: ${fixed}.`);
        const { meta } = domain.datasetOf(project, hash);
        const bytes = await api().invoke('project:readData', { projectId: project.id, hash });
        const read = await engine.request('loadDataset', { name: meta.name, format: fileFormatOf(meta), firstRow, saved: null, bytes });
        const overlap = await overlapWith(read, bytes, project.datasets.filter((d) => d.meta.hash !== hash));
        await save(domain.rereadDataset(project, { meta: read, overlap, now: now() }));
      }),
    ),

  /**
   * Logs each Clean block that changed as a sample change, and answers what the engine said of the pipeline (5.2).
   * update runs on the pipeline as the queue reaches it, so a change queued earlier is never undone.
   */
  changeClean: (dataset: string, update: (clean: CleanBlock[]) => CleanBlock[]): Promise<PipelineResult> =>
    open.queued(async () => {
      const at = now();
      const { clean: old, meta } = domain.datasetOf(current().project, dataset);
      const clean = update(old);
      const change = (project: Project, pipelineHash: string) => domain.changeClean(project, { dataset, clean, pipelineHash, now: at });
      // The recipes follow the columns the new pipeline renames, so the engine builds them as the project will hold them.
      const { terms } = domain.datasetOf(change(current().project, '').project, dataset);
      const { said } = await engine.frame({ meta, clean, terms });
      // Only a Mark as missing and a Read as number turn text into numbers. A pipeline the engine refused shows no types to compare with.
      const marks = [...old, ...clean].some((b) => b.enabled && (b.kind === 'markMissing' || b.kind === 'readNumber'));
      const before = marks ? await engine.frame({ meta, clean: old, terms: [] }).catch(() => null) : null;
      const next = change(current().project, said.pipelineHash);
      await save(before ? { ...next, project: domain.followKinds(next.project, { dataset, clean: old, before: before.said.meta.columns, after: said.meta.columns }) } : next);
      return said;
    }),

  /** change runs on the dataset's terms as the queue reaches it, so an edit queued earlier is never undone. */
  changeTerms: (dataset: string, change: (terms: TermRecipe[]) => TermRecipe[]): Promise<void> =>
    edit((project) => domain.changeTerms(project, { dataset, terms: change(domain.datasetOf(project, dataset).terms) })),

  /** A built variable's recipe changed: saved as a new recipe, so earlier runs keep theirs (5.5). */
  changeRecipe: (dataset: string, from: string, recipe: TermRecipe): Promise<void> => edit((project) => domain.changeRecipe(project, { dataset, from, recipe })),

  /** A loaded column renamed from its details card: a Rename block in Clean, and the recipes built on it follow (5.2, 5.5). */
  async renameColumn(dataset: string, column: string, to: string): Promise<void> {
    const [blockId, at, opened] = [newId(), now(), open];
    const rename = (project: Project, pipelineHash: string) => domain.renameColumn(project, { dataset, column, to, blockId, pipelineHash, now: at });
    const { key } = await opened.answer(engine.frame(domain.datasetOf(rename(current().project, '').project, dataset)));
    await persist((project) => rename(project, key.pipeline), opened);
  },

  /** A column's type, set on Data (5.1): a log names the variable it is the log of. It changes no data and no run. */
  setColumnType: (dataset: string, column: string, type: domain.ColumnType): Promise<void> =>
    edit((project) => domain.setColumnType(project, { dataset, column, type })),

  /** What a column is built from, named on Data (5.1); null clears it. It changes no data and no run. */
  setColumnRecipe: (dataset: string, column: string, recipe: ColumnRecipe | null): Promise<void> =>
    edit((project) => domain.setColumnRecipe(project, { dataset, column, recipe })),

  /** The Estimand page's Add a term (5.4): column is built from input too, keeping its type and form. */
  addBuiltFrom: (dataset: string, column: string, input: string): Promise<void> => edit((project) => domain.addBuiltFrom(project, { dataset, column, input })),

  /**
   * The dataset's panel in loaded-file names (P2.2); null removes it. It changes no data and no run. Fails with nothing
   * stored when the engine can't read the time column as a time. A function runs on the panel as the queue reaches it, so
   * it undoes no change queued earlier.
   */
  setPanel: (dataset: string, next: Panel | null | ((panel: Panel | null) => Panel | null)): Promise<void> =>
    open.queued(async () => {
      const { project } = current();
      const panel = typeof next === 'function' ? next(domain.datasetOf(project, dataset).panel) : next;
      const change = domain.setPanel(project, { dataset, panel, now: now() });
      const asked = domain.datasetOf(change.project, dataset);
      const declared = domain.panelNow(asked);
      if (declared?.time) await engine.request('panelShape', { key: (await engine.frame(asked)).key, panel: declared });
      await save(change);
    }),

  /** Where the dataset came from (5.1); blank removes it. */
  setSource: (dataset: string, source: string): Promise<void> => edit((project) => domain.setSource(project, { dataset, source })),

  /** A column's plain-English description (5.1), from its details card; it changes no data and no run. */
  describeColumn: (dataset: string, column: string, description: string): Promise<void> =>
    edit((project) => domain.describeColumn(project, { dataset, column, description })),

  async newEstimand(text: string, dataset: string | null): Promise<void> {
    const threadId = newId();
    await opensEstimand(threadId, persist((project) => domain.newEstimand(project, { threadId, text, dataset, now: now() })));
  },

  /** Copies the estimand onto another dataset by variable name; its page asks for any the dataset lacks (5.4). */
  async askOnAnotherDataset(threadId: string, dataset: string): Promise<void> {
    const copy = newId();
    await opensEstimand(copy, persist((project) => domain.askOnAnotherDataset(project, { from: threadId, threadId: copy, dataset, rename: {}, now: now(), newId })));
  },

  async pickDataset(threadId: string, dataset: string): Promise<void> {
    await persist((project) => domain.pickDataset(project, { threadId, dataset, now: now() }));
  },

  /**
   * change goes onto the estimand as the queue reaches it, so it undoes no edit still being saved and carries none that
   * couldn't be logged. After the first estimate, a new outcome, variable of interest or reading starts a new estimand with its
   * own expected sign, history and lock, and opens its page (5.4); the expected sign itself can't change.
   */
  async editEstimand(threadId: string, change: Partial<Estimand> | ((now: Estimand) => Partial<Estimand>)): Promise<void> {
    const fresh = newId();
    const edited = persist((latest) => {
      const { estimand: before, dataset } = domain.threadOf(latest, threadId);
      const estimand = { ...before, ...(typeof change === 'function' ? change(before) : change) };
      const same = domain.sameRef(before.outcome, estimand.outcome) && domain.sameRef(before.focus, estimand.focus) && before.reading === estimand.reading;
      if (!domain.estimated(latest, threadId) || same) return domain.editEstimand(latest, { threadId, estimand, now: now() });
      const created = domain.newEstimand(latest, { threadId: fresh, text: estimand.text, dataset, now: now() });
      const filled = domain.editEstimand(created.project, { threadId: fresh, estimand: { ...estimand, expected: null }, now: now() });
      return { project: filled.project, entries: [...created.entries, ...filled.entries] };
    });
    await opensEstimand(fresh, edited);
  },

  /** Opens the step a Next button leads to, adding it to the sidebar's reached steps (4.2). */
  async reach(route: Exclude<Route, { screen: 'start' | 'settings' }>): Promise<void> {
    const target = route.screen === 'dataset' ? { dataset: route.dataset, step: route.step } : { threadId: route.threadId, step: route.step };
    navigate(route);
    await edit((project) => domain.reach(project, target));
  },
};
