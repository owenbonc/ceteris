// Help's entries (SPEC 5.13), written once and shared by Help and the info links beside each rule, so the two can't drift.
import { useState, type ReactNode } from 'react';
import { actions, plainMessage } from '../state';
import { Button, Tip } from './buttons';
import { Skeleton } from './card';
import { Icon } from './icons';
import { SidePeek } from './overlays';
import { StatusLegend } from './status';
import { Table, Td, Th } from './table';

/** Every entry has the same shape: the rule in one line, why it exists, what it means for the user's work, its source. */
export type HelpEntry = { id: string; title: string; rule: string; why: string; means: string; source: string };

export const WHY: HelpEntry[] = [
  {
    id: 'lockrule',
    title: "Why the result waits for the lock",
    rule: "The result on your variable of interest appears when you lock the model with Lock and see result: its estimate, t, p and confidence interval; the same for every term built from it; any joint test that includes them; their interpretation helpers; and R-squared, adjusted R-squared and the overall F. Its standard error and the minimum detectable effect show before; neither shows the estimate or its sign. Locking a model is that model's look, and it is logged. An estimand is the quantity you set out to estimate: the coefficient on your variable of interest, for a given outcome, unit and reading. It is planned when its question, outcome and variable of interest, as they stand at its first estimate, were set before the result of any other estimand on its dataset was seen. One set after such a result is marked Exploratory, and so is one whose outcome or variable of interest changed after it (rewording the question changes nothing), one moved after it onto the dataset looked at, and one asked on data that shares more than 10 percent of its rows with the data its lead came from.",
    why: "Trying models is so cheap here that live results would invite searching for significance, even without meaning to. R-squared waits too, because comparing it across models that add or drop a term built from your variable of interest shows whether that term matters. An estimand prompted by a result is weaker evidence than one written beforehand: checking twelve subgroups at 5 percent finds at least one \"significant\" by chance about half the time.",
    means: "Having a position is fine: the lock asks only that your position doesn't decide which evidence counts. Change the model as often as you like; nothing is blocked. You can lock, see the result, then change the model: that unlocks it, the changed model starts hidden, and the run you saw stays in History. The report says \"Pre-specified\" if the model you report was the first one you locked, otherwise \"Chosen after looking at M of N models\". Locking a different model after a look asks Why switch to this model?; the answer is optional, and the report shows it or \"no reason given\". Write the subgroups you mean to study, with their outcomes and variables of interest, before the first lock, so they count as planned; an exploratory estimand is never blocked, and the report says which is which. To test a lead as a planned estimand, add data you have not looked at and use Ask on another dataset. The lock is about looking on purpose, not secrecy: a regression's result can be worked out from the correlations and standard deviations on Summary (with one regressor, the slope is the correlation times the standard deviation of y over that of x). If you do that sum, you have looked.",
    source: "Gelman and Loken, the garden of forking paths; CMA and European Commission guidance on econometric evidence.",
  },
  {
    id: 'builtfrom',
    title: "Terms built from your variable of interest",
    rule: "A term is built from your variable of interest when its values come from it: its log, its square, its product with another column, or a group it splits. Its result stays hidden with your variable's until you lock the model; a column built only from controls shows.",
    why: "A term built from your variable carries its effect in another form. With female as the variable of interest, married women (marrfem) and single women (singfem) split female in two, so their coefficients would show the gap between women and men before the lock.",
    means: "A term you build in Ceteris carries its recipe, so the app knows it. A column that arrives already built in your file is found only when the data show it, row by row, so the Estimand page lists what it knows and asks about the rest: add any it missed, or say there are no others. A column you add stays built from your variable for good. A column whose every value falls inside one group of your variable may be an ordinary control instead: with a school-level treatment as your variable, each school's size sits inside one group of it, just as a term built from it would. Such a row carries a tick; untick it to release the column, so its result shows before the lock. The release is logged and listed in the report, and you can tick it back.",
    source: "SPEC rule 5 and sections 5.1 and 5.4.",
  },
  {
    id: 'question',
    title: "The estimand comes first",
    rule: "The outcome, the variable of interest, the reading (causal effect or descriptive association) and the sign you expect are set on the Estimand page, before the first estimate. At the first estimate all four are fixed: the sign can't be edited, and changing the outcome, the variable of interest or the reading starts a new estimand in the same project, with its own expected sign, history and lock.",
    why: "A sign picked after seeing the estimate is not a prediction, and switching the outcome, the variable of interest or the reading after a look is a search across results. Fixing them first makes the test you run later a test of what you set out to ask.",
    means: "Pick the sign in one tap; None and Unsure are honest answers. It shows beside the result on Result and in the report, so you and a reader see whether theory and data agreed. The report lists every estimand.",
    source: "Gelman and Loken, the garden of forking paths.",
  },
  {
    id: 'se',
    title: "Standard errors",
    rule: "HC1 robust standard errors are the headline. Once any model in an estimand has under 250 rows, an HC3 column sits beside them for every model in that estimand and the conclusion follows HC3. Once on, it never switches off for that estimand. The one exception is a robustness row under another SE type, which is judged by its own p. When observations come in groups (students in schools, workers in firms, repeated years of one unit), cluster-robust SEs by the grouping column are one of the types: name that column in Check's MLR.2 card and it suggests them, with a link to set them in Model, and Robustness adds a cluster-robust row. On a dataset declared as a panel every model starts with SEs clustered by the unit, and fixed and random effects offer those, classical ones, and SEs clustered by a column that never changes within the unit, such as the region each firm stays in. No test picks the type.",
    why: "HC1 is what Stata and most published work report, so you can check numbers. HC3 behaves better in small samples. Rows in one group share shocks, so SEs that treat them as independent come out too small; cluster-robust SEs allow any correlation within a group. With few groups, under about 40, they still tend to be too small, so the app warns under 40. A test can rest on fewer groups than the model: under clustered SEs, one that fewer than 10 identify tends to reject too often, and says so. Choosing by a pretest distorts the final test.",
    means: "If the model's own SEs and HC3 disagree at the 5 percent level, the reading calls the result borderline. A clustered model's conclusion and minimum detectable effect follow its cluster-robust SE, with the number of clusters minus 1 degrees of freedom, and the HC3 column shows only beside models that aren't clustered. Changing only the SE type after a look keeps the estimate and R-squared you already saw; the new t, p, confidence interval and F wait for the next lock. Clustering uses only the rows that have the grouping column, so a change into, out of or between cluster columns starts a new hidden result.",
    source: "Long and Ervin (2000).",
  },
  {
    id: 'mde',
    title: "Minimum detectable effect",
    rule: "Before the lock, beside Lock and see result, the app shows the smallest effect this model could reliably detect: the standard error times the sum of two t values at its degrees of freedom, 2.8 in large samples, 2.90 at 30 degrees of freedom and 3.11 at 10, in the units the result's reading will use: a percentage of y when y is logged, an elasticity when both are. When that percentage is too large for a number, it stays in log points of y and names the fix: rescale x. For the product of two 0/1 variables it is an extra gap, how much one variable's gap differs between the other's two groups, always in y's own units. When the model holds a square of x, its log or an interaction with it, the effect of one more x depends on where you read it, so the app reads it at the average: of x for a square or a log, of the other variable for an interaction, a 0/1 variable at its share of 1s, each over the rows the model used. The standard error is then that effect's own, worked out from the coefficients together, and its row says \"SE of x's effect\".",
    why: "It tells you whether this data can detect an effect worth knowing, without showing the estimate or its sign. With a square, x's own coefficient is its effect at x = 0, which may be far from any row, so the average is the honest place to read it.",
    means: "If the smallest detectable effect is larger than any effect you would find plausible, a \"no effect\" result will not mean much. The result is read the same way once you lock: a square or an interaction at the average, marked \"(its mean)\", until you type another value to read it at; an interaction with a 0/1 variable at 0 and at 1; and at the averages where no one square or product holds all of x's effect. Its p value and what it says of significance are then of that effect, not of x's own coefficient.",
    source: "5 percent two-sided test with 80 percent power: t(0.975) + t(0.80), 1.96 + 0.84 = 2.8 in large samples. This sum is the standard approximation, not the exact answer of the noncentral t distribution.",
  },
  {
    id: 'status',
    title: "Assumption statuses",
    rule: "A testable assumption looks fine when its tests don't reject at 5 percent, and is violated when they do. Normality is violated only where your result rests on it: under fixed effects with classical SEs and under 250 rows. Otherwise it looks fine on a rejection too: the SEs are robust, the conclusion follows HC3, or there are 250 rows or more and the tests rest on large-sample results. When fixed and random effects differ, a fixed effects model’s card looks fine, and so does a 2SLS model’s when OLS and 2SLS differ: that is consistent with the choice. An assumption the data can't test never shows looks fine; its best status is reasoned through.",
    why: "A pass on something that was never tested would be a fake test.",
    means: "Looks fine means no evidence against, not confirmed. Open assumptions never block the lock; the report lists them.",
    source: "Wooldridge, Introductory Econometrics, assumptions MLR.1 to MLR.6.",
  },
  {
    id: 'collinear',
    title: "No perfect collinearity (MLR.3)",
    rule: "A column that never varies, or a term that is an exact combination of other terms, can't enter a model. Clean notes a column that never varies; Model stops the estimate and names the terms that are collinear.",
    why: "With no variation, or with an exact combination, the data can't tell the terms' effects apart, so there is no single set of estimates.",
    means: "Leave the column out, or drop one term of the combination; with dummies, the base group is left out for you. Terms that move closely together without being exact are a different matter: they cost precision, show as a VIF on Check, and are not a violation.",
    source: "Wooldridge, Introductory Econometrics, assumption MLR.3.",
  },
  {
    id: 'estimator',
    title: "Choosing the estimator on a panel",
    rule: "On a dataset declared as a panel you choose between pooled OLS, fixed effects and random effects, and the app chooses none: there is no default, and no test changes your choice. Changing the estimator makes a new model, whose result waits for the lock.",
    why: "The three rest on different assumptions about what is fixed about each unit. Fixed effects compares a unit with itself over time, so anything about it that doesn't change drops out. Random effects also compares units with each other, which is more precise, and is biased if what is fixed about a unit is related to your regressors; so is pooled OLS. Choosing whichever estimator a test prefers distorts the final result, as choosing standard errors by a test does.",
    means: "Decide by reasoning about what is fixed about a unit (ability, management, geography) and whether it is related to your regressors. The card Fixed or random effects on Check tests whether the two sets of estimates differ (the Hausman test, and a version of it that holds under clustered standard errors). It shows before the lock as a statistic, its degrees of freedom and its p value: that says whether the two differ, with neither estimate and no sign. With the standard errors on screen it can give the size of the gap between the two, exactly when it compares one coefficient. If you have looked at one, that narrows down the other, so working it out is a look the app can't log.",
    source: "Wooldridge, Introductory Econometrics, chapter 14; Hausman (1978); Mundlak (1978).",
  },
  {
    id: 'within',
    title: "What fixed effects can't estimate",
    rule: "Fixed effects can't take a variable that never changes within a unit, or variables the unit effects make exact combinations of each other. The estimate stops and names each one with the reason.",
    why: "Fixed effects uses only how a unit changes over time. A person's years of schooling that never change leave nothing to use. Experience that grows by one each year is, within a person, the same as the passing of time, so beside a dummy for every period it adds nothing they don't already hold.",
    means: "Leave the variable out: its effect, together with everything else fixed about the unit, is already held constant. Or use random effects, which can estimate it but assumes that what is fixed about a unit is unrelated to your regressors. When your variable of interest is the one that never changes, fixed effects is off.",
    source: "Wooldridge, Introductory Econometrics, chapter 14, assumption FE.3.",
  },
  {
    id: 'instruments',
    title: "What can be an instrument",
    rule: "One regressor at a time can have instruments, and the model is then estimated by two-stage least squares (2SLS). A variable can't be an instrument when it is in the equation, when it is the outcome, is built from it or is what it is built from, when it is built from the regressor it stands in for, or when it is an exact combination of the other instruments and regressors. A term built from that regressor can't stay beside it either.",
    why: "An instrument has to move the regressor and reach the outcome only through it. A variable that is another form of the regressor is as endogenous as the regressor is. One that holds the outcome would put it in the first stage, which shows before the lock, and give the result away.",
    means: "Look for something that shifts the regressor for reasons that have nothing to do with the outcome, and say why on Check. Two endogenous regressors, or instruments with fixed or random effects, come later. SEs are HC1, classical or clustered, with the small-sample t and F of Stata's ivregress 2sls, small.",
    source: "Wooldridge, Introductory Econometrics, chapter 15; SPEC rule 5.",
  },
  {
    id: 'firststage',
    title: "Why the first stage shows and the reduced form waits",
    rule: "With instruments, the first stage (your regressor on the instruments) shows before the lock. The reduced form (your outcome on the instruments) shows with the result, once you lock the model.",
    why: "The first stage holds no outcome, so it says nothing about the effect, and you need it to judge whether the instruments work. The reduced form gives the effect away: with one instrument, the 2SLS estimate is the reduced form divided by the first stage.",
    means: "Judge the instruments by the first stage before you lock. An instrument that holds the outcome is refused, because it would bring the result into the first stage.",
    source: "SPEC rule 5; Wooldridge, Introductory Econometrics, chapter 15.",
  },
  {
    id: 'weak',
    title: "Weak instruments and the rule of thumb of 10",
    rule: "A first-stage F of the instruments of 10 or more counts as strong enough. Under 10 the relevance card (2SLS.3) reads violated, and the result opens with a warning.",
    why: "Instruments that barely move the regressor leave 2SLS leaning toward OLS's estimate, with a standard error too small to trust, even in a large sample.",
    means: "Look for an instrument that moves the regressor more; adding weak ones makes it worse. Weak isn't the same as unrelated, which is what 2SLS needs at the least. The 10 was worked out for the classical F, which stands beside the robust one.",
    source: "Staiger and Stock (1997); Wooldridge, Introductory Econometrics, chapter 15.",
  },
  {
    id: 'exclusion',
    title: "Why instruments stop at reasoned through",
    rule: "No test shows that an instrument is valid, so 2SLS.4 never reads looks fine. You answer two questions for each instrument, and the best status is reasoned through.",
    why: "An instrument must reach the outcome only through your regressor and be unrelated to what the model leaves out, and what the model leaves out isn't in the data. With more instruments than one, the overidentification test asks only whether they agree: instruments that are wrong in the same way agree too.",
    means: "Write down why each instrument is as good as random and has no other route to the outcome. A rejection by the test means at least one is wrong, or the model is.",
    source: "Wooldridge, Introductory Econometrics, chapter 15, assumption 2SLS.4; Angrist and Pischke, Mostly Harmless Econometrics, chapter 4.",
  },
  {
    id: 'endogeneity',
    title: "OLS or 2SLS: the test that doesn't choose",
    rule: "The endogeneity test asks whether OLS and 2SLS differ. It shows before the lock as an F and its p value, with no sign, and it never chooses the estimator.",
    why: "It means something only if the instruments are valid and strong. Choosing whichever estimator a test prefers distorts the final result.",
    means: "Choose by reasoning: whether something the equation leaves out drives both the regressor and the outcome. The test shows whether the two differ, with neither estimate and no sign. With the standard errors on screen it can give the exact size of the gap between the two. If you have looked at one, that narrows down the other, so working it out is a look the app can't log.",
    source: "Wooldridge, Introductory Econometrics, chapter 15; Guggenberger (2010).",
  },
  {
    id: 'label',
    title: "The report's label",
    rule: "The report labels the model you report \"Pre-specified\" when it was the locked model at the moment of this estimand's first look. Otherwise it says \"Chosen after looking at M of N models\": M is the runs you had seen before the reported model was last locked, N the runs made before that lock, the reported model included.",
    why: "A reader needs to know whether the model was settled before or after results were seen.",
    means: "Lock the model you believe in first. You can still unlock and change it; the label then says so. It covers this project only: work done elsewhere on the same data can't be counted.",
    source: "CMA and European Commission guidance on econometric evidence.",
  },
  {
    id: 'prespecified',
    title: 'Why lock before looking',
    rule: 'This is how confirmatory analysis works: you settle the model first, then look at the result.',
    why: "Seeing the result only once the model is settled puts the decision before the look, so the result can't shape the model.",
    means: 'Report this model and it is labelled Pre-specified. You can still change the model afterwards; the report then says it was chosen after looking.',
    source: 'CMA and European Commission guidance on econometric evidence.',
  },
  {
    id: 'sample',
    title: "No rows dropped to improve fit",
    rule: "Clean can drop or mark rows for reasons of validity. Unusual points are flagged, never deleted from the main model; the estimate without them is a Robustness row. A filter on the outcome shows a selection warning.",
    why: "Dropping rows because of what they do to the result, or cutting the sample on the outcome, biases the estimate.",
    means: "Clean changes made after your first look are listed in the report as sample changes.",
    source: "Wooldridge, Introductory Econometrics, chapters 9 and 17.",
  },
  {
    id: 'logs',
    title: "No log of zero or a negative value",
    rule: "A log is refused when the variable has zero or negative values. You choose: leave those rows out, or keep the variable in levels. There is no log of x plus a constant.",
    why: "Results from log(x + c) depend on the constant and on the units of x.",
    means: "Leaving rows out of the outcome is selection on y, so that choice carries a selection warning.",
    source: "Chen and Roth (2024).",
  },
  {
    id: 'kept',
    title: "What is kept and logged",
    rule: "Every model you estimate is kept, with when you first saw its result. The project file holds the original data untouched, every change as a recipe, a log of every run, look, lock and unlock, and a Python script that reruns it all.",
    why: "A reader can only trust a result if they can see every specification tried, not just the one reported.",
    means: "The report and the export list every model, seen or not. The log records honest work; it doesn't prove it. Files opened outside the app show every run's full results.",
    source: "CMA and European Commission guidance on econometric evidence.",
  },
  {
    id: 'device',
    title: "What never leaves this device",
    rule: "Your dataset never leaves this device. No request sends rows anywhere.",
    why: "Research data is often confidential, and you shouldn't have to trust a server with it.",
    means: "The app works offline. A project file contains the data, and the save dialog says so before you share one.",
    source: "SPEC rule 1.",
  },
];

export function RuleEntry({ entry }: { entry: HelpEntry }) {
  return (
    <dl className="rule">
      <dt>The rule</dt>
      <dd>{entry.rule}</dd>
      <dt>Why</dt>
      <dd>{entry.why}</dd>
      <dt>What it means for you</dt>
      <dd>{entry.means}</dd>
      <dt>Source</dt>
      <dd>{entry.source}</dd>
    </dl>
  );
}

/** The statuses entry carries the legend above its rule. */
export const entryExtra = (id: string) => (id === 'status' ? <StatusLegend handled /> : null);

/** A small link beside a rule's effect that opens its entry in Help (section 10). */
export function InfoLink({ entry }: { entry: string }) {
  const found = WHY.find((e) => e.id === entry);
  if (!found) throw new Error(`Help has no entry ${entry}.`);
  const label = `Why: ${found.title}`;
  return (
    <Tip label={label}>
      <button type="button" className="info" aria-label={label} onClick={() => { actions.navigate({ screen: 'settings', page: 'why', entry }); }}>
        <Icon name="info" small />
      </button>
    </Tip>
  );
}

const STEPS: [string, string, string][] = [
  ['Datasets', 'Data', "Load a file or a sample, say where it came from, check each column's type, and say whether its rows are the same units over time. The plus on the Datasets heading loads another."],
  ['', 'Clean', 'Read the health check, then add blocks that drop or mark rows. The original data never changes.'],
  ['', 'Summary', 'Look at summary statistics, distributions and correlations.'],
  [
    'Estimands',
    'Estimand',
    'Its own row in the sidebar opens its page. Write its question in one line, pick its dataset, and name the outcome, the variable of interest and the sign you expect. Ask on another dataset copies it onto other data.',
  ],
  ['', 'Model', "Drag variables into the equation and press Estimate. On a panel, choose the estimator first. For 2SLS, give a regressor instruments from its details card. Test what belongs in the model."],
  ['', 'Check', 'Work through the assumptions that need you, then Lock and see result.'],
  ['', 'Result', 'Read the result and test hypotheses about it.'],
  ['', 'Robustness', 'See what changes under other reasonable choices.'],
  ['', 'Report', "Read this estimand's report, then export it and the Python script. The project's menu exports every estimand in one report."],
];

const MOD = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl';

const KEYS: [string[], string][] = [
  [[MOD, 'K'], 'Search projects, groups, estimands and datasets'],
  // eslint-disable-next-line no-restricted-syntax -- the shortcut as Help lists it, not a key check
  [['Enter'], 'Add the focused variable to the equation; confirm a dialog'],
  [['Delete'], 'Remove the focused term'],
  [['Alt'], 'Move the focused term, with ← or →'],
  [['/'], 'Search the variables on Model'],
  [['Space'], "Open a variable's details"],
  [['↑', '↓'], 'Previous or next assumption card, or row of Data’s variables'],
  [['←', '→', '↑', '↓'], 'Move between the variables in Model’s tray'],
  [['Esc'], 'Close a panel, card or dialog'],
  [['Alt'], 'Move the focused sidebar section, with ↑ or ↓'],
  [['Shift', 'F10'], 'Open the sidebar’s menu, or the focused row’s, as a right-click does'],
  [['Tab'], 'Move to the next control'],
];

export function HowTo() {
  return (
    <div className="stack doc-stack">
      <p className="measure">
        A project is one investigation: its datasets and the estimands it studies on them. An estimand is the quantity you set out to estimate: the
        coefficient on your variable of interest, for a given outcome, unit of observation and reading. Each starts from a question in one line, such as
        “What is the effect of education on wages?”. The sidebar shows the project in two sections, Datasets with one entry per dataset and Estimands with
        one entry per estimand. Each step ends at a decision at the bottom right; a step joins the sidebar when you reach it, and stays there.
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Section</Th>
            <Th>Step</Th>
            <Th>What you do</Th>
          </tr>
        </thead>
        <tbody>
          {STEPS.map(([section, step, what]) => (
            <tr key={step}>
              <Td>
                <b>{section}</b>
              </Td>
              <Td>{step}</Td>
              <Td>{what}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <div>
        <h3>Keyboard</h3>
        <dl className="keys">
          {KEYS.map(([keys, what]) => (
            <div key={what} className="key-row">
              <dt>
                {keys.map((key) => (
                  <kbd key={key} className="kbd">
                    {key}
                  </kbd>
                ))}
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** Help's third-party table; packages: the names THIRD-PARTY-NOTICES.txt gives what each row covers. */
export const NOTICES: { library: string; use: string; licence: string; packages: string[] }[] = [
  { library: 'Pyodide', use: 'running Python on this device', licence: 'Mozilla Public Licence 2.0', packages: ['pyodide'] },
  { library: 'Python', use: 'the standard library', licence: 'Python Software Foundation Licence 2.0', packages: ['python'] },
  {
    library: 'libffi, Expat, mpdecimal, HACL*, zlib, bzip2, XZ Utils, Zstandard, SQLite',
    use: 'parts of Python’s standard library, built into Pyodide',
    licence: 'MIT, BSD, Apache 2.0, zlib, the bzip2 licence and public domain',
    packages: ['libffi', 'expat', 'mpdecimal', 'hacl', 'zlib', 'bzip2', 'liblzma', 'zstd', 'sqlite'],
  },
  {
    library: 'Emscripten, musl, LLVM’s libc++, libc++abi and compiler-rt',
    use: 'the runtime that runs Python in the app',
    licence: 'MIT and University of Illinois/NCSA; LLVM’s under Apache 2.0 with LLVM Exceptions',
    packages: ['emscripten', 'musl', 'libc++', 'libc++abi', 'compiler-rt'],
  },
  { library: 'pandas', use: 'data tables', licence: 'BSD 3-Clause', packages: ['pandas'] },
  { library: 'NumPy', use: 'arrays', licence: 'BSD 3-Clause, with parts under 0BSD, MIT, zlib and CC0 1.0', packages: ['numpy'] },
  { library: 'SciPy', use: 'distributions', licence: 'BSD 3-Clause', packages: ['scipy'] },
  { library: 'OpenBLAS', use: 'linear algebra, inside SciPy', licence: 'BSD 3-Clause', packages: ['openblas'] },
  { library: 'statsmodels', use: 'estimation and tests', licence: 'BSD 3-Clause', packages: ['statsmodels'] },
  { library: 'patsy', use: 'model formulas', licence: 'BSD 2-Clause', packages: ['patsy'] },
  { library: 'python-calamine', use: 'reading Excel files', licence: 'MIT', packages: ['python-calamine'] },
  { library: 'python-dateutil', use: 'dates, for pandas', licence: 'Apache 2.0 and BSD 3-Clause', packages: ['python-dateutil'] },
  { library: 'pytz', use: 'time zones, for pandas', licence: 'MIT', packages: ['pytz'] },
  { library: 'six', use: 'compatibility code, for python-dateutil', licence: 'MIT', packages: ['six'] },
  { library: 'packaging', use: 'version numbers, for statsmodels', licence: 'Apache 2.0 or BSD 2-Clause', packages: ['packaging'] },
  { library: 'Electron', use: 'the desktop shell', licence: 'MIT', packages: ['electron'] },
  { library: 'Chromium', use: 'the browser engine inside Electron', licence: 'BSD 3-Clause and others', packages: ['chromium'] },
  { library: 'React', use: 'the interface', licence: 'MIT', packages: ['react', 'react-dom', 'scheduler', 'use-sync-external-store'] },
  { library: 'Base UI', use: 'menus, dialogs and tooltips', licence: 'MIT', packages: ['@base-ui/react', '@base-ui/utils'] },
  { library: 'Floating UI', use: 'placing menus and tooltips', licence: 'MIT', packages: ['@floating-ui/core', '@floating-ui/dom', '@floating-ui/react-dom', '@floating-ui/utils'] },
  { library: 'dnd-kit', use: 'dragging projects into groups', licence: 'MIT', packages: ['@dnd-kit/core', '@dnd-kit/accessibility', '@dnd-kit/utilities'] },
  { library: 'Rolldown, Vite', use: 'small runtime helpers inside the app’s code', licence: 'MIT', packages: ['rolldown'] },
  { library: 'zod', use: 'checking data where it enters the app', licence: 'MIT', packages: ['zod'] },
  { library: 'fflate', use: 'reading and writing project files', licence: 'MIT', packages: ['fflate'] },
  {
    library: 'Google Sans Flex, Google Sans Code',
    use: 'typefaces',
    licence: 'SIL Open Font Licence 1.1',
    packages: ['@fontsource-variable/google-sans-flex', '@fontsource-variable/google-sans-code'],
  },
  { library: 'wooldridge', use: 'the sample datasets', licence: 'MIT', packages: ['wooldridge'] },
];

/** THIRD-PARTY-NOTICES.txt, written by the build beside the app and read from the app's own origin, never the network. */
function FullNotices() {
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<{ text: string } | { error: string } | null>(null);
  const show = () => {
    setOpen(true);
    if (notices !== null && 'text' in notices) return;
    setNotices(null);
    fetch('/THIRD-PARTY-NOTICES.txt')
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`the app answered ${String(response.status)}.`))))
      .then(
        (text) => { setNotices({ text }); },
        (error: unknown) => { setNotices({ error: `Couldn’t read the licence texts: ${plainMessage(error)}` }); },
      );
  };
  return (
    <>
      <Button onClick={show}>Read the full licence texts</Button>
      <SidePeek open={open} onOpenChange={setOpen} title="Third-party notices">
        {notices === null ? (
          <div role="status" aria-busy="true" aria-label="Loading the licence texts">
            <Skeleton width="60%" />
          </div>
        ) : 'text' in notices ? (
          <pre className="notices" tabIndex={0} role="region" aria-label="Licence texts">
            {notices.text}
          </pre>
        ) : (
          <p>{notices.error}</p>
        )}
      </SidePeek>
    </>
  );
}

/** version: the app's; engine: the library versions the engine reported, once it is ready; update: a newer release, under the version. */
export function About({ version, engine, update }: { version: string | null; engine: string | null; update: ReactNode }) {
  return (
    <div className="stack doc-stack">
      <p className="read measure">
        Ceteris is an all-in-one tool for econometrics. It takes you from a dataset or a research question to a diagnosed, defensible estimate, in the order
        an applied econometrician works: prepare the data, specify a model that fits the question, check it, and only then test.
      </p>
      <p className="measure">
        Its Detailed explanations also teach, so it works for learning econometrics as well as for doing it. This version covers regression on cross-section
        and panel data.
      </p>
      <dl className="rule">
        <dt>Version</dt>
        <dd>
          <span className="tn">{version ?? '…'}</span>
          {update}
        </dd>
        <dt>Engine</dt>
        <dd className="tn" role="status">
          {engine ?? 'Starting…'}
        </dd>
        <dt>Licence</dt>
        <dd>Open source under the MIT licence. The textbook citation and third-party notices are below.</dd>
        <dt>Your data</dt>
        <dd>Stays on this device. Nothing is uploaded, and the app works offline.</dd>
      </dl>
      <h3>Licences</h3>
      <dl className="rule">
        <dt>Ceteris</dt>
        <dd>An all-in-one tool for econometrics. MIT licence. Copyright (c) 2026 the Ceteris authors.</dd>
        <dt>Sample datasets</dt>
        <dd>
          From the <span className="tn">wooldridge</span> Python package, MIT licence. WAGE1, WAGE2, GPA1, HPRICE1, CEOSAL1, 401KSUBS, WAGEPAN,
          CRIME4, MROZ and CARD are bundled with the app and work offline.
        </dd>
        <dt>Textbook</dt>
        <dd>
          Wooldridge, J. M. (2020). <i>Introductory Econometrics: A Modern Approach</i> (7th edition). Cengage.
        </dd>
        <dt>Libraries</dt>
        <dd>Each under its own licence, listed below.</dd>
      </dl>
      <h3>Third-party notices</h3>
      <Table>
        <thead>
          <tr>
            <Th>Library</Th>
            <Th>Used for</Th>
            <Th>Licence</Th>
          </tr>
        </thead>
        <tbody>
          {NOTICES.map(({ library, use, licence }) => (
            <tr key={library}>
              <Td>
                <b>{library}</b>
              </Td>
              <Td>{use}</Td>
              <Td>{licence}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <p className="measure">
        Chromium’s notices are too long to show here. They ship with the app as LICENSES.chromium.html: on macOS in Ceteris.app/Contents/Resources, on
        Windows and Linux beside the Ceteris program file.
      </p>
      <div>
        <FullNotices />
      </div>
    </div>
  );
}
