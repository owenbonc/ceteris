# SPEC: Ceteris

> Status: confirmed by Owen on December 12, 2026, and revised the same day after an independent review (the Handover's review sub-page) and after Owen's first wireframe review. Owen approved the wireframes the same day (section 10). This file is the source of truth: later requests change it first, then the code.

## 1. Purpose

Ceteris aims to be an all-in-one tool for econometrics. It takes a user from a dataset or a research question to a diagnosed, defensible estimate by following the order an applied econometrician works in: prepare the data, specify a model that fits the question, check it, and only then test hypotheses. It shows each decision only when the user reaches it. Phase 1 covers regression on cross-section data, and later phases add the methods research, industry, competition and tech work need (section 11). Its Detailed explanations also teach, so it helps students learning econometrics as well.

What sets it apart:

- **The user stays in charge.** The app explains, tests and suggests. It never picks the model for the user or changes it without being asked.
- **Specify first, look second.** The result on the effect of interest stays hidden until the user locks the model, and the report says whether the model was settled before the first look, so the test result means what it says.
- **Assumptions come first.** Every assumption behind the estimate has a card that says whether it was checked, what the check found, and what breaks if it fails.
- **Untestable assumptions get reasoning, not fake tests.** Exogeneity, measurement error, selection and bad controls come with guided reasoning, and in Phase 3 with agent help.
- **It hands you the code.** Every project exports as a runnable Python script.

The name comes from *ceteris paribus* ("all else equal"). Every regression coefficient claims it, and the app exists to make that claim hold.

## 2. Who it's for and how it ships

- **Users:** anyone doing applied econometrics: economics students, research, industrial and competition economists, and data analysts in tech, including those who can reason about economics but don't code. Their tools arrive phase by phase (section 11).
- **Aimed at industry** (Owen, December 12): the main audience is economists and analysts in industry (tech, consulting, competition and policy work), where decisions ride on an estimate, many users weren't trained as econometricians, and data must stay on the device. Academic researchers aren't the target.
- **Students too:** the Detailed explanations teach each step, assuming one econometrics course, so the same app helps students learn. Owen uses it on his own coursework.
- **How it ships:** a free desktop app for macOS and Windows, downloaded from the repo's GitHub Releases and run on the user's own laptop, the way Stata is. It's built like applyr (Electron). No accounts, and it works fully offline once installed.
- **Web demo:** an optional later add-on (section 11). The same interface can be built as a web page with sample datasets only, for a link in applications.
- **Grows with Owen:** the app grows as Owen does, from a bachelor's student learning applied econometrics to an economist in industry. Phase 1 serves the student, with industry-grade defaults from the start (robust SEs, every run disclosed, conclusions that don't rest on the least cautious choice). Later phases (section 11) add the tools industry work needs, roughly in the order he will need them.
- **Status:** a personal, open-source passion project. Branding, signing and any public launch are decided later, and nothing in this file promises them.

## 3. Non-negotiable rules

1. **Data never leaves the device.** No request sends dataset rows anywhere. In Phase 3, agent requests carry only variable names, the user's own descriptions and summary statistics, never a minimum, a maximum or a category with fewer than 10 rows.
2. **The model never changes silently.** Every alternative appears as a robustness row next to the main result or as a separate estimand, and the main result stays as the user locked it.
3. **No deletion to improve fit.** Clean can flag unusual observations. Influence is shown by comparing estimates with and without a point, never by deleting it from the main model. Clean changes made after an estimand's first look are listed in the report as sample changes.
4. **No data mining.** No feature scans the data for relationships or searches specifications for significance. Suggestions come from the question and economic reasoning.
5. **Look on purpose.** The result on the variable of interest stays hidden until the user locks the model with Lock and see result: its estimate, t statistic, p value and confidence interval; the same for every term built from it (powers, logs, interactions) and every column that is its log (5.1); any joint test that includes those terms; their interpretation helpers; and $R^2$, adjusted $R^2$ and the overall F, because comparing those across runs would reveal it. Locking a model shows its result, and the first showing of each model is a logged look. Once shown, that model's result stays visible in history and comparisons, because it can't be unseen; any change to the model makes a new model whose result starts hidden (a change of SE type alone keeps the estimate visible, rule 10). Only the model's precision shows before the look: the variable of interest's standard error and the minimum detectable effect (5.5), which reveal neither the sign nor the size of the estimate. The minimum detectable effect gives the standard error away anyway, so hiding it would protect nothing. The outcome and the variable of interest are fixed at the estimand's first estimate (5.4). The hidden numbers reach the screen only through one reveal step, called by locking a model or promoting a run to a robustness row, which logs the look first (section 6). Nothing is ever blocked: the user can unlock, change the model and lock again, and the report says whether the reported model was pre-specified or chosen after looking (5.10).
6. **Every run is kept.** The history records every model the user estimated and when each was first looked at, and the report and export include all of them.
7. **Untestable never shows as passed.** An assumption the data can't test never shows "looks fine". Its best status is "reasoned through".
8. **Agent output is labeled.** Anything an agent produces is marked as the agent's guess, shows its reason, and can be overridden.
9. **The API key stays on the device.** It is encrypted with Electron `safeStorage`, whose key lives in the operating system's keychain, is used only for requests to `api.anthropic.com` from the app's main process, and never appears in logs, project files, exports or error reports.
10. **Robust standard errors by default.** HC1 (the same as Stata's `, robust`) is the headline, because it is what Stata, the textbook and most published work report, so numbers can be checked against them; in large samples HC0 to HC3 barely differ. Once any model in an estimand has fewer than 250 observations (at the first estimate, or later when a Clean filter brings it there), an HC3 column sits beside every model in the estimand, because HC3 behaves better in small samples (Long and Ervin 2000). The conclusion then follows HC3, the more cautious one, decided in advance so there is nothing to pick after looking, and when the two disagree at the 5 percent level the reading calls the result borderline. Every test and helper follows the same rule. Once on, the rule never switches off for that estimand, so its models stay comparable and it can only make a conclusion more cautious. The app shows why it applies, and classical SEs sit alongside for comparison. The SE type is part of the model: the user can change it at any time, and a change after a look makes a new model, which the report lists. Its estimate and $R^2$ stay visible, since the SE type doesn't change them, while its t statistics, p values, confidence intervals and F wait until the model is locked (rule 5). A heteroskedasticity test never chooses the SE type, because choosing by a pretest distorts the final test. When observations come in groups, cluster-robust SEs by the grouping column are one of the types (5.6). A clustered model's conclusion and minimum detectable effect follow its cluster-robust SE, with clusters − 1 degrees of freedom, even in a small-sample estimand: HC3 ignores the grouping, so beside cluster SEs it is the less cautious one, and the HC3 column shows only beside models that aren't clustered (Owen, December 13).
11. **FRED is not used.** Its API terms bar use in connection with machine learning or LLM systems and bar caching.

## 4. The flow

### 4.1 Start screen and sidebar

The sidebar follows a chat app's: on the left, on every screen. The main area does not imitate a chat. It is a workbench built for the current step (data grid, equation builder, results table, cards), laid out for the job rather than as a conversation.

- **Sidebar:** "New" at the top (it starts a new project, so its accessible name and tooltip say "New project"), then a Groups section and a Projects section, like ChatGPT's sidebar. The Groups heading folds open and closed; open, it lists the groups, and clicking a group opens its projects in place under it. Hovering or focusing the Groups heading shows a small plus at the right end of its row, as in the Claude desktop app's Code sidebar, that starts a new group in an inline naming field, opening the section first if it is folded; hovering or focusing a group's row shows its three dots and, after them at its right end, the same plus, which starts a new project filed in that group. Hovering or focusing a project's row shows its three dots, with no plus. Inside the open project, the Datasets and Estimands headings show the same plus on hover or focus: Datasets' opens the file chooser and adds a dataset, and Estimands' starts a new estimand and opens its page. There are no Add dataset or New estimand rows. Clicking a group's or project's row opens or closes it: a group folds; a project not yet open opens and unfolds its tree, and the open project's tree folds and unfolds while the project stays open. A row's three dots, like its plus, show only on hover or focus. A folding row's open or closed arrow sits right after its name or heading, so the dots and plus at the right end never cover it. The section headings and rows keep their places: nothing shifts when the dots or plus show (Owen, December 13). The Projects section lists the projects in no group, most recent first. Open project is in the File menu and in New's menu, beside New group. Settings is a row pinned at the bottom of the sidebar.
- **Groups** (Owen, December 12): a group is a named folder of projects, like a project in ChatGPT, purely for organising the sidebar. The user creates, renames and deletes groups (Rename and Delete group sit in the group row's three-dot menu; Owen, December 13), starts a project inside a group with the plus on the group's name (the project is filed there from the start, and the start screen shows a quiet chip naming the group, for example "In Dissertation"; Owen, December 13), and moves projects mainly by dragging (Owen expects most users to drag): dropping a project on a group's row, open or closed, files it there, the row highlighting as the drop target while the project lifts flat; dropping it on the Projects section takes it out of its group. The drag mimics the Claude desktop app's Code sidebar, where sessions drag into groups (Owen, December 12): its lift, drop indicator, how the list reflows, and its timing, matched from a recording of that app rather than guessed. Move to group in the project's menu does the same from the keyboard. Deleting a group moves its projects to Projects (Owen confirmed both, December 12). A project belongs to at most one group. Groups share nothing: each project keeps its own `.ctrs` file, log and lock history. Membership is kept in the app's settings beside the recent projects list, never in a project file, and a group is not a folder on disk.
- **Projects:** a new project is named after its first dataset or estimand, whichever comes first, and can be renamed at any time. The open project expands in place to show its two sections (4.2): Datasets, with one entry per dataset, and Estimands, with one entry per estimand (its question in one line) showing the dataset it uses. The open dataset or estimand unfolds into its own steps. They unfold as the user progresses: the section and the dataset or estimand the user is in are open, with their steps indented under them; those already reached fold under a toggle, closed by default; those the user hasn't reached yet are not shown at all (4.2). An estimand's row has no icon of its own (an exploratory one keeps its compass beside its dataset), and the row itself opens its Estimand page, so the steps that unfold under it start at Model and a new estimand sits flat among the others. While a new estimand's page is being written, its row is a skeleton placeholder; once the page is complete and the user moves on from it (to Model, or on the question-first track to loading its data), its question replaces the skeleton. The Estimand page's top bar shows only its breadcrumb, with no bold "Estimand" title (Owen, December 13).
- **Collapsed sidebar:** shrinks to a slim rail of circular buttons for the actions only: expand, new project and open project at the top, and a gear pinned at the bottom that opens Settings (Owen, December 12), each with a tooltip and an accessible name. It shows no groups or projects, as in ChatGPT: reaching a project means expanding the sidebar.
- **Panels hide too:** the assumption cards, history and robustness panels can each be collapsed, so the main area can be just the current step.
- **Start screen (main area):** a composer adapted for this app's inputs:
  - one text box for the research question, one line high, which grows only when the text runs past a line or a dataset is attached. The attach and start buttons sit on the text's line, and an attached file shows as a chip under the text, inside the box
  - an attach button for a dataset (CSV, XLSX or Stata `.dta`)
  - sample dataset chips below the box, only while the user has no projects (the recent projects list is empty): the samples help at the very start, so after the first project they open from File › Open sample dataset instead (Owen, December 13)

The user can type a question, attach a dataset, or both, then press Enter. There is one start screen for all three: the app picks the track from what was entered:

| Input | Track | Where it lands |
| --- | --- | --- |
| Dataset only | Data first | Data step. An estimand's page must be completed before its Model. |
| Question only | Question first | The question is saved as the first estimand. Phase 1: the app asks for a dataset file. Phase 4: the dataset agent proposes datasets. |
| Both | Data first, question pre-filled | Data step, with the first estimand already started from the question. |

### 4.2 Steps

A project is one investigation: the datasets it uses and the estimands it studies on them. Its steps sit under the open project in the sidebar, in two sections.

| Section | Steps | What happens |
| --- | --- | --- |
| Datasets | For each dataset: Data, Clean, Summary | Load, fix and look at a dataset, once for every estimand that uses it. The plus on the Datasets heading loads another; joining datasets comes in a later phase (section 11). |
| Estimands | For each estimand: its page (the estimand's own row, 4.1), then Specify (Model, Check) and Conclude (Result, Robustness, Report) | Each estimand has its own page, where its question is written and its dataset picked (5.4), and its own steps: build the equation, check it is fit for purpose, then **lock** it, which shows the result; read it, test hypotheses on it, show what changes under other reasonable choices, and report it. Every model tried for an estimand, with its tests and comparisons, stays inside that estimand. Lock and see result sits at the bottom right of Check; Model ends with Next to Check. |

The whole project also exports as one combined report from the project's menu (5.10).

A step appears only once the user reaches it, because a step not reached yet adds clutter and no information: a dataset's Data when it is loaded; each later step when the user presses the bottom-right Next that leads to it (Next on Data opens Clean, Next on Summary opens the first estimand on that dataset, Next on Model opens Check, and so on); an estimand also when a typed question or the question-first track starts it, or when the user presses New estimand or Ask on another dataset (5.4); Result and Robustness when the user locks that estimand's model, since Lock and see result opens Result; and Report when the user presses Next to Report on that estimand. Next is offered only once its own step is done: Next to Model once the estimand's page is complete, Next to Check after the first estimate. Each dataset and each estimand keeps its own reached steps. Steps already reached stay in the sidebar and open freely, so going back is always possible; if a reached step's condition lapses (unlocking empties that estimand's Conclude steps), opening it says what it needs.

An estimand started from a question typed first waits for its data: its page is saved and the project asks for a dataset (Phase 1: a file; Phase 4: the dataset agent proposes some), and its Model opens once that dataset is loaded.

Check loops back to Model: every fix made after a check is a new run in the estimand's history. The exact layout is settled by the wireframes (section 10).

### 4.3 Looking at the result

There are no modes; every project works the same way.

- Before the first estimate, the user picks the expected sign of the effect in one tap (positive, negative, none or unsure), with an optional line on why.
- Diagnostics and every other term's estimates and tests show as soon as a model is estimated.
- The result on the variable of interest (rule 5) appears only when the user locks the model with Lock and see result. Changing a locked model unlocks it and makes a new model whose result starts hidden, so no p value updates live while the model is being tweaked; the user can lock again whenever they choose. A model already seen stays visible in history and comparisons.
- Locking a different model after the estimand's first look asks **Why switch to this model?**, with the hint "A reason about the economics, not the result, for example: tenure affects both education and pay, so it belongs." The answer is optional: the report shows it beside the label, or "no reason given".
- Locking is a decision, not a gate: it is never blocked, and when assumption cards are still open the lock dialog says how many and lists them (5.6). The first model locked in an estimand is the pre-specified one, if it is the one reported.
- Before the look, the model shows its minimum detectable effect (5.5): how large the effect would need to be for this model to detect it.
- The report labels each estimand's reported model "Pre-specified" or "Chosen after looking at M of N models" (defined in 5.10), and lists every model, marked looked at or not.

Why: industry practice, as in the CMA's and the European Commission's guidance on econometric evidence, relies on disclosing every specification tried and every sensitivity result, not only the favorable ones. Blind analysis adds hiding the answer while the model is built. A point-and-click tool makes trying models so cheap that live results would invite specification search, even unintended (Gelman and Loken's "garden of forking paths"). Seeing the result only once the model is locked puts the decision before the look, and unlocking keeps exploring possible, on the record.

### 4.4 Workflows

A workflow is a kind of analysis: the shared flow (4.2) plus its own checks, cards, robustness options and follow-up suggestions. Phase 1 ships one workflow, **Regression (cross-section)**, built directly in its own engine module and UI folder. The shared interface that lets later workflows (section 11) plug into the same shell is extracted when the second workflow arrives, not before.

## 5. Behavior, Phase 1

### 5.1 Data

- Load CSV, XLSX or `.dta` from the user's device, or a sample dataset. An XLSX error cell (such as `#N/A` or `#DIV/0!`) loads as a missing value.
- Sample datasets come from the `wooldridge` Python package (MIT licensed) and are bundled with the app, so they work offline from first launch. A licenses screen carries the package's notice and the textbook citation. Phase 1 offers WAGE1, WAGE2, GPA1, HPRICE1, CEOSAL1 and 401KSUBS, so every reasoning card has a textbook example. They show on the start screen only before the first project (4.1); File › Open sample dataset lists them at any time, each with a line saying what it holds, and adds the one picked to the open project, or starts a project from it when none is open.
- A file's empty cells are its only missing values when it loads. Text that often stands for missing (such as NA, N/A, None, null or .) stays as text and appears in Clean's health check, because a real category such as "None" must never vanish silently (P0.3).
- Target size: up to about 100,000 rows by 50 columns, loading within the times the Phase 0 spike sets (P0.3). Larger files load with a clear warning about speed.
- A project can hold several datasets: the plus on the Datasets heading in the sidebar (4.1) opens the file chooser (samples come from the File menu) and loads another with its own Clean and Summary, and each estimand uses one of them (5.4). Loading the same file twice gives the same dataset (same hash). Joining datasets on a key comes in a later phase (section 11).
- When a dataset is added, an optional line records where it came from (source, years and sample, for example "CPS March 1976, workers aged 18 to 64"), shown in every report beside its row count, and the app checks its rows against the project's other datasets (5.4).
- Each column gets an inferred type (numeric, log, binary, categorical, text, date), which the user can change. A log column records what it is the log of (for example "log of wage"), so the interpretation helpers read it as a log (5.5), just like a log built in Model: the app infers it when the column equals the log of another column row by row, as WAGE1's `lwage` does, and otherwise the user picks Log and names the variable (Owen, December 13). An inferred log names the other column by its name in the loaded file. Changing a column's type changes no data and no run and adds no log entry; the helpers read the current type. Any type can change to any other, but the Data step offers the number types only for columns loaded as numbers. A column that is the log of the variable of interest, or of a term built from it, is hidden like a log built in Model (rule 5), whether its type says Log or the data show it row by row. The dataset remembers for good that a column was typed as the log of a variable, so it stays hidden whenever that variable, or a term built from it, is an estimand's variable of interest, even after its type changes, because it is still that variable in another form; while that variable is only a control, it shows (Owen, December 13). In Phase 3 the agent suggests it from the column's name and description, for the user to check. Each column also has an optional plain-English description, filled from a `.dta` file's variable labels when it has them. The descriptions feed the agents in Phase 3.

### 5.2 Clean (works on rows)

Clean opens with a data health check, run on the device: missing values per column, values that look like missing codes (such as -99, 999 or 9999 appearing far more often than their neighbours, or text such as NA, None or .), duplicate rows, and columns that never vary. Each finding offers its block in one click (missing values: Drop missing; likely missing codes: Mark as missing; duplicate rows: Drop duplicates), and the user decides. A column that never varies gets a note instead, since Clean works on rows and such a column can't enter a model (MLR.3). The check looks only at whether the data is valid, never at relationships with the outcome (rule 4). An ordered pipeline of blocks, one pipeline per dataset. Each block can be turned off, moved or deleted, and the original data is never changed. Changes made after an estimand's first look are logged and listed in the report as sample changes (rule 3).

| Block | What it does |
| --- | --- |
| Drop missing | Drops rows missing any of the chosen columns, and shows how many went. |
| Filter | Keeps rows that meet a condition. A filter on the outcome variable shows a selection warning. |
| Mark as missing | Turns codes that stand for a missing value (such as -99 or 999) into missing values in the chosen columns, and shows how many changed. |
| Drop duplicates | Drops rows that repeat another row exactly, and shows how many went. |
| Rename | Gives a column a new name, from here or from the variable's details card (5.5). The only block that touches a column rather than rows: it changes a name, never values, and the report lists each old and new name. |

At estimation, rows missing any variable in the model are left out. The results show how many rows each variable's missing values cost, and the MLR.2 card asks whether those rows are missing for a reason related to the outcome.

### 5.3 Summary

- Summary statistics per column (count, missing, mean, sd, min, quartiles, max).
- A histogram per numeric column, frequency tables for categorical ones.
- A correlation table for the chosen columns. Once an estimand on the dataset names the outcome and the variable of interest, their scatter plot and raw correlation lead, and stay visible before any look: a simple correlation is not the model's result.
- A scatter plot for any pair.

### 5.4 Estimand

An estimand is the quantity an analysis sets out to estimate: here, the coefficient on the variable of interest, for a given outcome, unit of observation and reading. Each estimand opens on its own page, where it is defined; the page must be complete before that estimand's Model. In Detailed, the page opens with that one-line definition, and Help explains the term (5.13). Fields:

- the question in one line ("What is the effect of education on wages?")
- the dataset it uses, from the project's datasets (picked automatically when there is one)
- the outcome (y)
- the variable of interest (the coefficient the question is about): a column or a built term. Its menu lists the dataset's columns and built terms and ends with **Build a term**, which opens the same builder as Model's small plus (5.5); the recipe joins the dataset's terms, so Model has it ready. A question about a difference between groups, such as "Is the return to education higher for women?", builds the interaction (educ × female) here, so the expected sign belongs to the right coefficient from the start.
- the unit of observation (person, firm, country, country-year)
- the reading the user wants: a **causal effect** (holding the right things fixed) or a **descriptive association**. The cards adjust their wording: a causal reading needs the exogeneity reasoning; an association needs less, and the report says so.
- the **expected sign** of the effect (positive, negative, none, or unsure), picked in one tap before the first estimate, with an optional line on why. It can't be edited after the first estimate, and it appears beside the result on Result and in the report, so the user sees whether theory and data agreed.

The outcome and the variable of interest are fixed at the estimand's first estimate, like the expected sign. Changing either starts a new estimand in the same project, with its own expected sign, history and lock, and the report lists every estimand. Every model tried for the same estimand (adding a control, an F test on whether a term belongs, another SE type) stays inside that estimand's history. **Ask on another dataset** copies an estimand (its question, outcome, variable of interest, unit, reading and expected sign) onto another of the project's datasets as a new estimand, matching variables by name and asking where a name is missing.

**Planned or exploratory.** An estimand created before any estimand on the same dataset has been looked at counts as planned, however many there are, so subgroups the user means to study are best written before the first lock. An estimand created after another estimand's first look is marked **Exploratory**, with "started after seeing the result of" that estimand, because the result may have prompted it: checking twelve subgroups at 5 percent finds at least one "significant" by chance about half the time. The estimand's page says so while it is written, so the label is no surprise, and nothing is blocked or hidden. A lead is tested with Ask on another dataset, where the estimand counts as planned if the new data is really new. When a dataset is added, the app compares its rows with each of the project's other datasets on the columns they share, with numbers rounded to 6 significant figures so a re-saved copy still matches, and shows the share of its rows found in each (for example "shares 94% of its rows with WAGE1"). An estimand copied onto data that shares more than 10 percent of its rows with the dataset of the estimand it came from counts as exploratory and says why. When the shared columns can't tell rows apart (under 90 percent of rows unique on them in either dataset), the app says it couldn't compare instead of guessing, and the report notes it; an estimand copied onto such data counts as planned, since nothing shows its rows were seen, and its report line says the rows couldn't be compared (Owen, December 13). Data altered more heavily (rescaled, or with noise added) and work done outside the project can't be detected, so every report lists the project's datasets with their rows, hashes, sources and overlaps for the reader to judge. The marking is worked out from `log.jsonl` alone, like the model label (5.10), and sits beside it (for example "Exploratory · model pre-specified").

In Phase 1 the user fills these in by hand. In Phase 3 the agent pre-fills them from the typed question for the user to confirm.

### 5.5 Model (build the equation)

An equation builder: `outcome = variable of interest + ...`, always on one line, never wrapping to a second. The outcome and the variable of interest come from the estimand's page. Below the equation sits a tray of the dataset's variables, with search as a small pill that opens into a box when clicked.

- **Adding terms.** Variables are dragged from the tray into the equation, reordered by dragging and removed by dragging out. A dragged term lifts flat, without tilting. From the keyboard, Enter on a tray variable adds it, Delete on a term removes it, Alt with the arrow keys moves it, "/" opens the tray's search, and Enter there adds the top match. Keyboard moves are announced to screen readers.
- **New variables.** A small plus at the end of the tray **builds a new variable right there** (table below), with a suggested name (such as `exper_sq`) the user can change before it's made; it lands in the tray ready to drag. The builder opens over the step as it stands: after the first estimate the results stay in place behind it, and closing it returns to them. Built variables are stored as **recipes** (for example "square of exper"), not as new columns of numbers, so the app knows what each term means.
- **Long equations.** When the terms don't fit on one line, they fold into group chips by kind: controls (with their powers, logs and rescales), one chip per dummy set (for example "region (4)") and interactions. The variable of interest and every term built from it never fold. Clicking a group opens its terms in a panel under the line, where they can be reordered, dragged out or opened in their details card; open groups share one row there, each as its label followed by its terms with space between groups, wrapping only when the row is full. When the terms fit, no group shows. Where grouping still can't make the line fit, the remaining terms or groups fold into a "+N more" chip, which opens the same way. The tray sorts variables into sections by type (numeric, binary, categorical, built), each folding on a click, under its search pill.
- **Details card.** Holding the pointer on a variable, in the tray or the equation, for about half a second opens a card beside it: its name, description, type, missing values, mean and standard deviation (or its categories), and for a built variable its recipe. The card stays open while the pointer is on it or once clicked into, and Escape closes it; clicking a variable opens it at once, which is also the keyboard and trackpad route. In the card the user can rename the variable and edit its description (renaming a dataset column adds a Rename block to Clean, 5.2; renaming a built variable changes only its label, everywhere it appears), change a built variable's recipe (saved as a new recipe, so earlier runs keep theirs, 5.10) and delete a built variable that no model uses. A column's type is changed on Data.
- **First estimate.** Until the first estimate the step shows only the equation, in the middle of the step, with the tray, the small plus and Estimate. Pressing Estimate the first time slides the equation to the top of the step (about 300 ms, easing out) and fades in the results, the SE type chip and the decision bar below it, with the Specification tests card beside the results, since it can be used from then on. Later estimates don't animate, and with reduced motion the change is instant.

| Build | Rules |
| --- | --- |
| Log | Refused on zero or negative values, with an explanation and two options: leave those rows out (with a selection warning when the variable is the outcome, since that is selection on y) or keep the variable in levels. There is no "log of x plus a constant", because its results depend on the constant and the units (Chen and Roth 2024). |
| Power | Square or cube of a variable. |
| Interaction | Continuous × continuous, dummy × continuous, or dummy × dummy. |
| Dummies | From a categorical column, or from the combinations of two or more categorical or binary columns (for example female and married give married men, married women and single women, with single men as the base group, as in Wooldridge Example 7.6). The base group is left out automatically and named on screen. A column with more than 50 categories asks before making dummies. |
| Rescale | Multiplies by a constant, with a note on how the coefficient changes. |

Estimating:

- OLS. Perfect collinearity stops estimation with a plain explanation of which terms are collinear (MLR.3).
- When one row alone determines a coefficient, as with a dummy that only one row has, that row is fitted exactly and no robust SE for it means anything: estimation stops under every SE type with a plain reason naming the term and the row, and offers to combine the category with another, leave the term out, or filter the row out (Owen, December 13).
- The results table shows each coefficient with its standard error under the model's SE type (rule 10, with the reason for that type), an HC3 column beside it for an estimand under 250 observations, classical SEs in a toggleable column for comparison, the degrees of freedom, n, and how many rows each variable's missing values cost. The results card keeps one size whatever the number of terms: rows scroll inside it, with the column headings, the variable of interest's row and the footer pinned. There are no significance stars: standard errors and p values carry the information, as the AEA journals ask. The estimates, t statistics, p values and confidence intervals of the variable of interest and of terms built from it, $R^2$, adjusted $R^2$ and the overall F show only once the model is locked (rule 5). Once it is locked, those numbers fill their rows in Model's table, while the one-line reading and the expected sign against the found sign are on Result (5.7), not repeated on Model. Tests on other terms stay visible, because testing whether a term belongs (for example whether a control's square is needed) is a legitimate specification tool.
- **Minimum detectable effect.** Before the lock, beside the Lock and see result button, the app shows the smallest effect this model could reliably detect, $2.8 \times \text{SE}$ under the SE the conclusion follows (rule 10), for a 5 percent two-sided test with 80 percent power, in the variable's own units and with a one-line reading. It uses only the standard error, so it reveals neither the sign nor the size of the estimate, and it tells the user whether this data can detect an effect worth knowing.
- **Specification tests.** Tests that help decide what belongs in the model, as opposed to tests of the result, run on Model, on any terms other than the variable of interest and terms built from it, before and after the lock. They use the same builder and the same four kinds as the hypothesis tests on Result (5.7): for example, whether a control's square is needed, or whether several controls matter at all. A joint test is a Wald F test in the current model using its SE type (robust by default, rule 10, so it stays valid under heteroskedasticity), with the classical F alongside. In the comparison view, when one run nests another (same outcome, and the bigger run has every regressor of the smaller), "Test the difference" runs the same test on the extra terms, on the bigger run's sample; if the smaller run used more rows (because an added variable has missing values), the app says so, since an F test needs one sample. Runs that don't nest can't be compared with an F test, and the app says why. A test that includes the variable of interest or a term built from it is a hypothesis test about the estimand: it runs on Result once the model is locked (rule 5), and Model doesn't offer it. The reading of a non-significant result adds that, for a causal question, a confounder belongs in the model whatever its significance.
- Interpretation helpers appear with the coefficients they use, so those for the variable of interest appear once the model is locked. Each comes with a standard error and confidence interval under the model's SE type (a linear-combination test, or the delta method for the turning point):
  - logs (a log built in Model, or a column of type log, 5.1): with a logged outcome and a regressor in levels, the exact percentage change $100(e^{\hat\beta}-1)$ next to $100\hat\beta$; with both logged, an elasticity (a 1 percent change in x goes with a $\hat\beta$ percent change in y); with only the regressor logged, a 1 percent change in x goes with a change of $\hat\beta/100$ in y
  - quadratics: the marginal effect $\hat\beta_1 + 2\hat\beta_2 x$, the turning point $-\hat\beta_1/(2\hat\beta_2)$ and the share of observations past it
  - interactions: the effect of $x_1$ at chosen values of $x_2$
  - the one-line reading uses the sample mean of x unless the user picks another value
- $R^2$, once shown, is never presented as the way to choose a model for a causal question. Fit can't tell you which controls belong.

### 5.6 Check (is the model fit for purpose?)

Assumption cards, one per Wooldridge assumption, each with a status: **not checked, looks fine, violated, can't be tested** (after the user works through its reasoning card it becomes **reasoned through**). Each card has one line on what breaks if the assumption fails, and a "fix in Model" link where a fix exists.

Check lists the cards as rows, grouped Specification, Sample, Exogeneity, Inference and Influence, each a status symbol and a name. Clicking a row opens its card in a side panel from the right, like Notion's side peek, about half the window wide, while the rest of the step blurs slightly behind it. The panel has room for the card's full detail (its tests, plots, reasoning questions and diagrams) and for working through it. Arrows in its header, and the up and down keys, move to the previous or next card without closing it; Escape, its close button or a click on the blurred step closes it, and focus returns to the row.

A testable card's status comes from the current run's tests, so it updates when the model changes: **looks fine** when they don't reject at the 5 percent level, read as "no evidence against", never "confirmed", and **violated** when they do. Each reading accounts for sample size: with tens of thousands of rows tests reject departures too small to matter, and with a few dozen a pass means little. Reasoning answers stay with the estimand. MLR.2 and MLR.4 can't be tested by the data, so their best status is reasoned through (rule 7).

| Assumption | Data check | Reasoning card |
| --- | --- | --- |
| MLR.1 Linear in parameters | RESET test; residual vs fitted plot |  |
| MLR.2 Random sampling | Rows lost to missing values (5.2) | Sample selection: selection on x (fine if the selection variables are in the model) versus selection on y or u (biased); whether missing rows are missing for a reason; whether observations come in groups (students in schools, workers in firms, repeated years of one unit), which suggests cluster-robust SEs by the grouping column (rule 10) |
| MLR.3 No perfect collinearity | Automatic at Model. VIF for near-collinearity, labeled as a precision issue, not a violation |  |
| MLR.4 Zero conditional mean | RESET covers functional form only, so the card's best status is reasoned through | Omitted variables, measurement error in x, proxy variables, bad controls |
| MLR.5 Homoskedasticity | Breusch-Pagan, and White's test in Wooldridge's special form (squared residuals on the fitted values and their square), with classical and robust SEs side by side. A rejection reads "handled by robust SEs" when the model uses them. Neither test changes which SEs are reported (rule 10). |  |
| MLR.6 Normality | Jarque-Bera test on the residuals and a Q-Q plot. Normality matters only for classical SEs in small samples; with robust SEs or a large sample the card says inference relies on asymptotics instead |  |

Beside the cards, an **influential points** check shows leverage and Cook's distance. Estimates without a point go to Robustness, never into the main model.

#### Reasoning cards

**Omitted variables.** The user names a candidate (in Phase 3 the agent suggests some). The card shows the bias formula with its components written out:

$$
\text{bias}(\tilde\beta_1) = \beta_2 \cdot \frac{\operatorname{Cov}(x_1, x_2)}{\operatorname{Var}(x_1)}
$$

It reads in words as "the omitted variable's effect on y, times how it moves with your variable of interest". It also shows the sign table:

|  | $\operatorname{Cov}(x_1, x_2) > 0$ | $\operatorname{Cov}(x_1, x_2) < 0$ |
| --- | --- | --- |
| $\beta_2 > 0$ | upward bias | downward bias |
| $\beta_2 < 0$ | downward bias | upward bias |

The sign of $\operatorname{Cov}(x_1,x_2)$ equals the sign of $\operatorname{Corr}(x_1,x_2)$, so a guess about correlation is enough to sign the bias. The magnitude needs the covariance over the variance. With other regressors in the model, the card says the same ratio applies to $x_1$ after removing what the other regressors explain, so the simple table is an approximation, and the relationship after the other regressors are accounted for can even have the opposite sign to the raw correlation.

**Measurement error.** The card asks how each key variable was recorded (administrative, self-reported, rounded, estimated):

- error in y mostly costs precision, unless the error moves with a regressor (for example grant recipients over-reporting productivity)
- classical error in a regressor shrinks its slope toward zero. In a simple regression the factor is $\frac{\operatorname{Var}(x_1^*)}{\operatorname{Var}(x_1^*) + \operatorname{Var}(e_1)}$. With other regressors the same ratio uses the variance of $x_1^*$ after removing what the other regressors explain, so the shrinkage is worse, and the other coefficients are biased too
- noise alone doesn't prove attenuation; outside the classical case the bias can go either way, so the card reasons from how the data was recorded

**Proxy variables.** The two conditions: the proxy stays out of the ideal error, and once the proxy is known the other regressors don't help predict the missing variable.

**Sample selection.** See MLR.2 above.

**Bad controls.** Asks whether any control is itself caused by the variable of interest (a channel, or mediator), since controlling for it answers a different question, and whether any control is caused by the outcome, since controlling for it biases the estimate.

**Lock.** "Lock and see result" marks the model the report presents as the answer and shows its result; robustness rows hang off it. It sits at the bottom right of Check, at the end of the reading path, with Fix in Model on its left. It is never blocked: if testable cards are unchecked or untestable ones not reasoned through, the lock dialog lists them and offers "Lock anyway", and the report lists them. Locking a model is that model's look; the first model locked in an estimand is pre-specified if it is the one reported (5.10). Changing a locked model unlocks it. Conclude opens only on a locked model.

### 5.7 Result

The locked model's full result, in one view:

- t tests, p values and confidence intervals for every coefficient under rule 10 (below 250 observations, HC1 and HC3 side by side, with the conclusion following HC3), and the expected sign next to the estimate.
- **Hypothesis tests** about the estimand: tests that include the variable of interest or a term built from it, added from plain questions, each showing its hypothesis as a formula. Whether a coefficient differs from zero or from another value (a t test); whether two coefficients are equal, or a combination of them equals a value, such as $\beta_1 + \beta_2 = 1$ (a t test on the linear combination); whether several terms matter together (a Wald F test); and several restrictions together (a Wald F test). Each uses the model's SE type with the classical version alongside and the HC3 column when it applies (rule 10), shows a one-line reading, and is listed in the report. Tests are two-sided; when the expected sign is positive or negative, the one-sided p value in that direction shows beside the two-sided one, since the direction was fixed before the first estimate, and the reading follows the two-sided test. Result lists only these tests: the specification tests stay on Model (5.5), and the report lists both.
- A one-line reading in words of the result on the variable of interest that leads with the size of the effect in plain units (from the interpretation helpers), then its significance, called borderline when HC1 and HC3 disagree (rule 10).

### 5.8 Robustness (same estimand, other reasonable choices)

Alternatives that keep the estimand the same. They appear as rows of a robustness table under the main result and never replace it. The table opens with a one-line summary, repeated in the report: how many rows keep the main result's sign and its significance at 5 percent (for example "Holds in 7 of 8 alternatives: same sign, significant at 5%"), so a reader sees at once whether the result held up or depended on one choice. The rows are the user's own choices, so the summary is no specification search (rule 4). The locked result is already showing and every row is reported, so rows show their results at once, and each counts as looked at. The alternatives:

- the other SE types (HC0 to HC3, and cluster-robust when a grouping column is named), except those already shown
- without influential points
- with and without a control the user marks as debatable, added from the table's Add row menu
- any earlier model from history, promoted in one click and labeled by what differs from the main model

### 5.9 Follow-ups

Deferred to a later phase (section 11). In Phase 1, an alternative that changes what is being estimated is a new estimand (5.4).

### 5.10 Report and history

- Every run is kept, with its estimand, specification, the frozen Clean pipeline and term recipes it used (each stored once under its hash), and its results. It is named automatically by what changed from the run it came from (for example "+ tenure, tenursq" or "SE: HC3"), with an optional note.
- A run is identified by its specification together with its pipeline and recipe hashes. Estimating one that already exists reopens it: no recompute, no duplicate and no new look.
- Any run can be promoted in one click to a robustness row of the locked model, or become the starting point of the next change.
- Up to four runs can be compared side by side in one regression table.
- **Label**, worked out from `log.jsonl` alone: the reported model is "Pre-specified" exactly when it was the locked model at the moment of the estimand's first look. Otherwise it is "Chosen after looking at M of N models": M is the estimand's runs looked at before the reported model was last locked, and N the runs created before that lock, the reported model included. The label covers this project only; work done elsewhere on the same data can't be counted, and the report says so.
- **Reports are per estimand:** each estimand's Report step shows its report. Every report opens with the project's context: how many estimands it studied, planned or exploratory (for example "5 estimands: 2 planned, 3 exploratory", 5.4), the datasets used with their rows, hashes, sources and overlaps, and, where several exploratory estimands test the same outcome and variable of interest in different samples, how many were significant at 5 percent beside how many chance alone would give (for example "1 of 12 significant; about 0.6 expected by chance"). The whole project exports as one combined report from the project's menu.
- An estimand's report shows its question with its expected sign and whether it was planned or exploratory, the reported model with its label and any reason given for switching (4.3), any cards left open at lock, the result with its joint tests, the robustness table, any sample changes made after the first look, and every model estimated with the tests run on it, marked looked at or not.
- The report opens in the app and exports as HTML, which prints to PDF. Any regression table can be copied as a table that pastes into Word, Excel or Google Docs.
- **Export:** a runnable Python script (pandas and statsmodels) that rebuilds each run's own pipeline and terms from their snapshots and re-estimates every run. The script pins the same library versions the app uses.

### 5.11 Project files

A project is saved as one file, `.ctrs`, built the way careful empirical work is organized: raw data that is never touched, every change written down as a recipe, a log of everything that was run, and a script that reproduces it without the app.

- **Container:** a zip archive with readable files inside (like `.docx`), so anyone can rename it to `.zip` and check its contents without Ceteris.

| Inside | What it holds |
| --- | --- |
| `data/` | Every dataset of the project exactly as loaded, never modified, each with its SHA-256 hash |
| `recipe.json` | The Clean pipeline and term recipe snapshots by hash, estimands with expected signs, model specs, card answers |
| `log.jsonl` | Append-only log of every dataset added, estimand started, dataset picked for an estimand, run, look, lock, unlock, promotion to a robustness row and sample change, with timestamps. Entries are never edited. |
| `results.json` | Every run's full results and test results, by run id, for anyone checking the file without Ceteris: its `EstimateResult` and its tests as `{ request, result }` pairs. The app refits instead of reading them. When the small-sample rule switches on for an estimand, the refit runs each run's recorded tests again, so the file never holds a test computed under the earlier setting (rule 10). |
| `analysis.py` | The exported script (5.10), regenerated on every save |
| `versions.json` | The app's version and every library version the engine reports (Python, Pyodide, NumPy, SciPy, pandas, statsmodels, patsy) |
| `README.txt` | What each file is and how to rerun `analysis.py` |

- **Sharing:** the file always contains the data, and the save dialog says so.
- **Saving:** while a project is open, the app keeps a working copy in its own data folder and autosaves there. A new project lives only as that working copy until the user first saves it and picks where its `.ctrs` file goes; closing a project that was never saved asks Save, Don't save or Cancel, and Don't save deletes the working copy. A saved project's `.ctrs` file is written on save and on close, to a temporary file that then replaces the old one, so a crash never leaves a half-written project, and after a crash the app offers to restore the working copy. Save As on a project never saved is its first save and keeps its id; on a saved project, to another path, it writes a new project with a new id, which becomes the open one and stays in the original's group, and leaves the original file as it was. Quitting the app closes the open project first, as Close does, and Cancel keeps the app running. Opening, saving and closing pass the engine's library versions to the main process, which writes them to `versions.json` and compares them on open.
- **Opening:** Ceteris checks each dataset's hash. If the library versions differ from the file's, it warns that results may differ slightly.
- **Honest limits:** the log is append-only but not tamper-evident: it records honest work and doesn't prove it. The project file and `analysis.py` hold every run's full results, so rule 5 governs the app's screens and report, not files opened outside the app. Rule 5 is a nudge and a record, not a barrier: it stops the app from showing the result before the lock, not someone working it out on purpose from numbers on screen (for example from Summary's correlations and standard deviations), and anyone set on p-hacking can use other software anyway.

### 5.12 Formula display rule

Formulas show their components rather than Greek shorthand: $\operatorname{Cov}(x_1,x_2)/\operatorname{Var}(x_1)$ instead of $\delta_1$, and $\operatorname{Var}(u)$ instead of $\sigma^2$. In Detailed, every formula is followed by one line saying in words what it means, and every number the user needs to act on comes with a plain-English reading before the number itself; Concise gives it a short label instead (section 10).

### 5.13 Help (in Settings)

Help is a section of Settings, reached from Settings and from the info links beside each rule (section 10); the sidebar doesn't carry it. It opens with About (what Ceteris is, an all-in-one econometrics tool that also teaches, with its version and licence), then How to use Ceteris (a short guide to the two sections, what each step does, and the keyboard shortcuts), then Why Ceteris works this way: one page that explains in plain English every rule that shapes a result, with a contents menu at its top that drops down when clicked and jumps to an entry, though the user can also simply scroll through it:

- why the result is hidden until the model is locked, what counts as a look, and how the report's label is worked out (rule 5, 5.10); that having a position is fine, since the lock asks only that the position doesn't decide which evidence counts; what an estimand is, and how planned and exploratory estimands differ (5.4)
- the standard errors: HC1 as the headline, the HC3 column below 250 observations and why the conclusion follows it, cluster-robust SEs, and why no test picks the type (rule 10)
- the minimum detectable effect (5.5)
- how card statuses are decided, and why untestable assumptions stop at reasoned through (5.6, rule 7)
- what is kept and logged, what the project file holds, and what isn't blinded (rule 6, 5.11)
- what never leaves the device (rule 1)

Every entry has the same shape: the rule in one line, why it exists, what it means for the user's work, and its source (for example Long and Ervin 2000, or the CMA's and European Commission's guidance). Entries are written once and shared by Help and the info links, so the two can't drift apart. The report names the app version, so a reader knows which rules applied.

## 6. Architecture

- **App shell:** Electron, as in applyr: a main process (files, keychain, network for agents, updates), a preload bridge, and a renderer. Pyodide, its packages and the interface fonts load from inside the app through a custom protocol. The content security policy allows WebAssembly and blocks every other origin, so the only request that leaves the app in Phase 1 is the update check. Chromium's background throttling is off (`disable-renderer-backgrounding`, `disable-backgrounding-occluded-windows`), so the engine boots at full speed when the window is behind another app (P0.1).
- **UI:** React, TypeScript and Vite in the renderer.
- **Engine:** a plain Python package, `ceteris_engine`, using pandas and statsmodels. In the app it runs in Pyodide (Python compiled to WebAssembly) inside a Web Worker, with Pyodide and every package shipped inside the app. Natively it runs under pytest for tests, pinned to the same library versions Pyodide ships, so results match. A Web Worker can't be interrupted mid-computation, so a long one is cancelled by restarting the worker, with a skeleton while it reloads. Pyodide rather than a bundled native Python because users need no Python install, the app works offline from first launch, and there are no native Python binaries to sign for macOS notarization.
- **Workflow code:** the regression workflow (4.4) lives in its own Python module in the engine and its own folder in the UI, so the shell, sidebar, project file and history stay free of regression-specific code. There is no plugin registry until a second workflow needs one.
- **Bridge:** one typed message interface between the UI and the engine (section 8). It also enforces rule 5: it withholds the hidden numbers from the rest of the UI and releases a run's only through `reveal(runId)`, which writes the look to the log first and is called only by locking a run or promoting it to a robustness row. If datasets ever outgrow Pyodide, a native Python process can replace only the bridge's far side.
- **No server.** Everything runs on the user's laptop. Network calls (Anthropic in Phase 3, DBnomics and the World Bank in Phase 4, update checks) go from the main process.
- **Agents (Phases 3 and 4):** the main process calls the Anthropic API with the user's own key. The model sits behind a provider interface so a local model (Ollama) can be added later. Exact model ids come from the `claude-api` skill at build time.
- **Packaging and updates:** electron-builder, built by CI for macOS (Apple Silicon and Intel) and Windows, published to GitHub Releases. Builds carry no Apple or Microsoft certificate (section 12), but CI ad-hoc signs the macOS app so Apple Silicon Macs let the user approve it instead of calling it damaged. Public downloads and the update check need the repo to be public. The app checks GitHub Releases for a newer version and, when one exists, says so and links to its release page: an unsigned macOS app can't install updates itself.

## 7. Data ownership and storage

| Data | Where it lives | Who controls it |
| --- | --- | --- |
| Project with its datasets as loaded | A `.ctrs` project file on the user's disk (5.11), opened from the sidebar, the File menu or a double-click | The user. Sharing the file shares its data, so the save dialog says so. |
| Working copy of an open project, or of one never saved | The app's own data folder, until the project is saved and closed, or discarded | The user. |
| Recent projects list, groups, settings | The app's own settings folder | The user. "Remove from list" doesn't delete the file, and deleting a group deletes no project. |
| Anthropic API key (Phase 3) | The operating system's keychain | The user. "Forget key" removes it. |
| Sample datasets | Bundled with the app | Not part of any project file unless the user saves one. |
| Agent requests (Phase 3) | Sent to `api.anthropic.com` only | Contents limited by rule 1. |

## 8. Engine contract

Every message is a request with an id and a typed payload, and gets exactly one response with the same id: either a typed result or a typed error with a plain-English message. Payloads are validated with zod on the TypeScript side, and the Python entry points check their inputs. Requests are keyed by content, a dataset hash, a model spec and pipeline and recipe hashes, so the engine keeps no state that matters and refits after a project reopens; run ids are created by the UI. The engine always returns full statistics; the bridge withholds what rule 5 hides until `reveal` (section 6), and a test enforces it.

| Request | Payload | Result |
| --- | --- | --- |
| `init` | none | library versions, load time |
| `loadDataset` | bytes, format, name | `DatasetMeta`, with `.dta` variable labels as descriptions |
| `loadSample` | sample name | `DatasetMeta` and the sample file's bytes, which the project keeps in `data/` like any loaded file |
| `compareRows` | two dataset hashes | share of the first's rows found in the second on their shared columns, or null when those columns can't tell rows apart (5.4) |
| `applyPipeline` | clean blocks, term recipes | `DatasetMeta`, pipeline and recipe hashes, each enabled block's effect in order (`{ block, dropped, changed }`, 5.2), and warnings, which are plain-English notes on the built terms (5.5) |
| `healthCheck` | dataset, pipeline and recipe hashes | missing values, likely missing codes, duplicate rows and constant columns, each with its block (5.2) |
| `rows` | the same hashes, offset, count | a page of the cleaned rows for the Data step's table |
| `summarize` | columns | summary statistics, histogram bins, frequency tables, correlations |
| `estimate` | `ModelSpec`, pipeline and recipe hashes, the variable of interest, whether the estimand is small-sample (rule 10) | `EstimateResult`, with the minimum detectable effect for the variable of interest (5.5) |
| `runTest` | the same keys (the small-sample flag included), test name, options (joint tests and linear restrictions included) | `TestResult` |
| `helper` | the same keys, helper kind, parameters (the value of x to read an effect at, the sample mean when absent, 5.5), and `logs`: the run's frame names of the dataset's log-type columns | marginal effects, turning point, effects at values, each with SE and confidence interval |
| `diagnose` | the same keys | fitted values, residuals, leverage, Cook's distance, Q-Q points and VIFs, for Check's plots (5.6) |
| `agentSummary` | columns | names, descriptions, summary statistics only (Phase 3) |
| `exportPython` | project | script text |

## 9. Data model

```ts
type Project = {
  id: string; name: string; createdAt: string;
  track: "data-first" | "question-first";
  workflow: string;             // "regression-cross-section" in Phase 1
  datasets: Dataset[];          // one or more once data is loaded; each estimand uses one
  pipelines: Record<string, CleanBlock[]>;  // frozen snapshots by hash, one per pipeline a run used
  recipes: Record<string, TermRecipe[]>;    // frozen snapshots by hash
  threads: Thread[];            // one per estimand
  reached: Record<string, string[]>;  // by dataset hash: the steps under Datasets the user has reached, which the sidebar shows (4.2)
  runs: Run[];                  // never deleted while the project exists
};
type ProjectGroup = { id: string; name: string; projects: string[] };  // kept in the app's settings beside the recent projects list, never in a .ctrs file (§7); projects: project ids, each in at most one group (4.1)
type Dataset = { meta: DatasetMeta; clean: CleanBlock[]; terms: TermRecipe[]; overlap: { with: string; share: number | null; reverse: number | null }[]; logHistory: { column: string; of: string }[] };  // clean, terms: its current pipeline and recipes, shared by every estimand on it; overlap: for each earlier dataset (by hash), share is the share of this dataset's rows found in it and reverse the share of its rows found in this one, null when the shared columns can't tell rows apart (5.4); logHistory: every column once typed as the log of another, in loaded-file names, kept whatever its type says now, so rule 5 hides it while what it was the log of is hidden (5.1)
type Thread = {
  id: string;
  dataset: string | null;       // the hash of the dataset it uses; null while a question-first project has no data
  estimand: Estimand;
  smallSample: boolean;         // set once any run in the estimand has under 250 observations, never cleared: HC3 column, conclusion follows it (rule 10)
  lockedRunId: string | null;
  reached: string[];            // this estimand's steps the user has reached (4.2)
  lockLog: { at: string; runId: string | null; openCards: string[]; reason?: string }[];  // runId null = unlocked; reason: the answer to Why switch (4.3)
  cards: CardState[];           // reasoning answers; testable statuses come from the current run's tests
  robustness: string[];         // run ids
};
type Estimand = { text: string; outcome: VariableRef | null; focus: VariableRef | null; unit: string | null; reading: "causal" | "association" | null; expected: { sign: "+" | "-" | "0" | "?"; why?: string; at: string } | null };  // text: its question in one line; reading: null until chosen; focus: the variable of interest, a column or a built term (5.4)
type VariableRef = { column: string } | { term: string; dummy?: string };  // column: its name in the loaded file, before any Rename; term: a built term's recipe id, which survives renaming the term; dummy: for a dummies recipe, the id of the one dummy the estimand is about (5.4: one coefficient). A rename never changes which variable an estimand is about, so rule 5 keeps hiding it under its new name
type DatasetMeta = { name: string; format: "csv" | "xlsx" | "dta" | "sample"; rows: number; hash: string; columns: ColumnMeta[]; source?: string };
type ColumnMeta = { name: string; kind: "numeric" | "log" | "binary" | "categorical" | "text" | "date"; logOf?: string; description?: string };  // logOf: for kind "log", the variable it is the log of, worded in the readings (5.1)
type CleanBlock = { id: string; enabled: boolean; kind: "dropMissing" | "filter" | "markMissing" | "dropDuplicates" | "rename"; params: Record<string, unknown> };
type TermRecipe = { id: string; name: string; kind: "log" | "power" | "interaction" | "dummies" | "rescale"; inputs: string[]; params: Record<string, unknown>; note?: string };
type ModelSpec = { outcome: string; regressors: string[]; se: "classical" | "HC0" | "HC1" | "HC2" | "HC3" | "cluster"; clusterBy?: string; excludeRows?: number[] };  // row positions in the original file, so Clean changes can't shift them
type Run = { id: string; threadId: string; createdAt: string; parentId?: string; spec: ModelSpec; pipelineHash: string; recipeHash: string; tests: TestRequest[]; lookedAt?: string; note?: string };  // tests: the tests run on it; lookedAt: first time its result was shown (its first lock, or its promotion to a robustness row). Its results are never part of the UI's state (rule 5): the bridge holds them, results.json keeps them (5.11), and the engine refits them after a project reopens
type EstimateResult = { n: number; df: number; rowsLost: Record<string, number>; coefs: Coef[]; r2: number; adjR2: number; f: { stat: number; p: number; robust: boolean; classical?: { statistic: number; p: number }; hc3?: { statistic: number; p: number } }; seType: ModelSpec["se"]; clusterBy?: string; mde: number };  // df: the inference degrees of freedom, n − k − 1, or clusters − 1 under cluster-robust SEs (rule 10); rowsLost: rows each variable's missing values cost; mde: the minimum detectable effect, 2.8 times the variable of interest's SE under the SE the conclusion follows (5.5)
type Coef = { term: string; estimate: number; se: number; classicalSe: number; t: number; p: number; ci: [number, number]; hc3?: { se: number; t: number; p: number; ci: [number, number] } };  // hc3: the small-sample column (rule 10)
type TestResult = { test: string; statistic: number; df?: number[]; p: number; reading: string; terms?: string[]; hypothesis?: string; oneSidedP?: number; against?: string; classical?: { statistic: number; p: number }; hc3?: { statistic: number; p: number; oneSidedP?: number } };  // terms: the test's terms; hypothesis: the null as written, e.g. "educ = exper"; oneSidedP: in the expected sign's direction, beside the headline p and, in a small-sample estimand, beside HC3's; against: the nested run it compares with
type TestRequest = { kind: "reset" | "breuschPagan" | "white" | "jarqueBera" | "joint" | "linear" | "restrictions" | "nested" } & Record<string, unknown>;  // each kind's fields (its terms, combinations or the nested run) are defined in packages/contracts
type CardState = { card: string; status: "not-checked" | "looks-fine" | "violated" | "cant-test" | "reasoned"; answers: Record<string, unknown>; note?: string; agent?: AgentGuess[] };
type AgentGuess = { candidate: string; betaSign: "+" | "-" | "?"; covSign: "+" | "-" | "?"; reason: string; confidence: "low" | "medium" | "high"; overridden?: boolean };
```

## 10. UI direction

- **Process:** low-fidelity wireframes of every step, as a Claude artifact Owen can open, click through and comment on. Owen approves them before any UI code. Owen approved them on December 13, 2026 (artifact version `1797131131-b7e3`, revision 12, kept in the repo as `docs/design/wireframes.html`). Then `impeccable` (`PRODUCT.md`, `DESIGN.md`, craft floor) and Emil Kowalski's skills guide the build, with `impeccable` audit and critique, `review-animations` and `break-ui` before merge.
- **Show it when it's needed.** A control appears only at the step that needs it, and only once it can be used: anything that belongs to a later stage, such as Lock before an estimate, History before a second run or Compare before two, stays hidden until then, because it adds clutter and no information. How-to hints ("Drag a variable in", "Press + to build a new variable") show only where something is empty and only until the user has done that action once, in either setting; Show tips again in Settings brings them back, and screen readers keep the instructions in accessible names. Assumption cards live only on Check, which appears after the first estimate; Model doesn't repeat them. The result on the variable of interest appears when the user locks the model (rule 5); until then the minimum detectable effect and the standard error show beside the Lock and see result button, with no placeholder for the hidden numbers.
- **Symbols over words on buttons.** Buttons use icons, with a tooltip and an accessible name. A text label appears only when it carries information the icon can't (for example "Lock and see result", or a count).
- **Diagrams where they explain faster than text:**
  - the Clean pipeline as a flow of blocks
  - the omitted-variable card as a small causal diagram ($x_2$ pointing to both $x_1$ and $y$), with the guessed signs on the arrows and the bias direction it implies
  - the bad-control card as a path diagram showing the mediator between the variable of interest and the outcome
  - the selection card as the two-panel picture of cutting the sample on x versus on y
  - the measurement-error card as the flattened line that classical error in x produces
- **Built for people.** Ceteris follows the conventions people already know from other software, and the way people read and act, rather than inventing its own. Each step reads top to bottom and left to right and ends at its decision. The primary action sits at the bottom right of its card or page, the end of the reading path, with going back to tweak as the secondary action on its left; a long step pins that bar to the bottom so it stays in reach. The top bar holds only navigation and the Explanations icon. Destructive actions sit apart from the primary one, and keys behave as people expect (Escape closes, Enter confirms, Tab moves forward). Cards on each step follow the same order, the one an applied econometrician reads in: what is estimated and on which sample before any number, the variable of interest before the controls, the size of an effect before its significance, and the main result before its alternatives. The wireframes settle each step's order. Each step is laid out to use its empty space so it fits Owen's MacBook Pro in full screen (1512 by 945 points, the 14-inch screen's default size below the camera notch) without scrolling the page; content that is long by nature (the data grid, a long coefficient table, the report) scrolls inside its own card while the decision bar stays in place. Columns are balanced, with no large empty areas. In a smaller window, down to 1280 by 800, the page may scroll with the decision bar pinned, and nothing is cut off.
- **Adding in sidebars:** a plus that shows on hover or keyboard focus at the right end of a section's or item's row, never an always-visible "New …" or "Add …" row (Owen's preference, December 13).
- **Words before numbers.** Every result leads with its reading, then the numbers: a short line in Concise, a sentence in Detailed (section 5.12).
- **Numbers:** every reported value and statistic (estimates, standard errors, test statistics, p values, confidence limits, $R^2$, percentages) shows to 4 significant figures, on screen and in the report, with p values below 0.0001 shown as \< 0.0001. Counts (rows, observations, categories, degrees of freedom) stay whole numbers. Every card that reports numbers has an expand button that grows the card into a large centred view, with the step behind slightly blurred, showing the same values at full precision; Escape or its close button shrinks it back. The report keeps the same 4 significant figures and expand buttons, and the exported HTML report has a Full precision switch.
- **Rules explained where they apply.** A small info link beside a rule's effect (the reason for the SE type, Lock and see result, the minimum detectable effect, a card's status, the report's label) opens that rule's entry in Help (5.13).
- **Teaching text in one place.** Text that teaches rather than reports (step introductions, the plain-English readings, what each assumption and test means, why each rule applies, the line in words under each formula, worked examples, notes on what a transformation does to a coefficient) goes through one shared component, shown in Detailed.
- **Explanations switch:** Concise (the default) or Detailed, set by a small icon at the right of every step's top bar that flips like a coin between the two, and by the same control in Settings. Concise trusts the user's judgement, as a professional would want: the figures with short labels, the result as one short line led by its size, warnings in a few words for what the user might miss, each rule's effect as a short label with its info link, and the reasoning cards' questions without their explanations. Detailed adds the teaching text, in one consistent place and style so the layout keeps its shape. Neither hides a number, a warning, a rule's effect or an info link, and every rule stays in force in both. Phase 1 writes the teaching text first, because Owen is a student now.
- **Look (from Owen's "Aurora Blend" reference, attached on the Handover page):**
  - White is the main color: white surfaces, generous space and little tint. Text always sits inside a card or surface with padding and never touches the window frame. On the start screen, which has no window edge to protect, the heading, composer and sample chips sit directly on the glow, centred with generous space, and the composer is the only box, outlined by a pale hairline with a soft shadow so it sits lightly on the glow; its focus ring stays strong. They stay centred in the window as one group, horizontally and vertically, and recentre as the composer grows. Inside a card, dividers and space separate content, never nested cards or extra borders.
  - The aurora colors are accents for fills and soft gradients only, used sparingly (the start screen's glow, the selected step, chips). A gradient is stretched so each element shows one section of it, never the full pink-to-blue sweep: pink `#FFE3E8`, lavender `#E7D6FF`, periwinkle `#C6CFFF`, blue `#8EB7FF`. They are never used for text, because on white they reach only 1.2:1 to 2.0:1 contrast.
  - Text is a deep plum taken from the reference (around `#4F3F63`, about 9.4:1 on white). Primary action buttons use the gradient's deepest section, periwinkle `#C6CFFF` into blue `#8EB7FF`, as a soft gradient rather than a block of color, with plum text (above 4.5:1 on both ends). Links and focus rings use a darker blue from the same family that passes 4.5:1. Final values are set in `DESIGN.md` with contrast checks.
  - Card statuses (looks fine, violated, can't be tested, reasoned through) each show as a symbol in its own color, yellow among them, with no tinted chip; not checked is a dashed ring. The label is in the symbol's tooltip and accessible name, and a legend sits on the Check step and in Help.
  - Charts fill their marks (bars, areas, bands) with a gradient from the primary button's blue to the highlight color of the selected step, never a flat block of blue, with an edge dark enough to keep 3:1 against white; lines and points use darker steps of the aurora hues so they stay visible. Checked with the `dataviz` skill.
  - App icon: a causal graph in white. The confounder is boxed (adjusted for) and its back-door paths are dotted, above a bold arrow from cause to effect. It sits on the aurora a step deeper than the interface's (`#FBB4CB`, `#DDB0F6`, `#A9B5FB`, `#7499F3`), because white on the interface's pastels washes out in the Dock. Owen approved it on December 12, 2026. The master is `docs/design/app-icon.svg`, exported to `docs/design/app-icon.png` (1024 px, transparent, on the macOS icon grid), which electron-builder converts for macOS and Windows.
  - Type: Google Sans Flex for the interface (the reference's typeface family, now open source), Google Sans Code for the exported script, tabular figures in results tables, all bundled with the app.
- **Accessibility:** WCAG 2.1 AA, and every action is reachable by keyboard.
- **Interaction craft:** Owen's [Software UI preferences](https://app.notion.com/p/43497080891e81ac88fdc0c57bcca245) apply throughout: skeletons while the engine loads or computes, pre-rendering the likely next step, optimistic updates for UI state, stale-while-revalidate for cached views, view transitions between steps, interruptible animations, shortcut hints shown only when needed, concentric corner radii that never go below half the card's radius, continuous corners, hit slop on small icon buttons, tabular numbers and balanced headlines.
- **Coming back keeps your place** (Owen, December 13). Returning to a step or to a project restores where the user was: the step, the scroll position, the selections, text typed but not yet submitted, and every choice made. Anything normally hidden comes back closed (menus, dropdowns, popovers, expandable sections), while every choice stays exactly as the user left it. The place is remembered per screen: each dataset step and each estimand step keeps its own. What is remembered follows SPEC's ownership: facts about the data (column types and descriptions, the log record, Clean and built variables) are shared by every estimand on that dataset, and each estimand's own decisions (its question, reading, expected sign, model, locks, reasoning cards and looks) stay its own, since sharing them would undo pre-specification (5.4).

## 11. Phases and acceptance criteria

### Phase 0: feasibility spike (before the foundation)

- P0.1 In a bare Electron app packaged as it will ship (not a dev build), with Pyodide, pandas, statsmodels and openpyxl loaded through the custom protocol under the production content security policy, measure the installer and installed sizes and the time from launch to a ready engine, cold and warm, on a typical laptop. Targets (Owen, December 12, 2026): the start screen usable within 1 second on every launch after the first, since a new copy's first launch adds macOS's own check (about 1.1 s) before the app's code runs, and the engine ready within 8 seconds cold. Record the numbers here.
  - Result (December 12, 2026, MacBook Pro, Apple M6, 24 GB): installer 156.5 MB (`.dmg`; `.zip` 152.7 MB), installed app 313.9 MB. From process start, medians of 6 runs: start screen usable 0.24 s warm and 1.31 s cold, engine ready 4.65 s warm and 5.72 s cold. The cold start screen misses 1 second only on the first launch of a new copy, because macOS's one-time Gatekeeper scan of the ad-hoc-signed app takes about 1.1 s before the app's code runs. With the window behind another app, the engine takes 13 to 17 s (Chromium lowers its priority). Electron 45.7.0, electron-builder 26.18.0, Pyodide 314.0.8 (Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6, numpy 2.4.6, scipy 1.18.0), openpyxl 3.1.5.
- P0.2 Confirm every statsmodels function Phase 1 needs runs in Pyodide: OLS with HC0 to HC3 and cluster-robust SEs, `het_breuschpagan`, the special White test (an OLS of squared residuals on the fitted values and their square), `linear_reset`, `variance_inflation_factor`, `jarque_bera`, leverage and Cook's distance from `OLSInfluence`, and Wald tests and linear combinations (`wald_test`, `t_test`).
  - Result (December 12, 2026, MacBook Pro, Apple M6, 24 GB): every function listed runs in Pyodide in the packaged app's worker and matches native statsmodels on WAGE1 to a relative 1e-8 (largest difference 2.2e-10, in Cook's distance). Pyodide 314.0.8, statsmodels 0.14.6, pandas 3.0.2, numpy 2.4.6, scipy 1.18.0; native Python 3.14.2 with the same versions.
- P0.3 Time reading a 100,000 by 50 file as CSV, XLSX and `.dta` in Pyodide. The results set criterion 2's time limits; if XLSX is far slower, the app says so while it loads.
  - Decision (Owen, December 12, 2026): XLSX is read with python-calamine, which Pyodide ships. Criterion 2's limits for a 100,000 by 50 file: 2 s for CSV and `.dta`, 15 s for XLSX, which shows "XLSX files load more slowly" while it loads.
  - Result (December 12, 2026, MacBook Pro, Apple M6, 24 GB): a synthetic 100,000 by 50 file, from the main process reading it to a DataFrame in the packaged app's worker, medians of 3 runs: CSV 0.29 s (43.3 MB), `.dta` 0.15 s (34.8 MB), XLSX 19.5 s with openpyxl, pandas' default (38.1 MB), or 4.0 s with python-calamine. Pyodide 314.0.8, pandas 3.0.2 (`read_csv`, `read_stata`, `read_excel`), openpyxl 3.1.5, python-calamine 0.6.2.
- P0.4 Compute Wooldridge Example 8.1's robust SEs natively under HC0 and HC1, and record which one reproduces the book's printed values (Phase 1 criterion 6).
  - Result (December 12, 2026, MacBook Pro, Apple M6, 24 GB): not settled. With statsmodels 0.14.6 (Python 3.14.2, pandas 3.0.2, WAGE1 from `wooldridge` 0.5.0), HC0 and HC1 round alike at three decimals for every term but `marrfem` (HC0 .058, HC1 .059). No citable source quoting the printed values was found. Closed without reading the book (Owen, December 13): the headline is HC1 by rule 10 whatever the book prints, so criterion 6 checks robust SEs against native statsmodels, not the printed brackets.
- P0.5 Download the spike's ad-hoc-signed macOS build through a browser, so it carries the quarantine flag, and record what macOS shows and the steps to open it.
  - Result (December 13, 2026, the same Mac, macOS 27.2.1): Owen downloaded `Ceteris Spike-0.0.0-arm64.dmg` in Brave, and it carried the quarantine flag. Opening the app from Applications showed "“Ceteris Spike” Not Opened" ("Apple could not verify “Ceteris Spike” is free of malware that may harm your Mac or compromise your privacy."), with Move to Trash and Done. After Done, System Settings › Privacy & Security showed "“Ceteris Spike” was blocked to protect your Mac." with Open Anyway and the same sentence. Open Anyway and the Mac's password opened the app, which showed "Engine ready: Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6". No dialog called the app damaged. The confirmation shown after Open Anyway was not captured.

### Phase 1: guided OLS, no agents

1. From the start screen, a question only, a dataset only, or both each lands on the right track and step (section 4.1).
2. CSV, XLSX and `.dta` files up to 100,000 by 50 load within the times P0.3 sets, and `.dta` variable labels become column descriptions. A text column with a real category "None" loads with no missing values, and the health check lists "None" as a likely missing code for the user to decide. A second dataset loads into the same project with its own Clean and Summary, and Ask on another dataset copies an estimand onto it. Adding a dataset reports its row overlap with the project's other datasets, and an estimand copied onto data sharing more than 10 percent of its rows with its source estimand's dataset counts as exploratory. Bigger files show the speed warning.
3. Every Clean block can be turned off, moved and deleted, and the original data's hash never changes. On a fixture built with each problem, the data health check lists the missing values per column, the likely missing codes, the duplicate rows and the constant columns, each missing-value, missing-code and duplicate finding with its one-click block and each constant column with its note. A Clean change made after an estimand's first look appears in the report as a sample change.
4. In Model, a new variable can be built from the tray's small plus without leaving the step, variables go into the equation by dragging or by keyboard, and a variable's details card opens on hover or click, including dummy × dummy interactions and dummies from combinations of columns. Every built term is stored as a recipe. The Estimand page's Build a term opens the same builder, so a built term can be an estimand's variable of interest (5.4). A log of a non-positive value is refused with the two options in 5.5 and no shift. Dummies leave out and name a base group, and a column with more than 50 categories asks first.
5. Model stays hidden until the estimand's page has an outcome, a variable of interest, a reading and an expected sign (one tap; the reason is optional). The expected sign, the outcome and the variable of interest can't change after the estimand's first estimate; changing the outcome or the variable of interest starts a new estimand. The expected sign appears beside the result on Result and in the report.
6. On WAGE1 (Wooldridge Examples 7.6 and 8.1: `lwage` on `marrmale`, `marrfem`, `singfem`, `educ`, `exper`, `expersq`, `tenure`, `tenursq`, the first three built as combination dummies from `female` and `married`), coefficients and classical SEs match the book at the precision it prints, and every value, robust SEs included, matches native statsmodels to a relative tolerance of $10^{-8}$. Every estimand's headline SE is HC1. Once any model in an estimand has fewer than 250 observations, every unclustered model in it shows an HC3 column from then on, its reading follows HC3 and calls the result borderline when the two disagree at 5 percent, the app shows why, and no Check result changes this.
7. The UI receives the numbers rule 5 hides only through `reveal(runId)`, which logs the look first and is called only by locking a run or promoting it to a robustness row. Until it is called for a run, no screen, tooltip, chart, accessibility label or report shows them; a changed model starts hidden again, and a model already looked at stays visible. Diagnostics, other terms' estimates and tests, the variable of interest's standard error and the minimum detectable effect are visible before the look. Tests cover the bridge's withholding and every results screen. The project file and `analysis.py` are not blinded (5.11).
8. Lock is never blocked. With cards still open, the lock dialog lists them and offers Lock anyway, and the report lists them. Locking a model shows its result and logs the look; changing it unlocks it, and the new model starts hidden.
9. The report's label follows 5.10, computed from `log.jsonl` alone, and a test covers lock A (its look), unlock, lock B (its look), unlock, relock A (pre-specified). The report lists every model, marked looked at or not, and says the label covers this project only. An estimand created after another estimand's first look is marked Exploratory from `log.jsonl` alone, the report's estimand count and chance line follow 5.10, and locking a different model after the first look asks Why switch, with the report showing the answer or "no reason given".
10. Every test in 5.6 matches native statsmodels on the same fixture to a relative $10^{-8}$ and shows its plain-English reading, and each testable card's status follows the 5 percent rule on the current run.
11. The interpretation helpers give correct values, standard errors and confidence intervals on WAGE1 quadratic and log fixtures, checked by hand as well as against statsmodels. Robust and classical joint F tests, and the t and F tests of linear restrictions (a coefficient against a value, two coefficients equal, several restrictions together, with the one-sided p value in the expected direction), match native statsmodels to a relative $10^{-8}$, one robust F is checked by hand, and a nested comparison of two runs is computed on the bigger run's sample and says when the smaller run used more rows.
12. No card for an assumption the data can't test (MLR.2, MLR.4 and the reasoning cards) ever shows "looks fine".
13. The omitted-variable card shows the formula with its components, the sign table and the multiple-regressor caveat, including the possible sign flip. The measurement-error card shows the simple and with-controls cases. The proxy, selection and bad-control cards (mediators and controls caused by the outcome) are present and follow 5.6.
14. Every robustness alternative in 5.8 appears as a row under the locked result and never replaces it, and the table's summary line counts the rows that keep the main result's sign and significance.
15. History keeps every run, named by what changed, and up to four can be compared side by side. Re-estimating an existing run (the same specification, pipeline and recipes) reopens it without a new look, and any run can be promoted to a robustness row. After a Clean block or recipe is edited, every earlier run still re-estimates from its own snapshots.
16. The exported Python script runs natively and reproduces every run to a relative $10^{-8}$.
17. The network log of a whole project, from loading data to the report, shows no request containing dataset content. In Phase 1 the only request is the update check, and the content security policy blocks every other origin.
18. CI builds installers for macOS (Apple Silicon and Intel) and Windows, ad-hoc signs the macOS app, and publishes them to GitHub Releases. Once the repo is public, a copy downloaded through a browser onto a second machine installs, opens with the network off, works through a full project on a bundled sample, saves a `.ctrs` file, and reopens it with every run intact. When a newer release exists, the app says so and links to it; until the repo is public, that is tested against a stub release feed.
19. A saved `.ctrs` file unzips to the layout in 5.11. Its `data/` files match the originals byte for byte and hash, a re-saved project's log begins with the old log unchanged, and its `analysis.py` reproduces every run outside the app. Killing the app mid-save leaves the previous file intact, the working copy restores after a crash, and a library version change shows a warning on open.
20. The sidebar and every panel can be collapsed, and the collapsed rail keeps only the actions (expand, new project, open project) and a Settings gear pinned at its bottom. The sidebar's Groups section folds; groups can be created, renamed and deleted, a hover or focus plus starts a group from the Groups heading and a project inside a group from the group's name, projects move between groups and out of them by dragging or from the keyboard, a project is in at most one group, deleting a group keeps its projects, and no `.ctrs` file records a group.
21. Icon-only buttons all have a tooltip and an accessible name, and the diagrams listed in section 10 appear on their cards and steps. Help (5.13) has About, How to use Ceteris and an entry for every rule it lists, and every info link opens its entry. The Explanations switch starts on Concise, Detailed adds every teaching text, switching never changes a number, a warning or a rule, and each how-to hint retires once its action is first done.
22. Three classmates who have never used Python each get from a CSV to a locked model and its result in under 15 minutes without help (a manual check, recorded in the PR).
23. Owen approved the wireframes before UI code was written, and the `impeccable` audit reports no critical or high-severity issue.
24. Cluster-robust SEs by a column the user picks match native statsmodels to a relative $10^{-8}$, and the MLR.2 card suggests them when the user says observations come in groups. Before the lock, the minimum detectable effect shows beside Lock and see result, 2.8 times its SE, with a reading.
25. `scripts/verify.sh` prints READY. It runs typechecks, lint, the TypeScript and Python unit tests, the engine fixtures against native statsmodels, and the end-to-end suite on the packaged app.
26. Before Phase 2 starts, 3 to 5 people from outside the project (for example a student writing a dissertation, a teaching assistant and an economist in industry) each take a question of their own through the packaged app while someone watches, and what they find is triaged into SPEC. The test asks above all whether hiding the result until the lock helps them or gets in the way.

### Phase 2: panel data, IV and Stata export (grilled and specified before it starts)

Brought forward before the agents (Owen, December 12, 2026), so economists can use Ceteris for the methods they use every day and hand others code they already run.

1. **Panel data:** declaring the unit and time columns, fixed and random effects, and the Hausman test, with their Check cards.
2. **IV and 2SLS:** the first-stage F, the overidentification test, and reasoning cards for relevance and exclusion.
3. **Stata do-file export** beside the Python script, reproducing every run. CI has no Stata, so Owen runs an exported do-file in Stata against the app's numbers before release.

### Phase 3: agents on the user's own key

1. The user can paste an Anthropic API key. It's stored only in the operating system's keychain, "forget key" removes it, it never appears in logs, project files or exports, and agent requests go only to `api.anthropic.com`.
2. A test asserts that every agent request matches the summary schema: names, descriptions and summary statistics only: no rows, minimums, maximums or categories with fewer than 10 rows.
3. The omitted-variable agent returns candidates, each with a guessed sign of $\beta_2$ and of $\operatorname{Cov}(x_1,x_2)$, a reason and a confidence level. The app works out the bias direction, labels everything as the agent's guess, and lets the user override it.
4. After the agent flags a variable, the app walks the ladder: already in the data, a proxy in the data, (fetchable, Phase 4), otherwise report the likely bias direction with the results and point to design fixes.
5. On the data-first track, the agent can suggest questions from variable names and descriptions. On any track, it pre-fills the Estimand fields from the typed question for the user to confirm.
6. For each likely missing code the health check lists, the agent says whether it more likely means "not recorded" or is a real category (for example "None" in an education column meaning no schooling), from the column's name and description and the value's share of rows, with its reason and within rule 1's summary. The user decides; only a Mark as missing block the user adds changes the data.
7. Users without a key get "Open in Claude", which copies a ready prompt (question, variables, summary statistics) to the clipboard.
8. No agent action changes the model or shows a number rule 5 hides. Adding a suggested variable is always the user's click.

### Phase 4: dataset agent

1. For a flagged variable, or a question-first project, the agent searches DBnomics and the World Bank and returns candidate series with their source links.
2. A merge requires the user to confirm the join keys, then shows the match rate and the unmatched rows before applying.
3. A question-only start gets dataset proposals.
4. No request goes to FRED.

### Later phases (to be grilled and specified when reached)

The long-term aim is one tool for research economists, industrial economists, competition economists and data analysts in tech. Each later workflow plugs into the same flow (4.4). Order agreed with Owen on December 12, 2026: shared foundations, then industrial, then competition.

1. **Deferred from Phase 1** (December 12 review): follow-ups that change the estimand (the median via LAD with its own standard errors, group differences via interactions, a split sample or a robust Chow test on the full set of interactions, a different outcome form, a subpopulation; each needs a per-estimand sample in the data model), WLS and feasible GLS, the Fill missing and Flag unusual blocks, Standardize, saving a project without its data, rerunning locked models when library versions change, a workflow interface that suggests the right workflow from the question or data once a second workflow exists, a Settings choice of how many significant figures results show (4 by default), and a holdout split: before a dataset's first look, a random share of its rows (say 30 percent) can be sealed, and leads found on the rest are tested once on the holdout, counting as planned (split-sample strategies, as in Anderson and Magruder, and Fafchamps and Labonne), at the cost of power on each part.
2. **Shared foundations:** joining two datasets on a key (with checks for unmatched rows and duplicated keys), regression tables exported as LaTeX and Word, coefficient plots, a specification curve in Robustness (every reasonable specification's estimate in one chart), and a multiple-testing correction (Holm, false discovery rate) when many outcomes are tested.
3. **Difference-in-differences and event studies**, with a pre-trends plot and placebo dates. Used by every audience: policy evaluation, product launches, and before-and-after damages.
4. **Industrial organization:** demand estimation (logit and nested logit first), using Phase 2's IV because prices are set by firms and so are endogenous in demand equations, then production functions.
5. **Competition workflows:** cartel overcharge and damages (before-during-after dummy regressions, yardstick and difference-in-differences comparisons), pass-through regressions, market definition (hypothetical monopolist test and critical loss), and diversion ratios with upward pricing pressure. Diversion ratios and merger effects reuse the demand models from the industrial organization step.
6. **A/B test workflow (tech):** power and minimum detectable effect before the test, a balance table, a sample ratio mismatch check, CUPED variance reduction, multiple metrics with corrections, and a warning against stopping early because a result looked good.
7. **Regression discontinuity.**
8. **Binary outcomes and time series:** linear probability model, logit and probit; serial correlation tests, Newey-West SEs, forecasting with a prediction purpose judged by out-of-sample fit.
9. **Replication package export** following the social science data editors' README template.
10. **Causal diagram builder:** the user draws their assumed causal diagram and the app derives which controls are needed and flags mediators and colliders.
11. **Agent autopilot** (Owen, December 12): an agent that does what a careful econometrician would, from question to locked model, under the user's own rules. It proposes the model from the question and economic reasoning, with a reason for each choice, before any result. The bridge withholds the hidden result from it until the model is locked (rule 5), while it runs and acts on the diagnostics as the user would on Check. Every model it tries is kept and disclosed, and the report says the model was specified by the agent and approved by the user, with the usual label (5.10). It selects variables from the data only with methods whose inference accounts for the selection, such as post-double-selection lasso (Belloni, Chernozhukov and Hansen 2014) or double machine learning, which needs a carve-out in rule 4; it never searches specifications for significance or fit. The user approves each decision and can override it, since a named economist answers for the specification. It runs as a tool-using loop that calls the local engine, so data still never leaves the device (rule 1). It needs Phases 3 and 4 and the causal diagram builder.
12. **Method-recommending agent** (Owen, December 12; out of scope for the foreseeable future): an agent that proposes newer or better-suited econometric techniques for the user's setting (for example a staggered-adoption DiD estimator in place of two-way fixed effects), justified by the design before any result and never by which answer a method gives (rules 4 and 5). It needs the method library and the autopilot's guardrails.
12. **Other:** a web demo with sample datasets only; integrations, starting with exporting an analysis to Notion (the user's own Notion connection, as applyr does, or a small server, decided then); a local model through Ollama.

## 12. Open items

1. Drag-and-drop motion in Model (Owen, December 12): settled with Owen before the UI build. Until then a dragged term lifts flat, with no tilt (5.5).

Decided later, with no commitment now:

- **Name and branding:** trademarks, domains and handles. `ceteris.com`, `.io`, `.app` and `.dev` are taken, and Ceteris AG, a Berlin data-analytics consultancy, uses the name. "Ceteris Lab" ([econometrics.safavim.com](http://econometrics.safavim.com)) is a 2026 econometrics learning site with an "Ask Ceteris AI" assistant, in the same field.
- **Signing:** builds carry no Apple or Microsoft certificate. CI ad-hoc signs the macOS app, which macOS still makes users approve in System Settings and which can't install updates itself (P0.5 records the exact steps); Windows shows a SmartScreen warning. macOS signing needs the Apple Developer Program (\$99 a year). Microsoft's Artifact Signing takes individuals only in the US and Canada, so Windows signing would need a paid certificate.
