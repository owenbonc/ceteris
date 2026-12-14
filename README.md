<img src="docs/design/app-icon.png" alt="Ceteris app icon" width="96">

# Ceteris

Ceteris is a free desktop app for applied econometrics. It takes you from a dataset or a research question to a checked, defensible regression estimate, in the order an applied econometrician works: prepare the data, specify a model that fits the question, check it, and only then look at the result. It is for economics students and for economists and analysts who need an estimate they can defend, including people who reason well about economics but don't code. It explains, tests and suggests, but it never picks the model for you. The name comes from *ceteris paribus* ("all else equal").

## What it does

A project holds datasets and estimands. An estimand is the quantity you set out to estimate: the coefficient on your variable of interest, for a given outcome.

Each dataset has three steps:

- **Data:** load a CSV, XLSX or Stata `.dta` file from your device, or a bundled sample dataset.
- **Clean:** a data health check lists missing values, likely missing codes, duplicate rows and constant columns. Each fix is a block you can turn off, move or delete, and the original data never changes.
- **Summary:** summary statistics per column.

Each estimand has its own page and steps:

- **Question:** write the question, pick the dataset, the outcome, the variable of interest, the reading and the expected sign.
- **Model:** build the equation by dragging variables in or with the keyboard, and build new terms (logs, powers, dummies, interactions) as recipes.
- **Check:** one card per Wooldridge assumption, each with a status, its tests and a plain-English reading. Assumptions the data can't test get guided reasoning instead of a fake test.
- **Result:** the locked model's full result, with robust standard errors, confidence intervals and hypothesis tests about the estimand.
- **Robustness:** other reasonable choices shown as rows under the main result, never replacing it, with a line saying how many keep its sign and significance.
- **Report:** says whether the reported model was pre-specified or chosen after looking, lists every model tried, and exports as HTML, a Python script or a replication package.

## Screenshots

These show Wooldridge Example 7.6 on the bundled WAGE1 sample: the effect of education on wages.

![Model step: the equation lwage = educ + exper + ... with the results table, where educ's estimate reads "shows at the lock"](docs/readme/model-equation-and-hidden-result.png)

Model: the equation is built from the variable tray, and educ's estimate stays hidden until the lock while its standard error shows.

![Check step: assumption cards MLR.1 to MLR.6 and influential points, each with a status, and Lock and see result at the bottom right](docs/readme/check-assumption-cards.png)

Check: one card per assumption with its status, and the smallest effect the model could detect beside Lock and see result.

![Result step: the locked model's headline reading for educ, marked Pre-specified, with hypothesis tests and the full table](docs/readme/result-after-lock.png)

Result: after the lock, the reading for educ, the expected and found sign, and the Pre-specified label.

![Robustness step: the locked main result above rows for other standard errors and samples, with a line saying it holds in 6 of 6 alternatives](docs/readme/robustness-table.png)

Robustness: other reasonable choices sit under the locked result and never replace it.

## Principles

- **Your data never leaves your device.** No request sends dataset rows anywhere. The app works offline once installed.
- **Look on purpose.** The result on your variable of interest stays hidden until you lock the model with Lock and see result. Before that you see diagnostics, every other term, and the model's precision. You can always unlock, change the model and lock again, and the report says whether the model was settled before the first look.
- **Every run is logged.** The history records every model you estimated and when each was first looked at, and the report and export include all of them.
- **The model never changes silently.** Alternatives appear as robustness rows or as a separate estimand. The main result stays as you locked it.
- **No deleting data to improve fit, and no data mining.** An observation's influence is shown by comparing estimates with and without it, never by deleting it from the main model. Nothing scans the data for relationships or searches specifications for significance.
- **Robust standard errors by default.** HC1, the same as Stata's `, robust`. Below 250 observations an HC3 column is added beside every unclustered model, and the conclusion follows HC3.
- **One file per project.** A project is a `.ctrs` file: a zip archive holding the data exactly as loaded, every change as a recipe, an append-only log, the results, and an `analysis.py` that reproduces every run outside the app.

## Status

Phase 1 (guided OLS on cross-section data, no agents) is in development on the `phase-1` branch. The `main` branch holds the spec and the project setup until Phase 1 merges; the commands and folders below describe `phase-1`. There is no release or installer yet. When there is one, it will be a download for macOS and Windows from this repository's GitHub Releases.

Later phases, as named in [`SPEC.md`](SPEC.md) section 11:

- Phase 2: panel data, IV and Stata export
- Phase 3: agents on the user's own key
- Phase 4: dataset agent
- Later phases, to be specified when reached: deferred from Phase 1; shared foundations; difference-in-differences and event studies; industrial organization; competition workflows; A/B test workflow (tech); regression discontinuity; binary outcomes and time series; replication package export; causal diagram builder; agent autopilot; method-recommending agent; other (a web demo, integrations, a local model).

## Run from source

Prerequisites:

- Node.js 24.2 or later (`engines` in `package.json`).
- pnpm 9.15.9 (`packageManager` in `package.json`; `corepack enable` provides it).
- [uv](https://docs.astral.sh/uv/) for the Python engine. `engine/pyproject.toml` pins Python 3.14.2 and the library versions Pyodide ships.

Commands, from the repository root:

```bash
pnpm install                  # also downloads Electron's binary (its postinstall)
pnpm dev                      # the Electron app, with the engine in a worker
pnpm build                    # builds the app and writes the third-party notices
pnpm test                     # TypeScript tests (vitest); run pnpm build first
(cd engine && uv run pytest)  # Python engine tests against native statsmodels
scripts/verify.sh             # every check; prints READY when all pass
```

First run: `pnpm dev` and `pnpm build` both start with `packages/engine-bridge/scripts/fetch-pyodide.mjs`. It copies Pyodide's core from the `pyodide` npm package and downloads the wheels pandas, statsmodels and python-calamine need from the jsDelivr CDN into `packages/engine-bridge/public/pyodide/`, checking each against the sha256 in `pyodide-lock.json`. Downloads are cached in `~/.cache/ceteris/pyodide-<version>` (set `CETERIS_PYODIDE_CACHE` to move it), so later runs work offline. `pnpm test` needs a build first, because the bridge's tests load Pyodide and the Help tests read the built notices.

`scripts/verify.sh` runs, in order: typecheck, lint, the engine's pytest and ruff checks, the build, the TypeScript tests, the end-to-end suite on the packaged app, and a scan of the git history for secrets.

## Repository layout

| Path | What it holds |
| --- | --- |
| `apps/desktop/` | Electron: main process (files, keychain, network, updates), preload, packaging |
| `apps/desktop/renderer/` | React, TypeScript and Vite UI (a thin adapter over the engine) |
| `packages/contracts/` | zod schemas and types: engine messages and the project model |
| `packages/project/` | Domain logic over the project model and its log |
| `packages/engine-bridge/` | Web Worker, bundled Pyodide boot, typed request and response client |
| `engine/` | Python package `ceteris_engine`: reading, cleaning, summaries, terms, estimation, diagnostics, export |
| `engine/tests/` | pytest, against published values and native statsmodels |
| `scripts/verify.sh` | The definition of done |

## How it is built

[`SPEC.md`](SPEC.md) is the source of truth for what the app does, and [`AGENTS.md`](AGENTS.md) holds the conventions for working in the repository. All statistics live in the Python engine (pandas and statsmodels), which the app runs in Pyodide and the tests run natively on the same library versions. Every statistic is checked against a published value or native statsmodels on a fixture, using synthetic data or public textbook data from the `wooldridge` package.

## Third-party notices

`pnpm build` writes `THIRD-PARTY-NOTICES.txt` into `apps/desktop/out/web/`, listing every third-party component that ships in the app with its licence text (`apps/desktop/scripts/notices.mjs`). The packaged app carries the same file. In the app, Help (in Settings) shows them under Licences and Third-party notices.

## Licence

MIT. See [`LICENSE`](LICENSE).
