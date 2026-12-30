# Product

<!-- impeccable:product-schema 1 -->

Every fact here comes from `SPEC.md` (§1, §2, §3, §10), which Owen confirmed; nothing was added beyond it. `SPEC.md` wins wherever the two differ.

## Platform

web

A desktop app built on Electron for macOS and Windows. The interface is a web renderer inside the app window, and works fully offline.

## Users

- **Primary:** economists and analysts in industry (tech, consulting, competition and policy work), where decisions ride on an estimate, many users weren't trained as econometricians, and data must stay on the device.
- **Also:** economics students. The Detailed explanations teach each step and assume one econometrics course. Owen, a bachelor's student, uses it on his own coursework, so Phase 1 serves the student first, with industry-grade defaults.
- **Situation:** one person at a laptop, working through one investigation from a dataset or a research question to a diagnosed, defensible estimate, often over several sessions. Owen's reference screen is a 14-inch MacBook Pro in full screen (1512 by 945 points). The smallest supported window is 1280 by 800.

## Product Purpose

Ceteris is an all-in-one tool for applied econometrics. It follows the order an applied econometrician works in: prepare the data, specify a model that fits the question, check it, and only then test hypotheses. It shows each decision only when the user reaches it. Phase 1 covers OLS regression on cross-section data. It has worked when a user who has never used Python gets from a CSV to a locked model and its result in under 15 minutes without help, and the report shows exactly what was tried.

## Positioning

- **Specify first, look second.** The result on the effect of interest stays hidden until the user locks the model, and the report says whether the model was settled before the first look.
- **Assumptions come first.** Every assumption has a card saying whether it was checked, what the check found and what breaks if it fails. Untestable assumptions get guided reasoning, never a fake pass.
- **The user stays in charge.** The app explains, tests and suggests. It never picks or changes the model unasked.
- **It hands you the code.** Every project exports as a runnable Python script.

## Operating Context

Projects hold datasets (Data, Clean, Summary) and estimands (the Estimand page, then Model, Check, Result, Robustness, Report), listed in a chat-app-style sidebar with groups. The main area is a workbench for the current step (data grid, equation builder, results tables, assumption cards), never a chat. Users check numbers against Stata, the Wooldridge textbook and published work, so values must match them.

## Capabilities and Constraints

- Data never leaves the device. Phase 1 makes no network request except the update check, and the content security policy blocks every other origin.
- Ten non-negotiable rules (SPEC §3) override convenience everywhere: the look on purpose (rule 5), robust SEs by default (rule 10), untestable never shows as passed (rule 7), and every run kept (rule 6).
- Explanations switch: Concise (the default) or Detailed. Neither hides a number, a warning, a rule's effect or an info link.
- Numbers follow Stata's format: fixed decimals per column so decimal points line up, p values below 0.001 as "< 0.001", and counts as whole numbers. Every card that reports numbers expands to 8 significant digits.
- The terms are the SPEC's: project, group, dataset, estimand, run, model, look, lock, Concise, Detailed.

## Brand Commitments

- The name comes from *ceteris paribus* ("all else equal").
- Owen's "Aurora Blend" reference (`docs/design/aurora-blend.jpg`) is binding: white surfaces, deep plum text, and the aurora (pink `#FFE3E8`, lavender `#E7D6FF`, periwinkle `#C6CFFF`, blue `#8EB7FF`) as sparing accents only, never as text.
- Typefaces: Google Sans Flex for the interface and Google Sans Code for the exported script, both bundled with the app.
- The approved wireframes (`docs/design/wireframes.html`, artifact version `1797131131-b7e3`, revision 12) settle every step's layout and order.
- A personal, open-source passion project. Branding, signing and any public launch are undecided.

## Evidence on Hand

- Sample datasets from the `wooldridge` package: WAGE1, WAGE2, GPA1, HPRICE1, CEOSAL1, 401KSUBS, WAGEPAN, CRIME4, MROZ and CARD.
- The approved wireframes and the Aurora Blend reference in `docs/design/`.
- No testimonials, users or metrics exist yet. Never invent any.

## Product Principles

1. Show it when it's needed: a control appears only at the step that needs it, once it can be used.
2. Words before numbers: every result leads with its reading, then the figures.
3. Built for people: follow the conventions people know (Escape closes, Enter confirms, the primary action at the bottom right), not new ones.
4. Nothing is blocked: the app records and labels choices rather than forbidding them.
5. Teaching text lives in one place and shows only in Detailed.

## Accessibility & Inclusion

WCAG 2.1 AA. Every action is reachable by keyboard, every icon-only button has a tooltip and an accessible name, and motion respects reduced-motion settings.
