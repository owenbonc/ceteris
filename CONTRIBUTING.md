# Contributing to Ceteris

Thank you for wanting to help. Ceteris is a desktop app for applied econometrics, and the most useful contributions come from people who use regressions for real work, whether or not they write code.

## Ways to help

- **Report a wrong number.** If a statistic in Ceteris disagrees with Stata, R, statsmodels or a textbook, that is the most valuable report there is. Use the "A number looks wrong" issue form, and give the model, the data (a bundled sample or public data) and the value you expected with its source.
- **Report a bug.** Something that crashes, hangs, misreads a file or says something untrue.
- **Suggest a method or a check.** An estimator, a test or an assumption card you would need before using Ceteris for your own work.
- **Improve the words.** The readings, the assumption cards and Help are written for people learning econometrics. If an explanation is wrong, vague or misleading, say so.
- **Write code.** See below.

Never attach a dataset that isn't yours to share. A bundled sample, public data or a small made-up file that shows the problem is what a report needs.

## Before you write code

[`SPEC.md`](SPEC.md) defines what the app does, and it is the source of truth. A change to behaviour goes into `SPEC.md` first and into code second, so for anything beyond a small fix, please open an issue and agree on the behaviour before you start. That saves you from building something that can't be merged.

Some rules don't bend (`SPEC.md` section 3). The ones a contributor meets most:

- **Data never leaves the device.** No request sends dataset rows anywhere.
- **The lock holds.** Nothing shows the result on the variable of interest before the model is locked, and no code path gets around that.
- **No test or agent chooses the model.** The app explains, tests and suggests.
- **All statistics live in the Python engine** (`engine/`), never in TypeScript.
- **Every statistic is tested** against a published value or against statsmodels run directly on the same data.
- **Test data is synthetic or public textbook data.** Never commit anyone's real dataset.

## Setting up

[Building Ceteris from source](docs/DEVELOPING.md) has the prerequisites, the commands and the repository layout. [`AGENTS.md`](AGENTS.md) has the conventions the code follows; they apply to people as much as to coding agents.

## Pull requests

- One theme per pull request, and the smallest change that fully does it.
- Update `SPEC.md` in the same pull request when behaviour changes.
- Add a test for any new logic. A new statistic needs its published or statsmodels value.
- Run typecheck, lint and the tests affected by your change before review. Exercise what you changed. CI runs the full suite on every PR.
- Say in the description what you changed, how you checked it, and what you did not check.

A maintainer reviews the change, fills in the `## Review` section of the description, and merges it once CI is green.

## Licence

Ceteris is released under the [MIT licence](LICENSE). By contributing, you agree that your contribution is released under it too.
