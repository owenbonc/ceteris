import { columnRecipe, termRecipe, type CleanBlock, type ColumnKind, type ColumnMeta, type ColumnRecipe, type Dataset, type DatasetMeta, type LogEntry, type Project, type TermRecipe } from '@ceteris/contracts';
import { datasetOf, estimated, sameValue, unchanged, updateDataset, updateThread, type Change } from './project';
import { columnName, termNames } from './variables';

/**
 * dataset.overlap comes from the engine's compareRows against each earlier dataset. The same file twice is the same
 * dataset (5.1). The project's first dataset is picked for every estimand still waiting for data (5.4).
 */
export function addDataset(project: Project, { dataset, now }: { dataset: Dataset; now: string }): Change {
  const { hash } = dataset.meta;
  if (project.datasets.some((d) => d.meta.hash === hash)) return unchanged(project);
  const entries: LogEntry[] = [{ type: 'datasetAdded', at: now, ...readingEntry(dataset) }];
  let next: Project = { ...project, datasets: [...project.datasets, dataset], reached: { ...project.reached, [hash]: ['data'] } };
  if (project.datasets.length === 0) {
    for (const thread of project.threads.filter((t) => t.dataset === null)) {
      next = updateThread(next, thread.id, (t) => ({ ...t, dataset: hash }));
      entries.push({ type: 'datasetPicked', at: now, threadId: thread.id, dataset: hash });
    }
  }
  return { project: next, entries };
}

const readingEntry = ({ meta: { hash, name, reading }, overlap }: Dataset) => ({ dataset: hash, name, firstRow: reading.firstRow, renamed: reading.renamed, overlaps: overlap });

/**
 * Why the dataset can't be read again from another first data row, or null while nothing is built on it (5.1): what is
 * built holds for the rows and columns it was built on.
 */
export function readingFixed(project: Project, hash: string): string | null {
  const { clean, terms, panel } = datasetOf(project, hash);
  const threads = project.threads.filter((t) => t.dataset === hash);
  if (threads.some((t) => estimated(project, t.id))) return 'a model has been estimated on this data';
  if (threads.some(({ estimand }) => estimand.outcome ?? estimand.focus)) return 'an estimand names its variables';
  if (terms.length > 0) return 'a variable is built from it';
  if (panel) return 'a panel is declared on it';
  return clean.length > 0 ? 'Clean has a step' : null;
}

/**
 * The dataset read again from another first data row (5.1): its columns and types are the engine's afresh, with the
 * source line and each description a column of that name had. overlap: with every other dataset, which then keep none
 * with this one. A recipe a column had stays known for good, as any it leaves does (rule 5).
 */
export function rereadDataset(project: Project, { meta, overlap, now }: { meta: DatasetMeta; overlap: Dataset['overlap']; now: string }): Change {
  const { hash } = meta;
  const fixed = readingFixed(project, hash);
  if (fixed) throw new Error(`The first data row can’t change: ${fixed}.`);
  const before = datasetOf(project, hash);
  const was = new Map(before.meta.columns.map((c) => [c.name, c]));
  const columns = meta.columns.map((c): ColumnMeta => {
    const description = was.get(c.name)?.description;
    return description === undefined ? c : { ...c, description };
  });
  const left = before.meta.columns.flatMap(({ name: column, recipe }) =>
    recipe && !sameValue(recipe, columns.find((c) => c.name === column)?.recipe) ? [{ column, recipe }] : [],
  );
  const { source } = before.meta;
  const read: Dataset = {
    ...before,
    meta: { ...meta, columns, ...(source !== undefined && { source }) },
    overlap,
    recipeHistory: [...before.recipeHistory, ...left.filter((l) => !before.recipeHistory.some((h) => sameValue(h, l)))],
  };
  const datasets = project.datasets.map((d) => (d.meta.hash === hash ? read : { ...d, overlap: d.overlap.filter((o) => o.with !== hash) }));
  return { project: { ...project, datasets }, entries: [{ type: 'datasetReread', at: now, ...readingEntry(read) }] };
}

/**
 * pipelineHash: the engine's hash of the new pipeline; logs a sampleChange per block that changed, unless only names
 * changed (5.10). Recipes name
 * their inputs as the pipeline names them, so each input naming a loaded column follows that column to its new name.
 */
export function changeClean(
  project: Project,
  { dataset, clean, pipelineHash, now }: { dataset: string; clean: CleanBlock[]; pipelineHash: string; now: string },
): Change {
  const before = datasetOf(project, dataset);
  const terms = followColumns(before, clean);
  const entries = (namesOnly(before, clean) ? [] : blockChanges(before.clean, clean)).map(
    ({ change, block }): LogEntry => ({ type: 'sampleChange', at: now, dataset, pipelineHash, change, block }),
  );
  return { project: updateDataset(project, dataset, (d) => ({ ...d, clean, terms })), entries };
}

/**
 * A text column Clean's Mark as missing leaves only numbers, or its Read as number reads, takes the type its frame shows,
 * and so does one that is text again once that block goes (5.1). before, after: the frames' columns under the pipeline
 * replaced and the dataset's own.
 */
export function followKinds(project: Project, { dataset, clean, before, after }: { dataset: string; clean: CleanBlock[]; before: ColumnMeta[]; after: ColumnMeta[] }): Project {
  const own = datasetOf(project, dataset);
  const kindIn = (columns: ColumnMeta[], name: string) => columns.find((c) => c.name === name)?.kind;
  const holdsNumbers = (kind: ColumnKind) => kind === 'numeric' || kind === 'log' || kind === 'binary';
  return own.meta.columns.reduce((next, { name }) => {
    const was = kindIn(before, columnName(name, clean));
    const is = kindIn(after, columnName(name, own.clean));
    if (!was || !is || holdsNumbers(was) === holdsNumbers(is)) return next;
    return setColumnType(next, { dataset, column: name, type: { kind: is === 'log' ? 'numeric' : is } });
  }, project);
}

/**
 * Whether the pipeline differs from the dataset's only in names: every block that works on rows does the same, in the
 * same order, on the same loaded columns. A Rename changes no rows, so it is never a sample change (5.2).
 */
export function namesOnly(dataset: Dataset, clean: CleanBlock[]): boolean {
  return sameValue(rowWork(dataset, dataset.clean), rowWork(dataset, clean));
}

export const readAs = ({ hash, reading }: DatasetMeta) => ({ dataset: hash, firstRow: reading.firstRow, csv: reading.csv });

/** The report's line of each Rename block that is on, old name to new, or null with none (5.2). */
export function renameLine(clean: CleanBlock[]): string | null {
  const renames = clean.flatMap((b) => (b.kind === 'rename' && b.enabled ? [`${b.params.from} → ${b.params.to}`] : []));
  return renames.length > 0 ? `Renamed: ${renames.join(', ')}` : null;
}

/** The pipeline's blocks that work on rows, each column named as loaded. */
export function rowWork({ meta }: Dataset, clean: CleanBlock[]): CleanBlock[] {
  return clean.flatMap((block, index): CleanBlock[] => {
    const loaded = (name: string) => meta.columns.find((c) => columnName(c.name, clean.slice(0, index)) === name)?.name ?? name;
    switch (block.kind) {
      case 'rename':
        return [];
      case 'filter':
        return [{ ...block, params: { ...block.params, column: loaded(block.params.column) } }];
      case 'dropMissing':
        return [{ ...block, params: { columns: block.params.columns.map(loaded) } }];
      case 'markMissing':
        return [{ ...block, params: { ...block.params, columns: block.params.columns.map(loaded) } }];
      case 'readNumber':
        return [{ ...block, params: { ...block.params, columns: block.params.columns.map(loaded) } }];
      case 'dropDuplicates':
        return [block];
    }
  });
}

/** The dataset's recipes with each input that names a loaded column renamed to that column's name under the new pipeline. */
function followColumns(dataset: Dataset, clean: CleanBlock[]): TermRecipe[] {
  const built = new Set(dataset.terms.flatMap(termNames));
  const renamed = new Map(dataset.meta.columns.map((c) => [columnName(c.name, dataset.clean), columnName(c.name, clean)]));
  for (const name of renamed.values()) if (built.has(name)) throw new Error(`Another variable is already called ${name}; each needs a name of its own.`);
  const follow = (recipe: TermRecipe, input: string) => {
    if (built.has(input)) return input;
    const now = renamed.get(input);
    if (now === undefined) throw new Error(`${recipe.name} is built from ${input}, which the data doesn’t have.`);
    return now;
  };
  return dataset.terms.map((r) => {
    const inputs = r.inputs.map((input) => follow(r, input));
    return sameValue(inputs, r.inputs) ? r : termRecipe.parse({ ...r, inputs });
  });
}

type BlockChange = { change: Extract<LogEntry, { type: 'sampleChange' }>['change']; block: CleanBlock };

function blockChanges(before: CleanBlock[], after: CleanBlock[]): BlockChange[] {
  const old = new Map(before.map((block, index) => [block.id, { block, index }]));
  const kept = after.filter((block) => old.has(block.id));
  const moved = outOfOrder(kept.map((block) => old.get(block.id)?.index ?? 0));
  const changes: BlockChange[] = [];
  for (const block of after) {
    const was = old.get(block.id)?.block;
    if (!was) changes.push({ change: 'added', block });
    else {
      if (was.enabled !== block.enabled) changes.push({ change: block.enabled ? 'enabled' : 'disabled', block });
      if (!sameValue(was.params, block.params) || was.kind !== block.kind) changes.push({ change: 'edited', block });
      if (moved.has(kept.indexOf(block))) changes.push({ change: 'moved', block });
    }
  }
  const ids = new Set(after.map((block) => block.id));
  for (const block of before) if (!ids.has(block.id)) changes.push({ change: 'removed', block });
  return changes;
}

/** Positions outside a longest increasing run of the old indices: the blocks a reorder moved, not those it shifted. */
function outOfOrder(indices: number[]): Set<number> {
  const longest = (runs: number[][]) => runs.reduce((a, b) => (b.length > a.length ? b : a), []);
  const runEndingAt: number[][] = [];
  for (const [i, index] of indices.entries()) runEndingAt.push([...longest(runEndingAt.filter((_, j) => (indices[j] ?? index) < index)), i]);
  const stays = new Set(longest(runEndingAt));
  return new Set([...indices.keys()].filter((i) => !stays.has(i)));
}

/** The name with _2, _3 and so on added until no variable has it. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name}_${String(n)}`;
  return free;
}

/** A column's type as the user sets it on Data (5.1): a log names the variable it is the log of. */
export type ColumnType = { kind: 'log'; of: string } | { kind: Exclude<ColumnKind, 'log'> };

/**
 * A column as it becomes: its kind and recipe, its name and description kept. The recipe it had before, when it
 * differs, joins recipeHistory for good, so rule 5 keeps hiding the column while what it was built from is hidden (5.1).
 */
function rebuild(project: Project, dataset: string, column: string, next: (before: ColumnMeta) => ColumnMeta): Project {
  const before = datasetOf(project, dataset).meta.columns.find((c) => c.name === column);
  if (!before) throw new Error(`The dataset has no column ${column}.`);
  const after = next(before);
  const kept = { name: before.name, ...(before.description !== undefined && { description: before.description }) };
  const left = before.recipe && !sameValue(before.recipe, after.recipe) ? { column, recipe: before.recipe } : null;
  return updateDataset(project, dataset, (d) => ({
    ...d,
    meta: { ...d.meta, columns: d.meta.columns.map((c) => (c.name === column ? { ...after, ...kept } : c)) },
    recipeHistory: !left || d.recipeHistory.some((h) => sameValue(h, left)) ? d.recipeHistory : [...d.recipeHistory, left],
  }));
}

/**
 * Changes no data and no run: a run keeps the recipes its columns had (frameOf). Log records what the column is the log
 * of; leaving Log leaves its log recipe behind; any other change keeps the recipe.
 */
export function setColumnType(project: Project, { dataset, column, type }: { dataset: string; column: string; type: ColumnType }): Project {
  if (type.kind === 'log' && !type.of.trim()) throw new Error('A log column names the variable it is the log of.');
  return rebuild(project, dataset, column, (before): ColumnMeta => {
    if (type.kind === 'log') return { name: column, kind: 'log', recipe: { kind: 'log', inputs: [type.of.trim()], params: {} } };
    return before.kind === 'log' || !before.recipe ? { name: column, kind: type.kind } : { name: column, kind: type.kind, recipe: before.recipe };
  });
}

/**
 * What a column is built from, as the user names it on Data (5.1); null clears it. A log recipe types the column Log,
 * and another recipe, or none, takes a log column back to Numeric. Changes no data and no run and logs nothing.
 */
export function setColumnRecipe(project: Project, { dataset, column, recipe }: { dataset: string; column: string; recipe: ColumnRecipe | null }): Project {
  const named = recipe && columnRecipe.parse(recipe);
  if (named?.inputs.includes(column)) throw new Error(`${column} can't be built from itself.`);
  return rebuild(project, dataset, column, (before): ColumnMeta => {
    if (named?.kind === 'log') return { name: column, kind: 'log', recipe: named };
    const kind = before.kind === 'log' ? 'numeric' : before.kind;
    return named ? { name: column, kind, recipe: named } : { name: column, kind };
  });
}

/**
 * Add a term (5.4): column is built from input too, adding to what it has. With no recipe, or an Other form of, input
 * joins its inputs, as Data's Other form of names it; a column with another form keeps its type and form, and the
 * built-from record joins the recipes the dataset keeps for good (5.1), which rule 5 reads.
 */
export function addBuiltFrom(project: Project, { dataset, column, input }: { dataset: string; column: string; input: string }): Project {
  const { recipe } = datasetOf(project, dataset).meta.columns.find((c) => c.name === column) ?? {};
  if (!recipe || recipe.kind === 'other') return setColumnRecipe(project, { dataset, column, recipe: { kind: 'other', inputs: [...new Set([...(recipe?.inputs ?? []), input])], params: {} } });
  if (input === column) throw new Error(`${column} can't be built from itself.`);
  const record = { column, recipe: columnRecipe.parse({ kind: 'other', inputs: [input], params: {} }) };
  return updateDataset(project, dataset, (d) => (d.recipeHistory.some((h) => sameValue(h, record)) ? d : { ...d, recipeHistory: [...d.recipeHistory, record] }));
}

/** Where the dataset came from, shown in every report beside its row count (5.1); blank removes it. */
export function setSource(project: Project, { dataset, source }: { dataset: string; source: string }): Project {
  const trimmed = source.trim();
  return updateDataset(project, dataset, (d) => {
    const meta: DatasetMeta = { ...d.meta, source: trimmed };
    if (!trimmed) delete meta.source;
    return { ...d, meta };
  });
}

const withoutDescription = ({ description: _description, ...column }: ColumnMeta): ColumnMeta => column;

/** A column's plain-English description (5.1); an empty one removes it. Changes no data and no run. */
export function describeColumn(project: Project, { dataset, column, description }: { dataset: string; column: string; description: string }): Project {
  if (!datasetOf(project, dataset).meta.columns.some((c) => c.name === column)) throw new Error(`The dataset has no column ${column}.`);
  const text = description.trim();
  return updateDataset(project, dataset, (d) => ({
    ...d,
    meta: {
      ...d.meta,
      columns: d.meta.columns.map((c): ColumnMeta => (c.name !== column ? c : text ? { ...c, description: text } : withoutDescription(c))),
    },
  }));
}
