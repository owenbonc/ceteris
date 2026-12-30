// The project model (SPEC §9) and the shapes its steps send to the engine.
import { z } from 'zod';

export const isoTime = z.iso.datetime();
export const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'a lowercase hex SHA-256');
const name = z.string().min(1);

/** A value in a data column, as JSON carries it. */
export const cell = z.union([z.string(), z.number()]);
export type Cell = z.infer<typeof cell>;

export const fileFormat = z.enum(['csv', 'xlsx', 'xls', 'dta']);
export type FileFormat = z.infer<typeof fileFormat>;

export const sampleName = z.enum(['wage1', 'wage2', 'gpa1', 'hprice1', 'ceosal1', '401ksubs', 'wagepan', 'crime4', 'mroz', 'card']);
export type SampleName = z.infer<typeof sampleName>;

/** Each bundled sample's label and the line saying what it holds, shared by the File menu and the start screen (5.1). */
export const SAMPLES: Record<SampleName, { label: string; holds: string }> = {
  wage1: { label: 'WAGE1', holds: '526 workers, 1976: wages, education, experience, tenure' },
  wage2: { label: 'WAGE2', holds: '935 men, 1980: monthly earnings, education, IQ' },
  gpa1: { label: 'GPA1', holds: '141 students, 1994: college GPA, high school GPA, ACT score' },
  hprice1: { label: 'HPRICE1', holds: '88 houses, 1990: price, lot size, floor area, bedrooms' },
  ceosal1: { label: 'CEOSAL1', holds: '209 CEOs, 1990: salary, firm sales, return on equity' },
  '401ksubs': { label: '401KSUBS', holds: '9,275 households, 1991: 401(k) eligibility, participation, income' },
  wagepan: { label: 'WAGEPAN', holds: '545 men, 1980 to 1987: wages, education, experience, union membership' },
  crime4: { label: 'CRIME4', holds: '90 North Carolina counties, 1981 to 1987: crime rate, arrests, convictions, police' },
  mroz: { label: 'MROZ', holds: '753 married women, 1975: work, wages, education, their parents’ education' },
  card: { label: 'CARD', holds: '3,010 men, 1976: wages, education, whether they grew up near a college' },
};

export const columnKind = z.enum(['numeric', 'log', 'binary', 'categorical', 'text', 'date']);
export type ColumnKind = z.infer<typeof columnKind>;

const one = z.tuple([name]);
const columns = z.array(name).min(1);

// What a loaded column is built from (5.1), its inputs in loaded-file names: one column of a recipe Model builds (a
// dummies recipe's values: the category of each input it is 1 for), or "other", a form the builder doesn't make.
const logRecipe = z.strictObject({ kind: z.literal('log'), inputs: one, params: z.strictObject({}) });
const builtRecipe = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('power'), inputs: one, params: z.strictObject({ power: z.union([z.literal(2), z.literal(3)]) }) }),
  z.strictObject({ kind: z.literal('interaction'), inputs: z.tuple([name, name]), params: z.strictObject({}) }),
  z
    .strictObject({ kind: z.literal('dummies'), inputs: columns, params: z.strictObject({ values: z.array(cell).min(1) }) })
    .refine((r) => r.params.values.length === r.inputs.length, 'one value for each input'),
  z.strictObject({ kind: z.literal('rescale'), inputs: one, params: z.strictObject({ factor: z.number().refine((f) => f !== 0, 'a non-zero factor') }) }),
  z.strictObject({ kind: z.literal('other'), inputs: columns, params: z.strictObject({}) }),
]);
export const columnRecipe = z.union([logRecipe, builtRecipe]);
export type ColumnRecipe = z.infer<typeof columnRecipe>;

const column = { name, description: z.string().optional() };
// A log column always carries its log recipe, and only a log column carries one.
export const columnMeta = z.discriminatedUnion('kind', [
  z.strictObject({ ...column, kind: columnKind.exclude(['log']), recipe: builtRecipe.optional() }),
  z.strictObject({ ...column, kind: z.literal('log'), recipe: logRecipe }),
]);
export type ColumnMeta = z.infer<typeof columnMeta>;

/** The first data row, counted as a spreadsheet counts it; null where the names aren't in a row, as in a .dta file (5.1). */
export const firstRow = z.int().min(2).nullable();

/** A column whose name the app changed, with the name the file gives, blank for none (5.1). */
export const renamed = z.strictObject({ column: name, was: z.string() });

/** How a CSV file was split and decoded, by Python's name for the encoding; null for any other format. */
export const csvReading = z.strictObject({ separator: z.enum([',', ';', '\t', '|']), encoding: z.enum(['utf-8-sig', 'utf-16', 'cp1252']) }).nullable();

/** What reading the file decided (5.1), by loaded-file names. */
export const reading = z.strictObject({
  csv: csvReading,
  firstRow,
  textAbove: z.array(name),
  renamed: z.array(renamed),
  textNumbers: z.array(name),
  keptText: z.array(z.strictObject({ column: name, why: z.enum(['leadingZero', 'longWhole']) })),
  suggested: z.array(name),
});
export type Reading = z.infer<typeof reading>;

export const datasetMeta = z.strictObject({
  name,
  format: z.enum([...fileFormat.options, 'sample']),
  rows: z.int().nonnegative(),
  hash: sha256,
  columns: z.array(columnMeta),
  reading,
  source: z.string().optional(),
}).refine((meta) => ['csv', 'sample'].includes(meta.format) === (meta.reading.csv !== null), 'a separator and an encoding for a CSV file and no other');
export type DatasetMeta = z.infer<typeof datasetMeta>;

const block = { id: name, enabled: z.boolean() };

export const cleanBlock = z.discriminatedUnion('kind', [
  z.strictObject({ ...block, kind: z.literal('dropMissing'), params: z.strictObject({ columns }) }),
  z.strictObject({
    ...block,
    kind: z.literal('filter'),
    params: z.strictObject({ column: name, op: z.enum(['==', '!=', '<', '<=', '>', '>=']), value: cell }),
  }),
  z.strictObject({
    ...block,
    kind: z.literal('markMissing'),
    params: z.strictObject({ columns, values: z.array(cell).min(1) }),
  }),
  // How the text is written, as the user says it (5.2); currency and percent: whether to strip a sign.
  z.strictObject({
    ...block,
    kind: z.literal('readNumber'),
    params: z
      .strictObject({ columns, decimal: z.enum(['.', ',']), thousands: z.enum([',', '.', ' ', "'"]).nullable(), currency: z.boolean(), percent: z.boolean() })
      .refine((p) => p.decimal !== p.thousands, 'a thousands separator other than the decimal mark'),
  }),
  z.strictObject({ ...block, kind: z.literal('dropDuplicates'), params: z.strictObject({}) }),
  z.strictObject({ ...block, kind: z.literal('rename'), params: z.strictObject({ from: name, to: name }) }),
]);
export type CleanBlock = z.infer<typeof cleanBlock>;

// A recipe's name is the column it builds, except dummies, whose name labels the set and whose dummies name their own columns.
const recipe = { id: name, name, note: z.string().optional() };

export const termRecipe = z.discriminatedUnion('kind', [
  // dropNonPositive: leave out the rows where x <= 0 instead of refusing the log (5.5); there is no log(x + c).
  z.strictObject({ ...recipe, kind: z.literal('log'), inputs: one, params: z.strictObject({ dropNonPositive: z.boolean() }) }),
  z.strictObject({
    ...recipe,
    kind: z.literal('power'),
    inputs: one,
    params: z.strictObject({ power: z.union([z.literal(2), z.literal(3)]) }),
  }),
  z.strictObject({ ...recipe, kind: z.literal('interaction'), inputs: z.tuple([name, name]), params: z.strictObject({}) }),
  // Each dummy is 1 where the inputs equal its values (one per input, in order); base is the combination left out.
  // A dummy's id stays the same when it is renamed.
  z.strictObject({
    ...recipe,
    kind: z.literal('dummies'),
    inputs: columns,
    params: z.strictObject({
      dummies: z.array(z.strictObject({ id: name, name, values: z.array(cell).min(1) })).min(1),
      base: z.array(cell).min(1),
    }),
  }),
  z.strictObject({
    ...recipe,
    kind: z.literal('rescale'),
    inputs: one,
    params: z.strictObject({ factor: z.number().refine((f) => f !== 0, 'a non-zero factor') }),
  }),
]);
export type TermRecipe = z.infer<typeof termRecipe>;

export const seType = z.enum(['classical', 'HC0', 'HC1', 'HC2', 'HC3', 'cluster']);
export type SeType = z.infer<typeof seType>;

export const estimatorKind = z.enum(['ols', 'fe', 're', '2sls']);
/**
 * A model's estimator: OLS; fixed or random effects (P2.2), unit being the frame's name of the unit column the run is
 * estimated with; or 2SLS (P2.3), endogenous being the regressor the instruments, frame names too, stand in for.
 */
export const estimator = z.discriminatedUnion('kind', [
  z.strictObject({ kind: estimatorKind.extract(['ols']) }),
  z.strictObject({ kind: estimatorKind.extract(['fe', 're']), unit: name }),
  z.strictObject({ kind: estimatorKind.extract(['2sls']), endogenous: name, instruments: columns }),
]);
export type Estimator = z.infer<typeof estimator>;

/** What each estimator takes. se: its SE types, HC3 for OLS alone (rule 10); byUnit: whether it stands on a panel's unit, as fixed and random effects do (P2.2). */
export const ESTIMATORS: Record<Estimator['kind'], { se: readonly SeType[]; byUnit: boolean }> = {
  ols: { se: seType.options, byUnit: false },
  fe: { se: ['classical', 'cluster'], byUnit: true },
  re: { se: ['classical', 'cluster'], byUnit: true },
  '2sls': { se: ['classical', 'HC1', 'cluster'], byUnit: false },
};

const spec = {
  outcome: name,
  regressors: columns,
  estimator,
  // Row positions in the original file, so Clean changes can't shift them.
  excludeRows: z.array(z.int().nonnegative()).optional(),
};
export const modelSpec = z
  .discriminatedUnion('se', [
    z.strictObject({ ...spec, se: seType.exclude(['cluster']) }),
    z.strictObject({ ...spec, se: z.literal('cluster'), clusterBy: name }),
  ])
  // The engine refuses a panel model's clusterBy that changes within the unit, which only the data can show.
  .refine((s) => ESTIMATORS[s.estimator.kind].se.includes(s.se), 'an SE type the estimator takes')
  // An instrument that can't be one is the engine's to refuse, with the reason the user reads (P2.3).
  .refine((s) => s.estimator.kind !== '2sls' || s.regressors.includes(s.estimator.endogenous), 'the endogenous regressor is one of the regressors');
export type ModelSpec = z.infer<typeof modelSpec>;

/** Which slice of a dataset a request works on: the dataset as loaded, with a Clean pipeline and term recipes applied. */
export const frameKey = z.strictObject({ dataset: sha256, pipeline: sha256, recipes: sha256 });
export type FrameKey = z.infer<typeof frameKey>;

const combination = z.array(z.strictObject({ term: name, weight: z.number() })).min(1);
const restriction = z.strictObject({ combination, value: z.number() });
const direction = z.enum(['+', '-']);

export const testKind = z.enum(['reset', 'breuschPagan', 'white', 'jarqueBera', 'joint', 'linear', 'restrictions', 'nested', 'hausman', 'overid', 'endogeneity']);
export type TestKind = z.infer<typeof testKind>;
const { reset, breuschPagan, white, jarqueBera, joint, linear, restrictions, nested, hausman, overid, endogeneity } = testKind.enum;

/** The tests 5.5 to 5.8 run: Check's diagnostics, joint and linear restrictions, the nested comparison of two runs, the Hausman test, and 2SLS's two. */
export const testRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal(reset) }),
  z.strictObject({ kind: z.literal(breuschPagan) }),
  // White's test in Wooldridge's special form: squared residuals on the fitted values and their square.
  z.strictObject({ kind: z.literal(white) }),
  z.strictObject({ kind: z.literal(jarqueBera) }),
  // Wald F: the terms are all zero.
  z.strictObject({ kind: z.literal(joint), terms: columns }),
  // t test: the weighted sum of coefficients equals value; direction adds the one-sided p in the expected sign's direction.
  z.strictObject({ kind: z.literal(linear), ...restriction.shape, direction: direction.optional() }),
  // Wald F: several restrictions together.
  z.strictObject({ kind: z.literal(restrictions), restrictions: z.array(restriction).min(1) }),
  // F test of this run's extra terms against a run it nests, on this run's sample. spec: the nested run's, as this run
  // names its variables; renamed: those the nested run's own frame calls otherwise, absent when there are none.
  z.strictObject({
    kind: z.literal(nested),
    against: z.strictObject({ runId: name, spec: modelSpec, pipelineHash: sha256, recipeHash: sha256, renamed: z.array(z.strictObject({ name, was: name })).min(1).optional() }),
  }),
  // Whether the fixed and random effects estimates differ, on either one's model (P2.2). time: the frame's name of the
  // panel's time column, whose period dummies the comparison leaves out; absent when none is declared.
  z.strictObject({ kind: z.literal(hausman), time: name.optional() }),
  // Whether 2SLS's instruments agree with one another, and whether OLS and 2SLS differ (P2.3).
  z.strictObject({ kind: z.literal(overid) }),
  z.strictObject({ kind: z.literal(endogeneity) }),
]);
export type TestRequest = z.infer<typeof testRequest>;

export const helperRequest = z.discriminatedUnion('kind', [
  // Reads the term in the form its recipes give it: log-level, log-log or level-log.
  z.strictObject({ kind: z.literal('logs'), term: name }),
  // term is the product of two 0/1 variables in the model: how much one's gap differs between the other's groups.
  z.strictObject({ kind: z.literal('gap'), term: name }),
  // at: the value of x for the marginal effect; the sample mean when absent.
  z.strictObject({ kind: z.literal('quadratic'), term: name, square: name, at: z.number().optional() }),
  // The effect of term at chosen values of by; at by's sample mean when absent.
  z.strictObject({ kind: z.literal('interaction'), term: name, by: name, interaction: name, at: z.array(z.number()).min(1).optional() }),
  // term's effect with every variable the terms built from it hold at its sample mean: when no one square or product is all of them.
  z.strictObject({ kind: z.literal('average'), term: name }),
]);
export type HelperRequest = z.infer<typeof helperRequest>;

export const sign = z.enum(['+', '-', '0', '?']);

/**
 * column: its name in the loaded file, before any Rename; term: a built term's recipe id, which survives renaming the
 * term; dummy: the id of one dummy, given exactly when the recipe makes dummies, because the ref names one coefficient.
 */
export const variableRef = z.union([z.strictObject({ column: name }), z.strictObject({ term: name, dummy: name.optional() })]);
export type VariableRef = z.infer<typeof variableRef>;

export const estimand = z.strictObject({
  text: z.string(),
  outcome: variableRef.nullable(),
  focus: variableRef.nullable(),
  unit: z.string().nullable(),
  reading: z.enum(['causal', 'association']).nullable(),
  expected: z.strictObject({ sign, why: z.string().optional(), at: isoTime }).nullable(),
});
export type Estimand = z.infer<typeof estimand>;

export const agentGuess = z.strictObject({
  candidate: name,
  betaSign: z.enum(['+', '-', '?']),
  covSign: z.enum(['+', '-', '?']),
  reason: z.string(),
  confidence: z.enum(['low', 'medium', 'high']),
  overridden: z.boolean().optional(),
});
export type AgentGuess = z.infer<typeof agentGuess>;

export const cardState = z.strictObject({
  card: name,
  status: z.enum(['not-checked', 'looks-fine', 'violated', 'cant-test', 'reasoned']),
  answers: z.record(z.string(), z.unknown()),
  note: z.string().optional(),
  agent: z.array(agentGuess).optional(),
});
export type CardState = z.infer<typeof cardState>;

export const datasetStep = z.enum(['data', 'clean', 'summary']);
export type DatasetStep = z.infer<typeof datasetStep>;
export const estimandStep = z.enum(['estimand', 'model', 'check', 'result', 'robustness', 'report']);
export type EstimandStep = z.infer<typeof estimandStep>;

// share: of this dataset's rows found in `with`; reverse: of `with`'s rows found in this one. null: the rows couldn't be compared.
const share = z.number().min(0).max(1).nullable();
export const overlap = z.strictObject({ with: sha256, share, reverse: share });
export type Overlap = z.infer<typeof overlap>;

/** The same units over time (P2.2): the unit column and, when one is named, the time column. */
export const panel = z.strictObject({ unit: name, time: name.nullable() }).refine((p) => p.time !== p.unit, 'the unit and the time are two columns');
export type Panel = z.infer<typeof panel>;

/**
 * clean and terms: the dataset's current pipeline and recipes, shared by every estimand on it. recipeHistory: the
 * recipes each column had before its current one, in loaded-file names, kept for good (rule 5, 5.1). panel: in
 * loaded-file names; null: one row per unit.
 */
export const dataset = z.strictObject({
  meta: datasetMeta,
  clean: z.array(cleanBlock),
  terms: z.array(termRecipe),
  overlap: z.array(overlap),
  recipeHistory: z.array(z.strictObject({ column: name, recipe: columnRecipe })),
  panel: panel.nullable(),
});
export type Dataset = z.infer<typeof dataset>;

export const thread = z.strictObject({
  id: name,
  dataset: sha256.nullable(),
  estimand,
  smallSample: z.boolean(),
  lockedRunId: name.nullable(),
  reached: z.array(estimandStep),
  // runId null: unlocked; reason: the answer to Why switch (4.3).
  lockLog: z.array(
    z.strictObject({ at: isoTime, runId: name.nullable(), openCards: z.array(name), reason: z.string().optional() }),
  ),
  cards: z.array(cardState),
  // Robustness rows by the locked run they were added under (5.8); standard: a row the app filled in, not yet the user's.
  robustness: z.record(name, z.array(z.strictObject({ runId: name, standard: z.literal(true).optional() }))),
  // The columns released in the confirm step, by their loaded-file names, as the variable of interest is (5.1).
  released: z.array(name),
});
export type Thread = z.infer<typeof thread>;

/**
 * A run as the UI holds it: its results live in the bridge and the project file, never in UI state (rule 5). panel: the
 * declaration it was asked for under, in its spec's names, or null (P2.2). columnRecipes: the recipes the loaded columns
 * had then, in loaded-file names (5.1).
 */
export const run = z.strictObject({
  id: name,
  threadId: name,
  createdAt: isoTime,
  parentId: name.optional(),
  spec: modelSpec,
  pipelineHash: sha256,
  recipeHash: sha256,
  panel: panel.nullable(),
  columnRecipes: z.record(name, columnRecipe),
  tests: z.array(testRequest),
  lookedAt: isoTime.optional(),
  note: z.string().optional(),
});
export type Run = z.infer<typeof run>;

/**
 * Kept in the app's settings folder, never in a .ctrs file (§7); projects: project ids; archived: Archive group took its
 * row out of the sidebar until it or one of its projects is restored (4.1).
 */
export const projectGroup = z.strictObject({ id: name, name, projects: z.array(name), archived: z.boolean() });
export type ProjectGroup = z.infer<typeof projectGroup>;

export const project = z.strictObject({
  id: name,
  name,
  createdAt: isoTime,
  track: z.enum(['data-first', 'question-first']),
  workflow: z.literal('regression'),
  datasets: z.array(dataset),
  pipelines: z.record(sha256, z.array(cleanBlock)),
  recipes: z.record(sha256, z.array(termRecipe)),
  threads: z.array(thread),
  // The Datasets steps reached, per dataset hash (4.2).
  reached: z.record(sha256, z.array(datasetStep)),
  runs: z.array(run),
});
export type Project = z.infer<typeof project>;
