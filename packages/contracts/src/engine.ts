// Engine messages (SPEC §8). This module carries the full results rule 5 hides, so renderer code imports it only through the bridge.
import { z } from 'zod';
import { ASK_LIMITS, NUMBERS_FIT, columnNumbers, duplicateRows, numbersFit, percent } from './ask';
import {
  cell,
  cleanBlock,
  columnKind,
  columnRecipe,
  datasetMeta,
  estimatorKind,
  fileFormat,
  frameKey,
  helperRequest,
  modelSpec,
  panel,
  presentCell,
  sampleName,
  seType,
  sha256,
  termRecipe,
  testKind,
  testRequest,
} from './model';
import { project } from './project';

const name = z.string().min(1);
const count = z.int().nonnegative();
const interval = z.tuple([z.number(), z.number()]);
const stat = z.number().nullable();

export const initResult = z.strictObject({
  versions: z.strictObject({
    python: name,
    pyodide: name.nullable(),
    numpy: name,
    scipy: name,
    pandas: name,
    statsmodels: name,
    patsy: name,
  }),
  // Milliseconds the engine spent importing pandas and statsmodels.
  loadMs: z.number().nonnegative(),
});
export type InitResult = z.infer<typeof initResult>;

// effects: what each enabled Clean block did, in order, and the rows left after it (5.2); warnings: plain-English notes
// on the built terms (5.5).
export const pipelineResult = z.strictObject({
  meta: datasetMeta,
  pipelineHash: sha256,
  recipeHash: sha256,
  effects: z.array(z.strictObject({ block: name, dropped: count, changed: count, kept: count })),
  warnings: z.array(z.string()),
});
export type PipelineResult = z.infer<typeof pipelineResult>;

// How many rows, and the first of them by position in the original file.
const someRows = { count, rows: z.array(count).max(100) };
// handled: whether an enabled block handles them.
const findingRows = { ...someRows, handled: z.boolean() };

/**
 * Clean's data health check (5.2) on the data as loaded, columns by their loaded names; created: the missing values the
 * pipeline's blocks make; repeats: the rows that share a unit and period with another, none without a declared time
 * column (P2.2). Validity only, never relationships with the outcome (rule 4).
 */
export const healthReport = z.strictObject({
  missing: z.array(z.strictObject({ column: name, ...findingRows })),
  // nearest: the other value closest to a numeric code; null for text or an infinity.
  codes: z.array(z.strictObject({ column: name, value: cell, nearest: z.number().nullable(), ...findingRows })),
  duplicates: z.strictObject(findingRows),
  constant: z.array(name),
  created: z.array(z.strictObject({ column: name, ...findingRows })),
  repeats: z.strictObject(findingRows),
});
export type HealthReport = z.infer<typeof healthReport>;

const agentColumn = { column: name, name, labels: z.array(cell).max(ASK_LIMITS.labels).optional() };

/**
 * What an ask may carry about the data (P3.2), no outcome and no model in it (rule 4). columns: the ones asked for, in that
 * order, as the cleaned data has them; column: its name in the loaded file; name: as it may be sent, "column 3" when the
 * name may be data; labels: a categorical, text or binary column's categories held by 10 rows or more, the most common
 * first. codes and duplicates: the health check's findings that may be sent, on the data as loaded; duplicates null: under
 * 10 rows. Names, labels and codes are whole: whoever builds the ask cuts them to length, so each label still names its value.
 */
export const agentSummary = z.discriminatedUnion('level', [
  z.strictObject({ level: z.literal('meaning'), columns: z.array(z.strictObject(agentColumn)) }),
  z.strictObject({
    level: z.literal('summaries'),
    columns: z.array(z.strictObject({ ...agentColumn, ...columnNumbers }).refine(numbersFit, NUMBERS_FIT)),
    codes: z.array(z.strictObject({ column: name, value: cell, share: percent })),
    duplicates: duplicateRows.nullable(),
  }),
]);
export type AgentSummary = z.infer<typeof agentSummary>;

/**
 * What Read values may show and send (P3.8): each column's different values, the most common first, with no count under
 * 10 (rule 1), or a column with too many of them, which sends none.
 */
export const columnValues = z.strictObject({
  columns: z.array(
    z.union([
      z.strictObject({
        column: name,
        values: z.array(z.strictObject({ value: presentCell, count: z.union([z.int().min(10), z.literal('fewer than 10')]) })).max(500),
      }),
      z.strictObject({ column: name, leftOut: z.literal('more than 500 different values') }),
    ]),
  ),
});
export type ColumnValues = z.infer<typeof columnValues>;

// Rows per unit: the fewest, the average and the most.
const rowsPerUnit = z.tuple([count, z.number().nonnegative(), count]);

/** What the cleaned data's panel is (P2.2), from its columns alone (rule 4). */
export const panelShape = z.strictObject({
  units: count,
  rowsPerUnit,
  // Rows with no unit, which count in neither of the above.
  noUnit: z.strictObject(someRows),
  // null without a time column. balanced: every unit has every period; repeats: the rows that share a unit and period
  // with another; noTime: the rows with no time value, which can't be checked for that.
  periods: z
    .strictObject({ count, balanced: z.boolean(), repeats: z.strictObject(someRows), noTime: z.strictObject(someRows) })
    .nullable(),
});
export type PanelShape = z.infer<typeof panelShape>;

/**
 * What a fixed effects model can't hold on the rows it uses (P2.2). neverChange: the regressors that never change within
 * a unit. collinear: each set the unit effects make collinear. leaveOut: the terms the set's period dummies already hold,
 * such as experience; null when which to leave out is the user's choice.
 */
export const fixedEffectsTerms = z.strictObject({
  neverChange: z.array(name),
  collinear: z.array(z.strictObject({ terms: z.array(name).min(2), leaveOut: z.array(name).min(1).nullable() })),
});
export type FixedEffectsTerms = z.infer<typeof fixedEffectsTerms>;

/** A page of the data grid; positions are the rows' places in the original file. */
export const rowsResult = z.strictObject({ total: count, positions: z.array(count), values: z.array(z.array(cell.nullable())) });
export type RowsResult = z.infer<typeof rowsResult>;

// unitConstant: whether the column never changes within a unit of the panel (P2.2); absent when no unit is asked about.
const summarized = { name, count, missing: count, unitConstant: z.boolean().optional() };

export const columnSummary = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('numeric'),
    ...summarized,
    mean: stat,
    sd: stat,
    min: stat,
    q1: stat,
    median: stat,
    q3: stat,
    max: stat,
    // shares: each bar's share of the column's finite values.
    histogram: z.strictObject({ edges: z.array(z.number()), counts: z.array(count), shares: z.array(z.number()) }),
  }),
  z.strictObject({
    kind: z.literal('categorical'),
    ...summarized,
    // share: of the column's values that aren't missing.
    frequencies: z.array(z.strictObject({ value: cell, count, share: z.number() })),
  }),
  z.strictObject({ kind: z.literal('other'), ...summarized }),
]);
export type ColumnSummary = z.infer<typeof columnSummary>;

export const summaryResult = z.strictObject({
  columns: z.array(columnSummary),
  correlations: z.strictObject({ columns: z.array(name), matrix: z.array(z.array(stat)) }),
  scatter: z.array(z.strictObject({ x: name, y: name, xs: z.array(z.number()), ys: z.array(z.number()) })),
});
export type SummaryResult = z.infer<typeof summaryResult>;

/**
 * Check's plots and tables (5.6), a panel model's on its transformed data; rows are positions in the original file.
 * leverage, cooks, studentized and influential: OLS only.
 */
export const diagnoseResult = z.strictObject({
  rows: z.array(count),
  fitted: z.array(z.number()),
  residuals: z.array(z.number()),
  leverage: z.array(z.number()).optional(),
  cooks: z.array(z.number()).optional(),
  // Each row's residual in standard deviations, estimated without that row; null where that can't be stated (section 8).
  studentized: z.array(z.number().nullable()).optional(),
  // Why some rows have none.
  noStudentized: z.string().optional(),
  // The rows whose Cook's distance is above the cut-off, 4/n (5.6).
  influential: z.strictObject({ cutoff: z.number(), rows: z.array(count) }).optional(),
  qq: z.strictObject({ theoretical: z.array(z.number()), sample: z.array(z.number()) }),
  skewness: z.number(),
  kurtosis: z.number(),
  // seFactor: the VIF's square root, how many times wider the SE is than with unrelated regressors.
  vif: z.array(z.strictObject({ term: name, value: z.number(), seFactor: z.number() })),
  // The most correlated pairs of regressors, largest first.
  pairs: z.array(z.strictObject({ terms: z.tuple([name, name]), correlation: z.number() })),
});
export type DiagnoseResult = z.infer<typeof diagnoseResult>;

// The results rule 5 hides. Statistics under the model's SE type; hc3 is the small-sample column (rule 10).
const statP = z.strictObject({ statistic: z.number(), df: z.array(count), p: z.number() });
// The engine's reading under rule 10: significant at 5 percent under the SE the conclusion follows, borderline when
// the model's SEs and HC3 disagree. It gives the significance away, so rule 5 hides it with t and p.
const conclusion = z.strictObject({ significant: z.boolean(), borderline: z.boolean() });

// In place of a standard error the data can't give, why (section 8): the t, p and interval made from it go with it.
const noSe = z.strictObject({ unavailable: name });
export type NoSe = z.infer<typeof noSe>;
const column = z.strictObject({ se: z.number(), t: z.number(), p: z.number(), ci: interval });
const estimated = { term: name, estimate: z.number(), classicalSe: z.union([z.number(), noSe]) };

// se, t, p, ci: the model's SE column. ownSignificant: its own p's verdict, which judges a robustness row under another
// SE type (5.8), given exactly when that column is. A coefficient carries its conclusion exactly when that column and,
// where the estimand shows one, the HC3 column can both be given.
export const coef = z.union([
  z.strictObject({ ...estimated, ...column.shape, ownSignificant: z.boolean(), hc3: column.optional(), conclusion }),
  z.strictObject({ ...estimated, ...column.shape, ownSignificant: z.boolean(), hc3: noSe }),
  z.strictObject({ ...estimated, ...noSe.shape, hc3: z.union([column, noSe]).optional() }),
]);
export type Coef = z.infer<typeof coef>;

// The variable of interest is the product of two 0/1 variables that are both in the model, one perhaps held by fixed
// effects' unit effects: how much the gap between of's two groups differs between at's (5.7).
const extraGap = z.strictObject({ term: name, of: name, at: name });
// The exact percentage change is beyond what a number holds, so the effect is in log points of the outcome (5.7).
const percentTooLarge = z.literal(true).optional();

// In place of an overall F the engine can't stand behind, why: too few clusters, or an outcome or regressors that don't
// vary enough for the SEs it is made with to test every slope together.
const noF = z.strictObject({ kind: z.enum(['too-few-clusters', 'too-little-variation']), unavailable: name });
const besideF = z.union([statP, noF]).optional();

const instrumentsF = z.strictObject({ stat: z.number(), p: z.number(), df: z.tuple([count, count]), classical: z.union([statP, noF]) });
// One of 2SLS's two regressions on the instruments and the other regressors, with the Wald F of the instruments
// together under the model's SE type.
const onInstruments = { coefs: z.array(coef), f: z.union([instrumentsF, noF]) };

export const estimateResult = z.strictObject({
  estimator: estimatorKind,
  n: count,
  df: count,
  // Rows each variable's missing values cost.
  rowsLost: z.record(z.string(), count),
  coefs: z.array(coef),
  // The regressors whose values in the estimation sample are exactly 0 and 1: each reads as its two groups (5.7).
  binary: z.array(name),
  gap: extraGap.optional(),
  // OLS's R-squared, the within one for fixed effects, the overall one for random effects, none for 2SLS; adjR2: OLS only.
  r2: z.number().optional(),
  adjR2: z.number().optional(),
  // The overall Wald F of the slopes under the model's SE type, with the classical and HC3 ones beside it.
  f: z.union([z.strictObject({ stat: z.number(), p: z.number(), df: z.tuple([count, count]), robust: z.boolean(), classical: besideF, hc3: besideF }), noF]),
  seType,
  clusterBy: name.optional(),
  // Fixed and random effects only (P2.2). belowMost: the units with fewer rows than the most; singletons: the units with one row; absorbed: the unit effects fixed effects
  // absorbed; r2: random effects' three; unitShare: the share of the error variance that belongs to the units. Rule 5
  // hides r2 and unitShare with the result's r2.
  panel: z
    .strictObject({
      units: count,
      rowsPerUnit,
      belowMost: count,
      singletons: count,
      absorbed: count.optional(),
      r2: z.strictObject({ within: z.number(), between: z.number(), overall: z.number() }).optional(),
      unitShare: z.number().optional(),
    })
    .optional(),
  // 2SLS only (P2.3): the endogenous regressor's regression, and the outcome's, which rule 5 hides whole. partialR2: the
  // instruments' share of what the other regressors leave of the endogenous one; weak: an F under 10, absent with no F.
  firstStage: z
    .strictObject({ ...onInstruments, partialR2: z.number(), weak: z.boolean().optional() })
    .refine((s) => ('stat' in s.f) === (s.weak !== undefined), 'weak comes with an F, and only then')
    .optional(),
  reducedForm: z.strictObject(onInstruments).optional(),
  // Minimum detectable effect (5.5): from 2.8 times the SE the conclusion follows, in the unit of the result's reading
  // (level: of y per unit of x; percent: of y; elasticity; perPercent: of y per 1 percent of x); se: that SE; at: each
  // variable's sample mean the focus's marginal effect is read at, when the model holds terms built from the focus.
  // In its place when the SE it is made from can't be given, why (section 8).
  mde: z.union([z.strictObject({ value: z.number(), se: z.number(), unit: z.enum(['level', 'percent', 'elasticity', 'perPercent']), at: z.record(name, z.number()).optional(), percentTooLarge }), noSe]),
})
  .refine((r) => ['fe', 're'].includes(r.estimator) === (r.panel !== undefined), 'panel comes with fixed and random effects, and only them')
  .refine((r) => (r.estimator === 'ols') === (r.adjR2 !== undefined), 'adjR2 comes with OLS, and only it')
  .refine((r) => r.estimator !== 'ols' || r.r2 !== undefined, 'r2 comes with every OLS result')
  .refine((r) => r.estimator !== '2sls' || r.r2 === undefined, '2SLS has no r2')
  .refine(
    (r) => [r.firstStage, r.reducedForm].every((part) => (part !== undefined) === (r.estimator === '2sls')),
    'the first stage and the reduced form come with 2SLS, and only it',
  );
export type EstimateResult = z.infer<typeof estimateResult>;

const answeredTest = z.strictObject({
  test: testKind,
  statistic: z.number(),
  df: z.array(z.number()).optional(),
  p: z.number(),
  reading: z.string(),
  // The test's terms; absent for diagnostics of the whole model.
  terms: z.array(name).optional(),
  // The null as written, e.g. "educ = exper".
  hypothesis: z.string().optional(),
  oneSidedP: z.number().optional(),
  // The nested run it compares with.
  against: name.optional(),
  classical: statP.optional(),
  hc3: statP.extend({ oneSidedP: z.number().optional() }).optional(),
  // The hausman test only, whose own statistic is the robust F with its two degrees of freedom: the textbook
  // chi-squared beside it, or why it can't be computed (P2.2).
  textbook: z.union([z.strictObject({ ...statP.shape, df: count }), z.strictObject({ unavailable: name })]).optional(),
  // Under clustered SEs, and only there: how many units or clusters identify the test's 0/1 terms, null when it has none
  // (P2.2). Under 10 the test carries the few-units warning.
  identifyingUnits: count.nullable().optional(),
  // significant: the test rejects its null at 5 percent.
  conclusion,
}).refine((t) => (t.test === 'hausman') === (t.textbook !== undefined), 'textbook comes with the hausman test, and only it');
// unavailable: why the data can't give the test (section 8), which the bridge holds from the engine's no-test refusal.
export const testResult = z.union([answeredTest, z.strictObject({ test: testKind, unavailable: name })]);
export type TestResult = z.infer<typeof testResult>;

const errors = z.strictObject({ se: z.number(), ci: interval });
// A reading: its estimate with its SE and interval under the model's SEs, or why those can't be given (section 8), and
// the same under HC3 in a small-sample estimand.
const reading = <More extends z.ZodRawShape>(more: More) => {
  const shared = { estimate: z.number(), hc3: z.union([errors, noSe]).optional(), ...more };
  return z.union([z.strictObject({ ...shared, ...errors.shape }), z.strictObject({ ...shared, ...noSe.shape })]);
};
const withCi = reading({});

const logForm = z.enum(['log-level', 'log-log', 'level-log']);
// exact: 100(e^c - 1) of the combination c, the outcome's change in percent; log-level only (5.5).
const exact = { exact: withCi.optional(), percentTooLarge };
const combination = reading(exact);
// form: which of the outcome and the term are logged, so the combination reads in percent, as an elasticity, per 1 percent of the term (level-log, its weights scaled by 1/100) or in levels.
const effectForm = z.enum(['level', ...logForm.options]);
const quadratic = { kind: z.literal('quadratic'), form: effectForm, at: z.number(), marginal: combination };

export const helperResult = z.union([
  // effect: 100b percent (log-level), an elasticity (log-log) or b/100 per 1 percent (level-log); exact: 100(e^b - 1), log-level only.
  z.strictObject({
    kind: z.literal('logs'),
    form: logForm,
    effect: withCi,
    exact: withCi.optional(),
    percentTooLarge,
  }),
  // effect: the product's coefficient, in the outcome's own units.
  z.strictObject({ kind: z.literal('gap'), of: name, at: name, effect: withCi }),
  z.strictObject({ ...quadratic, turningPoint: withCi, sharePast: z.number().min(0).max(1) }),
  // With a square's coefficient of 0 there is no turning point, and why stands in its place (5.5).
  z.strictObject({ ...quadratic, turningPoint: noSe }),
  z.strictObject({ kind: z.literal('interaction'), form: effectForm, effects: z.array(reading({ ...exact, at: z.number() })) }),
]);
export type HelperResult = z.infer<typeof helperResult>;

/** What the project file keeps of a run beyond its spec (5.11: files are not blinded): each test's result beside its request. */
export const runResults = z.strictObject({ result: estimateResult, tests: z.array(z.strictObject({ request: testRequest, result: testResult })) });
export type RunResults = z.infer<typeof runResults>;

const keyed = { key: frameKey, spec: modelSpec, smallSample: z.boolean() };
// The run's frame names of the dataset's columns that have recipes, each with its recipe in frame names (5.1).
const recipes = z.record(name, columnRecipe);
// Every recipe the loaded columns have or had (P2.3); null for a model already looked at.
const recorded = z.array(z.strictObject({ name, inputs: z.array(name) })).nullable();
// JSON carries a file's bytes as base64.
const fileBytes = z.base64().transform(z.util.base64ToUint8Array);

export const requests = {
  init: { payload: z.strictObject({}), result: initResult },
  loadDataset: { payload: z.strictObject({ name, format: fileFormat, bytes: z.instanceof(Uint8Array) }), result: datasetMeta },
  // bytes: the sample file as bundled, which the project keeps in data/ like any loaded file; its hash is meta.hash.
  loadSample: { payload: z.strictObject({ name: sampleName }), result: z.strictObject({ meta: datasetMeta, bytes: fileBytes }) },
  // share: of a's rows found in b on their shared columns; null when those columns can't tell rows apart (5.4).
  compareRows: { payload: z.strictObject({ a: sha256, b: sha256 }), result: z.strictObject({ share: z.number().min(0).max(1).nullable() }) },
  applyPipeline: {
    payload: z.strictObject({ dataset: sha256, clean: z.array(cleanBlock), terms: z.array(termRecipe) }),
    result: pipelineResult,
  },
  // The first pair of columns that together identify every row as P2.2 describes, in loaded-file names. No outcome and
  // no model (rule 4).
  suggestPanel: { payload: z.strictObject({ dataset: sha256 }), result: z.strictObject({ unit: name, time: name }).nullable() },
  // panel: in the frame's names.
  panelShape: { payload: z.strictObject({ key: frameKey, panel }), result: panelShape },
  // spec: the fixed effects model; time: the panel's time column in the frame, whose period dummies stay.
  fixedEffectsTerms: {
    payload: z.strictObject({
      key: frameKey,
      spec: modelSpec.refine((s) => s.estimator.kind === 'fe', 'a fixed effects model'),
      time: name.nullable(),
    }),
    result: fixedEffectsTerms,
  },
  // panel: the dataset's declaration, in loaded-file names.
  healthCheck: { payload: z.strictObject({ key: frameKey, panel: panel.nullable() }), result: healthReport },
  // columns: by their loaded-file names, with their types as the project holds them.
  agentSummary: {
    payload: z.strictObject({
      key: frameKey,
      columns: z.array(z.strictObject({ column: name, kind: columnKind })).min(1),
      level: z.enum(['meaning', 'summaries']),
    }),
    result: agentSummary,
  },
  // columns: by their loaded-file names.
  columnValues: { payload: z.strictObject({ key: frameKey, columns: z.array(name).min(1) }), result: columnValues },
  // positions: only these rows of the frame, in this order, such as a health finding's.
  rows: {
    payload: z.strictObject({ key: frameKey, offset: count, limit: z.int().min(1).max(1000), positions: z.array(count).max(1000).optional() }),
    result: rowsResult,
  },
  // unit: the panel's unit column in the frame, which asks for each column's unitConstant.
  summarize: {
    payload: z.strictObject({
      key: frameKey,
      columns: z.array(z.strictObject({ name, kind: columnKind })),
      correlate: z.array(name),
      scatter: z.array(z.tuple([name, name])),
      unit: name.optional(),
    }),
    result: summaryResult,
  },
  // focus: the frame's names rule 5 already hides; released: the estimand's releases. built: every other column the data
  // show is built from them, row by row, after the releases; releasable: those only the releasable rule hides with
  // nothing released (5.1). No outcome: what is inferred about columns never involves it (rule 4).
  builtFromFocus: {
    payload: z.strictObject({ key: frameKey, focus: z.array(name), released: z.array(name) }),
    result: z.strictObject({ built: z.array(name), releasable: z.array(name) }),
  },
  // spec: the 2SLS model with the variable just dropped, instrument, among its instruments; recipes and recorded: as
  // estimate takes them. null, or a bad-instrument, collinear or bad-request error with the reason estimate would give
  // (P2.3).
  judgeInstrument: {
    payload: z
      .strictObject({ key: frameKey, spec: modelSpec, instrument: name, recipes, recorded })
      .refine((p) => p.spec.estimator.kind === '2sls' && p.spec.estimator.instruments.includes(p.instrument), 'one of the instruments of a 2SLS model'),
    result: z.null(),
  },
  // recipes: the minimum detectable effect reads a loaded column by its recipe, like the helpers. recorded: with 2SLS and
  // only it, every recipe the loaded columns have or had, by which the engine refuses an instrument that holds the outcome
  // or the endogenous regressor (P2.3); null for a model already looked at, which isn't judged again.
  estimate: {
    payload: z
      .strictObject({ ...keyed, focus: name, recipes, recorded: recorded.optional() })
      .refine((p) => (p.spec.estimator.kind === '2sls') === (p.recorded !== undefined), 'recorded comes with 2SLS, and only it'),
    result: estimateResult,
  },
  // recipes: a test of an extra gap words its null by the product's, which a loaded column may be (P2.1).
  runTest: { payload: z.strictObject({ ...keyed, test: testRequest, recipes }), result: answeredTest },
  // recipes: the helpers read a loaded column by its recipe, like the same recipe built in Model (5.5).
  helper: { payload: z.strictObject({ ...keyed, helper: helperRequest, recipes }), result: helperResult },
  diagnose: { payload: z.strictObject({ key: frameKey, spec: modelSpec }), result: diagnoseResult },
  exportPython: { payload: z.strictObject({ project }), result: z.strictObject({ script: z.string() }) },
  exportStata: { payload: z.strictObject({ project }), result: z.strictObject({ script: z.string() }) },
} satisfies Record<string, { payload: z.ZodType; result: z.ZodType }>;

export type Requests = typeof requests;
export type RequestType = keyof Requests;
export type Payload<T extends RequestType> = z.infer<Requests[T]['payload']>;
export type Result<T extends RequestType> = z.infer<Requests[T]['result']>;

/** agentSummary's payload but for the frame, which whoever asks the engine adds. */
export type AgentSummaryRequest = Omit<Payload<'agentSummary'>, 'key'>;

/** What the engine answers instead of a result: a kind the caller can branch on and, but for its own faults, a plain-English message. */
export const engineError = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('bad-request'), message: name }),
  // The data can't give the test asked for under these SEs; the message says why. The bridge holds it as the test's result.
  z.strictObject({ kind: z.literal('no-test'), message: name }),
  // The engine no longer holds the dataset or pipeline a request names; the client re-sends it and retries once.
  z.strictObject({ kind: z.literal('missing-dataset'), message: name }),
  z.strictObject({ kind: z.literal('missing-pipeline'), message: name }),
  // fault: where the parser failed, for the console only, when it was the parser that refused the file.
  z.strictObject({ kind: z.literal('unreadable-file'), message: name, fault: name.optional() }),
  // MLR.3: estimation stops and names the collinear terms.
  z.strictObject({ kind: z.literal('collinear'), message: name, terms: z.array(name).min(2) }),
  // Fixed effects can't estimate regressors that never change within a unit (P2.2).
  z.strictObject({ kind: z.literal('never-changes'), message: name, terms: z.array(name).min(1) }),
  // The Hausman test has no coefficient that both estimators estimate.
  z.strictObject({ kind: z.literal('nothing-to-compare'), message: name }),
  // A variable can't be an instrument, or stay beside one, for the reason the message gives (P2.3).
  z.strictObject({ kind: z.literal('bad-instrument'), message: name, terms: z.array(name).min(1) }),
  // A panel's time column holds something other than whole numbers or dates.
  z.strictObject({ kind: z.literal('not-a-time'), message: name, column: name }),
  z.strictObject({ kind: z.literal('log-nonpositive'), message: name, column: name, rows: z.int().positive() }),
  // An error the engine's code didn't expect: where it happened, for the console only. The client writes the user's words (section 8).
  z.strictObject({ kind: z.literal('internal'), fault: name }),
]);
export type EngineErrorBody = z.infer<typeof engineError>;

export const requestEnvelope = z.strictObject({ id: name, type: z.enum(Object.keys(requests) as [RequestType, ...RequestType[]]), payload: z.unknown() });
export type RequestEnvelope = z.infer<typeof requestEnvelope>;

export const responseEnvelope = z.discriminatedUnion('ok', [
  z.strictObject({ id: name, ok: z.literal(true), result: z.unknown() }),
  z.strictObject({ id: name, ok: z.literal(false), error: engineError }),
]);
export type ResponseEnvelope = z.infer<typeof responseEnvelope>;
