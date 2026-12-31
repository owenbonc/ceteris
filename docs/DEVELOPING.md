# Building Ceteris from source

This page is for people who want to run or change the code. What the app does is in the [README](../README.md); what it must do is in [`SPEC.md`](../SPEC.md); the conventions for working in the repository are in [`AGENTS.md`](../AGENTS.md).

## Build the app to use it

You need git, Node.js 24.2 or later, and pnpm 9.15.9 (`corepack enable` provides it). From the folder that should hold the code:

```bash
git clone --depth 1 https://github.com/owenbonc/ceteris.git && cd ceteris
pnpm install && pnpm build
pnpm --filter @ceteris/desktop run package
```

The app is then in `apps/desktop/release/`:

| System | What to do with it |
| --- | --- |
| macOS | Move `mac-arm64/Ceteris.app` (`mac/Ceteris.app` on an Intel Mac) to Applications. |
| Windows | Run `win-unpacked/Ceteris.exe`, and keep that whole folder together. |
| Linux | Run `linux-unpacked/ceteris`, and keep that whole folder together. |

These steps have been tried on an Apple silicon Mac only. On Windows, pnpm must run the repository's scripts with Git's bash, so set it first: `pnpm config set script-shell "C:\Program Files\Git\bin\bash.exe"`.

To update, run `git pull` and the last two commands again. Until the first release, a new build may refuse a project an older one saved, so keep your data files.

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
pnpm dist                     # installers for this platform
pnpm test                     # TypeScript tests (vitest); run pnpm build first
(cd engine && uv run pytest)  # Python engine tests against native statsmodels
scripts/verify.sh             # every check; prints READY when all pass
```

First run: `pnpm dev` and `pnpm build` both start with `packages/engine-bridge/scripts/fetch-pyodide.mjs`. It copies Pyodide's core from the `pyodide` npm package and downloads the wheels pandas, statsmodels and python-calamine need from the jsDelivr CDN into `packages/engine-bridge/public/pyodide/`, checking each against the sha256 in `pyodide-lock.json`. Downloads are cached in `~/.cache/ceteris/pyodide-<version>` (set `CETERIS_PYODIDE_CACHE` to move it), so later runs work offline. `pnpm test` needs a build first, because the bridge's tests load Pyodide and the Help tests read the built notices.

`scripts/verify.sh` runs, in order: typecheck, lint, the engine's pytest and ruff checks, the build, the TypeScript tests, the end-to-end suite on the packaged app, and a scan of the git history for secrets. Given part names (`scripts/verify.sh typecheck lint`), it runs only those, which is how CI splits the parts across parallel jobs.

The `test` step queues behind other `verify.sh test` runs on the machine. End-to-end tests have their own queue. The OS releases each lock when its last holder exits, even after a hard kill.

## Repository layout

| Path | What it holds |
| --- | --- |
| `apps/desktop/` | Electron: main process (files, keychain, network, updates), preload, packaging |
| `apps/desktop/renderer/` | React, TypeScript and Vite UI (a thin adapter over the engine) |
| `apps/desktop/e2e/` | Playwright against the packaged app |
| `packages/contracts/` | zod schemas and types: engine messages and the project model |
| `packages/project/` | Domain logic over the project model and its log |
| `packages/engine-bridge/` | Web Worker, bundled Pyodide boot, typed request and response client |
| `engine/` | Python package `ceteris_engine`: reading, cleaning, summaries, terms, estimation, diagnostics, export |
| `engine/tests/` | pytest, against published values and native statsmodels |
| `scripts/verify.sh` | The full verification suite |

## How it is built

All statistics live in the Python engine (pandas and statsmodels), which the app runs in Pyodide and the tests run natively on the same library versions. Every statistic is checked against a published value or native statsmodels on a fixture, using synthetic data or public textbook data from the `wooldridge` package. The interface is a thin layer over the engine and computes no statistic itself.

## Third-party notices

`pnpm build` writes `THIRD-PARTY-NOTICES.txt` into `apps/desktop/out/web/`, listing every third-party component that ships in the app with its licence text (`apps/desktop/scripts/notices.mjs`). The packaged app carries the same file. In the app, Help (in Settings) shows them under Licences and Third-party notices.
