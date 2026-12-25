// What the builder and the details card ask the engine about a dataset's frame: categories, group counts, a refused
// log and a variable's summary. Open requests only (rule 5 hides nothing here); every number comes from the engine.
import type { Cell, ColumnKind, ColumnSummary, Dataset, FrameKey, TermRecipe } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { panelNow, readAs } from '@ceteris/project';
import { engine } from '../../../../state';

/** The frame the dataset's Clean pipeline and these recipes build, with the engine's notes on the recipes. */
export async function frameOf(dataset: Dataset, terms: TermRecipe[] = dataset.terms): Promise<{ key: FrameKey; warnings: string[] }> {
  const { pipelineHash, recipeHash, warnings } = await engine.request('applyPipeline', { ...readAs(dataset.meta), clean: dataset.clean, terms });
  return { key: { dataset: dataset.meta.hash, pipeline: pipelineHash, recipes: recipeHash }, warnings };
}

async function summarize(dataset: Dataset, columns: { name: string; kind: ColumnKind }[], terms?: TermRecipe[], unit?: string): Promise<ColumnSummary[]> {
  const { key } = await frameOf(dataset, terms);
  return (await engine.request('summarize', { key, columns, correlate: [], scatter: [], ...(unit !== undefined && { unit }) })).columns;
}

/** Each column's categories, as the engine counts them. */
export async function categoriesOf(dataset: Dataset, columns: string[]): Promise<Cell[][]> {
  const summaries = await summarize(dataset, columns.map((name) => ({ name, kind: 'categorical' })));
  return summaries.map((s) => (s.kind === 'categorical' ? s.frequencies.map((f) => f.value) : []));
}

/** The rows in each group, counted by the engine on a probe recipe that is never saved: a dummy per group. */
export async function groupCounts(dataset: Dataset, inputs: string[], groups: Cell[][]): Promise<number[]> {
  const names = groups.map((_, i) => `__probe_${String(i)}`);
  // The base must differ from every group; a value no column holds matches no row.
  const probe: TermRecipe = {
    id: '__probe',
    name: '__probe',
    kind: 'dummies',
    inputs,
    params: { dummies: groups.map((values, i) => ({ id: String(i), name: names[i] ?? '', values })), base: inputs.map(() => '\u0000') },
  };
  const summaries = await summarize(dataset, names.map((name) => ({ name, kind: 'categorical' })), [...dataset.terms, probe]);
  return summaries.map((s) => (s.kind === 'categorical' ? (s.frequencies.find((f) => f.value === 1)?.count ?? 0) : 0));
}

/** The rows a log of the input would refuse, as the engine counts them, or null when every value is positive (5.5). */
export async function refusedRows(dataset: Dataset, input: string): Promise<number | null> {
  const probe: TermRecipe = { id: '__probe', name: '__probe', kind: 'log', inputs: [input], params: { dropNonPositive: false } };
  try {
    await frameOf(dataset, [...dataset.terms, probe]);
    return null;
  } catch (error) {
    if (error instanceof EngineError && error.failure.kind === 'log-nonpositive') return error.failure.rows;
    throw error;
  }
}

/** A variable's summary in the dataset's current frame: missing values, mean and sd, or its categories; on a panel, whether it never changes within a unit. */
export async function summaryOf(dataset: Dataset, name: string, kind: ColumnKind): Promise<ColumnSummary | undefined> {
  return (await summarize(dataset, [{ name, kind }], undefined, panelNow(dataset)?.unit))[0];
}
