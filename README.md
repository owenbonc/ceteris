<img src="docs/readme/hero.png" width="100%" alt="Ceteris: regression estimates you can defend. A free desktop app for applied econometrics. Beside the words, the app icon drawn as a causal graph of the wage equation: an arrow from educ to wage, with exper, tenure and female held fixed in a box above it.">

# Ceteris

Ceteris is a free desktop app for applied econometrics. It takes you from a dataset and a research question to a regression estimate you can defend, in the order an applied econometrician works: prepare the data, specify a model that fits the question, check its assumptions, and only then look at the result.

It is for economics students, and for economists and analysts who reason well about identification but would rather not write code for every model. Ceteris explains, tests and suggests. It never picks the model for you.


https://github.com/user-attachments/assets/cdb87e4d-00b0-4c54-9a46-ed2451b4cb23


## Download Ceteris

**[Download for Mac](https://github.com/owenbonc/ceteris/releases/latest/download/Ceteris-Mac-Apple-Silicon.dmg)** (Apple Silicon) · **[Download for Windows](https://github.com/owenbonc/ceteris/releases/latest/download/Ceteris-Windows.exe)**

<details>
<summary>First time opening Ceteris (install steps and security warning)</summary>

Ceteris does not carry an Apple or Microsoft publisher certificate yet, so your system may warn you on first launch.

- **macOS:** Open the `.dmg` and drag Ceteris to Applications, then open it from Applications. If macOS says it cannot verify Ceteris, choose **Done**, open **System Settings > Privacy & Security**, find the message about Ceteris, and choose **Open Anyway**.
- **Windows:** Run the `.exe`. If Microsoft Defender SmartScreen shows "Windows protected your PC," choose **More info** and then **Run anyway**.

</details>

<details>
<summary>More download options (Intel Mac, ask your AI agent, build from source, all releases)</summary>

- **Older Intel Mac:** [Download Ceteris-Mac-Intel.dmg](https://github.com/owenbonc/ceteris/releases/latest/download/Ceteris-Mac-Intel.dmg)
- **All releases and release notes:** [Releases page](https://github.com/owenbonc/ceteris/releases)
- **Build from source:** [a few commands](docs/DEVELOPING.md#build-the-app-to-use-it), with git, Node.js, and pnpm installed.

**Ask your agent.** Paste this into Claude Code, Codex, Cursor, or any other agent that can run commands on your computer:

```text
Install the desktop app Ceteris on this computer from
https://github.com/owenbonc/ceteris

1. Look at the repository's Releases page. If it has a
   release, download the newest installer for my system and
   processor from there, and from nowhere else.
2. If it has no release, clone the repository and follow
   "Build the app to use it" in docs/DEVELOPING.md. Ask me
   before you install any tool the build needs, such as
   Node.js or pnpm.
3. Put the app where my other apps are, open it, and tell me
   when its start screen shows.

The app isn't signed by Apple or Microsoft yet, so the system
may block a downloaded copy. Don't turn off or work around
that protection: tell me what it says and where I can allow
the app myself.
```

</details>

## Contents

- [What you can do with it](#what-you-can-do-with-it)
- [How a study runs](#how-a-study-runs)
- [Look on purpose: the lock](#look-on-purpose-the-lock)
- [Step by step](#step-by-step)
- [Panel data](#panel-data)
- [Instrumental variables](#instrumental-variables)
- [What you take away](#what-you-take-away)
- [What it estimates and tests](#what-it-estimates-and-tests)
- [The rules it never breaks](#the-rules-it-never-breaks)
- [How the numbers are checked](#how-the-numbers-are-checked)
- [Sample datasets](#sample-datasets)
- [Status and what comes next](#status-and-what-comes-next)
- [Contributing](#contributing)

## What you can do with it

- **Estimate** OLS on a cross-section; pooled OLS, fixed effects and random effects on a panel; and 2SLS with instruments.
- **Check each assumption** on its own card (MLR.1 to MLR.6, and their fixed effects, random effects and 2SLS counterparts), with the test where one exists and guided reasoning where no test can.
- **Keep yourself honest:** the estimate on your variable of interest stays hidden until you lock the model, every model you ran is logged, and the report says whether the one you report was settled before you looked.
- **See whether the result holds up:** other standard errors, the sample without influential points, and other reasonable models, as rows under the main result.
- **Leave with something reproducible:** a report, a Python script and a Stata do-file that rerun every model, and one project file that holds the data, the steps and the log.
- **Work offline.** Your data never leaves your device.

## How a study runs

A project holds datasets and estimands. An estimand is the quantity you set out to estimate: the coefficient on your variable of interest, for a given outcome. Each dataset and each estimand has its own steps, and the sidebar keeps them in this order.

<img src="docs/readme/steps.png" width="760" alt="The steps in order. Each dataset: Data (load a file), Clean (health check, fixes you can undo), Summary (statistics per column). Each estimand, before you look: Estimand (question, outcome, variable of interest, expected sign), Model (build the equation), Check (one card per assumption). Then Lock and see result. After the lock: Result (reading, table, hypothesis tests), Robustness (other reasonable choices), Report (every model tried, exports).">

## Look on purpose: the lock

Running a regression, glancing at the coefficient and then adjusting the model until it looks right is the easiest way to fool yourself. Ceteris separates specifying a model from looking at its answer.

<img src="docs/readme/lock.png" width="760" alt="The wage equation's table before and after the lock. Before: educ's estimate reads 'shows at the lock' beside its standard error of 0.008, and R-squared is hidden, while exper, tenure and female show in full. After: educ's estimate is 0.087 and R-squared 0.3923, and every other number is the same.">

| | Before the lock | After the lock |
| --- | --- | --- |
| Your variable of interest: estimate, t, p value, confidence interval | Hidden | Shown |
| Terms built from it (powers, logs, interactions) and joint tests that include them | Hidden | Shown |
| R², adjusted R² and the overall F | Hidden, since comparing them across runs would give the answer away | Shown |
| Every other coefficient | Shown | Shown |
| Assumption checks and specification tests | Shown | Shown |
| How precise the model is: the standard error and the smallest effect it could detect | Shown | Shown |

<img src="docs/readme/loop.png" width="760" alt="The loop. Specify the model, estimate it with the answer on your variable hidden, and check the assumptions; from Check you can change the model and go round again. Then Lock and see result: the look is logged. From Result you can change the model after looking, or go on to the report, which says whether the model was pre-specified or chosen after looking.">

You can always unlock, change the model and lock again. Nothing is forbidden; it is recorded. The report lists every model that was estimated and when each was first looked at, and labels the reported one **Pre-specified** only if it was settled before the first look.

## Step by step

The pictures follow Wooldridge's wage equation on the bundled WAGE1 sample: the return to a year of education.

### Clean

A data health check lists missing values, likely missing codes, duplicate rows and constant columns. Each fix is a block in a pipeline that you can turn off, move or delete, and the data as loaded never changes.

![Clean step on the MROZ sample: two findings, 325 missing values in wage and in lwage, each with a Drop missing button, above the pipeline of 753 rows](docs/readme/clean-health-check.png)

Clean on the MROZ sample: the wage is missing for the 325 women who didn't work, and the rows behind a finding open beside it. Nothing is dropped until you add the block.

### Estimand

Write the question, then pick the dataset, the outcome, the variable of interest, the unit of observation, and the reading you want: a causal effect or a descriptive association. A causal reading asks more of the Check step. You also pick the sign you expect, before any estimate, and the result shows it beside the sign found.

![Estimand step: the question "What is the return to a year of education?", outcome lwage, variable of interest educ, reading Causal effect, expected sign Positive](docs/readme/estimand.png)

The outcome, the variable of interest, the reading and the expected sign are fixed at the first estimate.

### Model

Build the equation by dragging variables in or with the keyboard. New terms (logs, powers, interactions, dummy sets, rescaled variables) are built in place as recipes, so the report and the scripts can rebuild them. After Estimate, every coefficient shows except the one on your variable of interest.

![Model step: the equation lwage = educ + exper + tenure + female above its results table, where educ's estimate reads "shows at the lock"](docs/readme/model-hidden-estimate.png)

The controls' coefficients show. For educ only the standard error does, so you can judge precision without seeing the answer.

### Check

One card per assumption, each with a status, its tests and a reading in plain English. Assumptions the data can't test, such as zero conditional mean, get guided reasoning about omitted variables, measurement error and bad controls, never a fake test.

![Check step: 3 need your attention, MLR.1, MLR.2 and MLR.4, each with its reason; the rest in one line under them; the smallest detectable effect, and Lock and see result](docs/readme/check-assumption-cards.png)

Check opens on the assumptions that need you, with the rest in one line under them. Here RESET rejects the functional form (MLR.1), random sampling and zero conditional mean wait to be reasoned through, and 30 rows are influential. All of that is on the table before the result is. The bar at the bottom gives the smallest effect this model could detect.

### Result

After the lock: a one-line reading of the effect in plain units, the expected and found sign, the full table, and hypothesis tests about the estimand that you add from plain questions. A test can ask whether a coefficient differs from any value, whether two coefficients are equal, whether a combination of them equals a value, or whether several terms matter together.

The picture at the top of this page is this step: educ's estimate of 0.087 with its standard error, t, p value and interval, the full table under it, and the tests to add on the right.

### Robustness

Other reasonable choices sit as rows under the locked result and never replace it. The standard rows are filled in for you, so nobody can keep only the rows that agree, and one line says how many keep the main result's sign and significance.

![Robustness step: "Holds in 5 of 5 alternatives", with rows for classical, HC0, HC2 and HC3 standard errors and for the sample without 30 influential points, each with its interval plotted](docs/readme/robustness.png)

## Panel data

Declare which column names the unit and which the period, and Ceteris treats the dataset as a panel: standard errors cluster by unit from the first estimate, with a warning when there are few units, and the Model step offers pooled OLS, fixed effects and random effects.

![Model step on the WAGEPAN panel: the estimator menu open on Pooled OLS, Fixed effects and Random effects, each with a line on what it assumes, and SEs clustered by nr](docs/readme/panel-model.png)

The union wage premium on the bundled WAGEPAN sample, 545 men over 8 years. Each estimator says in a line what it compares and what it assumes.

Fixed effects and random effects each have their own assumption cards. A Hausman card compares the two, with the textbook test and a robust one side by side. It informs your choice and never makes it: no action of the app changes the estimator. Ceteris also says what fixed effects can't estimate, such as the coefficient on anything that doesn't change within a unit.

![The Fixed or random effects card: the robust test, F(3, 544) = 11.11, and the textbook Hausman test, chi-squared(3) = 37.01, both rejecting](docs/readme/panel-hausman.png)

The card is open before the lock, and it shows test statistics only, never a signed estimate.

![Result of the fixed effects model: "+8.33% wage for union = 1 against union = 0, for the same nr over time", with SEs clustered by nr](docs/readme/panel-result.png)

The reading says what a fixed effects estimate compares: the same man over time. The fit reports the within R² and the t tests use units minus 1 degrees of freedom.

## Instrumental variables

When something you can't hold fixed drives both a regressor and the outcome, name instruments for that regressor on the Model step and the model becomes 2SLS. Check then asks the two questions an instrument has to answer:

- **Relevance:** the first-stage F of the instruments, read against the rule of thumb of 10.
- **Exclusion:** an overidentification test when there are more instruments than needed, and guided reasoning for each instrument, since no test can settle it.

The result prints the first stage under the 2SLS estimates, and the report adds the reduced form. A further card tests whether OLS and 2SLS differ, which is whether the regressor needed instruments at all.

![Result of a 2SLS model on MROZ: educ 0.061 with standard error 0.033, above the first stage with motheduc and fatheduc and its F of 49.53](docs/readme/iv-result.png)

The return to education for the working women of the MROZ sample, with educ instrumented by the parents' education. The first stage sits under the 2SLS estimates with its F under both robust and classical standard errors.

## What you take away

| Export | What it is |
| --- | --- |
| **Report** | Says whether the reported model was pre-specified or chosen after looking, lists every model tried, and prints each with its tests. It saves as one HTML file that opens in any browser and prints to PDF. |
| **Python script** | Reruns every model and test with pandas and statsmodels. Keep the matching `ctrs_func.py` beside the script. If the helper version differs, the script stops and explains why. |
| **Stata do-file** | Every run and test in Stata's own commands. |
| **Replication package** | The data, both scripts, the report and the log in one zip archive, to hand to a referee or a teacher. |
| **Project file** | One `.ctrs` file: the data exactly as loaded, every change as a recipe, the log, and the results. It is a zip archive, so anyone can open it without Ceteris. |

When you export a Python script or Stata do-file on its own, the suggested filename is your project name followed by `.py` or `.do`.

The report names each model by its equation and method. Use the **Run** column in the summary to find the same model in History or the script.

When only the standard errors differ, the table shows each estimate once. Switch from **Standard errors** to **p values** to compare the numbers in parentheses. Copying the table, saving the HTML report or printing it to PDF keeps the view you chose.

![Grouped wage equation with Standard errors selected and a p values option above the table](docs/readme/report-grouped.png)

## What it estimates and tests

### Estimators and standard errors

| Your data | Estimators | Standard errors |
| --- | --- | --- |
| A cross-section | OLS | HC1 by default; classical, HC0, HC2 and HC3; clustered by a grouping column you name |
| A panel | Pooled OLS, fixed effects, random effects | Clustered by unit by default; classical alongside; clustered by a group the units are nested in, such as each county's state |
| A regressor related to the error, with instruments | 2SLS, one instrumented regressor per model | HC1 by default; classical; clustered |

Below 250 observations an HC3 column sits beside every unclustered OLS model and the conclusion follows HC3, the more cautious of the two. That is decided in advance, so there is nothing to pick after looking.

### Assumptions and tests

| Question | What Ceteris shows |
| --- | --- |
| Functional form | Ramsey's RESET test; residuals against fitted values |
| Sample selection and missing rows | Rows lost to missing values, with guided reasoning about why they are missing |
| Collinearity | Perfect collinearity stops the estimate and names the terms; VIFs and the most correlated pairs, as a matter of precision |
| Zero conditional mean | Guided reasoning: omitted variables, measurement error, proxies, bad controls |
| Heteroskedasticity | Breusch-Pagan and White's test |
| Normality | Jarque-Bera, skewness and kurtosis, a Q-Q plot, and whether it matters at this sample size |
| Influential points | Leverage and Cook's distance; the estimate with and without those rows, which stay in the main model |
| Precision | The smallest effect the model could reliably detect, shown before the lock |
| Fixed or random effects | The Hausman test, textbook and robust |
| Instrument relevance | First-stage F |
| Instrument exclusion | Sargan's test, or Wooldridge's robust score test under robust standard errors |
| OLS or 2SLS | A regression-based test of endogeneity, the Wu-Hausman F under classical standard errors |
| Hypotheses about the estimand | t tests against any value and on linear combinations; Wald F tests for joint restrictions |

### Data it reads

CSV, Excel (`.xlsx` and `.xls`) and Stata (`.dta`) files from your device, and ten bundled textbook samples.

## The rules it never breaks

- **Your data never leaves your device.** No request sends dataset rows anywhere, and the app works offline once installed.
- **Look on purpose.** The result on your variable of interest stays hidden until you lock the model.
- **Every run is logged.** The history records every model you estimated and when each was first looked at, and the report and the exports include all of them.
- **The model never changes silently.** Alternatives appear as robustness rows or as a separate estimand. The main result stays as you locked it.
- **No deleting data to improve fit, and no data mining.** Nothing scans the data for relationships or searches specifications for significance.
- **Robust standard errors by default.** HC1, the same as Stata's `, robust`.
- **No test chooses the model.** Tests inform; the choice of estimator, controls and instruments stays yours, with its reasons on the record.

## How the numbers are checked

Every statistic the app shows is computed by its Python engine, built on pandas and statsmodels, and each one is tested against a value published in a textbook or against statsmodels run directly on the same data. The examples come from Wooldridge's *Introductory Econometrics*.

One check is still to come: the numbers the Stata do-file claims have been checked against the test suite's imitation of Stata's commands, and not yet in Stata itself.

## Sample datasets

Each ships with the app, under File, Open Sample Dataset. They are the public datasets of Wooldridge's textbook.

| Sample | What it holds |
| --- | --- |
| WAGE1 | 526 workers, 1976: wages, education, experience, tenure |
| WAGE2 | 935 men, 1980: monthly earnings, education, IQ |
| GPA1 | 141 students, 1994: college GPA, high school GPA, ACT score |
| HPRICE1 | 88 houses, 1990: price, lot size, floor area, bedrooms |
| CEOSAL1 | 209 CEOs, 1990: salary, firm sales, return on equity |
| 401KSUBS | 9,275 households, 1991: 401(k) eligibility, participation, income |
| WAGEPAN | 545 men, 1980 to 1987: wages, education, experience, union membership (a panel) |
| CRIME4 | 90 North Carolina counties, 1981 to 1987: crime rate, arrests, convictions, police (a panel) |
| MROZ | 753 married women, 1975: work, wages, education, their parents' education (for instruments) |
| CARD | 3,010 men, 1976: wages, education, whether they grew up near a college (for instruments) |

## Status and what comes next

**Built:** guided OLS on cross-sections, panel data (pooled OLS, fixed effects, random effects), instrumental variables (2SLS), the report, and the Python and Stata exports.

**Before upgrading**, keep your original data. Ceteris cannot open project files from older builds.

**Not covered yet:** binary outcomes (logit and probit), time series methods, difference-in-differences and event studies, and regression discontinuity. Models with more than one instrumented regressor are not covered either.

**Planned,** as named in [`SPEC.md`](SPEC.md) section 11:

- Agents that explain and suggest, running on your own API key, and never choosing the model.
- A dataset agent.
- Later, each specified when reached: difference-in-differences and event studies, regression discontinuity, binary outcomes and time series, industrial organization and competition workflows, an A/B test workflow, and a causal diagram builder.

## Contributing

The most useful report is a number that disagrees with Stata, R or a textbook: please [open an issue](https://github.com/owenbonc/ceteris/issues/new/choose) with the model and the value you expected. Bug reports, requests for a method or a check, and corrections to an explanation are welcome too.

[`CONTRIBUTING.md`](CONTRIBUTING.md) says how to help, with or without code, and [`SECURITY.md`](SECURITY.md) how to report a security problem privately.

## Licence

MIT. See [`LICENSE`](LICENSE).
