---
name: Ceteris
description: A white econometrics workbench where the aurora lights only what you are working on.
colors:
  plum-ink: "#4F3F63"
  plum-ink-soft: "#685B7C"
  hairline: "#E7E3EE"
  hairline-strong: "#DDD7E6"
  hairline-soft: "#F1EEF5"
  wash: "#F6F4F9"
  surface: "#FFFFFF"
  aurora-pink: "#FFE3E8"
  aurora-lavender: "#E7D6FF"
  aurora-periwinkle: "#C6CFFF"
  aurora-blue: "#8EB7FF"
  action-blue: "#2F56B0"
  status-fine: "#256B55"
  status-violated: "#A52C48"
  status-untestable: "#946000"
  status-reasoned: "#3F4AA8"
  status-unchecked: "#857C93"
  chart-mark: "#5B6BD0"
  skeleton: "#EEEAF3"
typography:
  display:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.3
  title:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.3
  composer:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.41
  reading:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.4
  body:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0.06em"
  figures:
    fontFamily: "Google Sans Flex Variable, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "tnum"
  code:
    fontFamily: "Google Sans Code Variable, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  small: "6px"
  chip: "8px"
  control: "10px"
  card: "16px"
  dialog: "20px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "24px"
  "6": "32px"
components:
  button-primary:
    backgroundColor: "linear-gradient(115deg, {colors.aurora-periwinkle}, {colors.aurora-blue})"
    textColor: "{colors.plum-ink}"
    rounded: "{rounded.control}"
    padding: "7px 14px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.plum-ink}"
    rounded: "{rounded.control}"
    padding: "7px 12px"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.plum-ink}"
    rounded: "{rounded.control}"
    size: "32px"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.plum-ink}"
    rounded: "{rounded.chip}"
    padding: "3px 9px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "16px 18px"
  nav-row-selected:
    backgroundColor: "linear-gradient(115deg, {colors.aurora-pink} 40%, 78%, #EAD8FB)"
    textColor: "{colors.plum-ink}"
    rounded: "{rounded.control}"
---

# Design System: Ceteris

## Overview

**Creative North Star: "The lit workbench"**

Ceteris is a white workbench. Plum ink does the work and white space separates it. The aurora from Owen's "Aurora Blend" reference never paints a page. It lights only what the user is working on: the step they are in, the primary action and the start screen's glow. The variable of interest is marked by its name's rose-into-plum gradient instead (the No-Text Rule's exception). Each lit element shows one stretched slice of the aurora gradient, never the full pink-to-blue sweep. Pink into lavender marks where you are. Periwinkle into blue marks what you do next.

Everything else follows software people already know. The sidebar works like a chat app's, menus and dialogs behave like the operating system's, and the primary action sits at the bottom right. The app is an Operate surface: familiar patterns win, precision is the ambition, and motion only ever reports a change of state.

**Key Characteristics:**
- White surfaces, a hairline border on cards, never a nested card.
- Plum text in two weights of ink. Colour is never used for text except the action blue and the status colours.
- The aurora slice is used for selection and primary action only.
- Icons drawn in one 1.75 stroke on a 24 grid; a text label only when it carries information.
- Tabular figures for every number, and never for prose.

## Colors

A restrained palette: one plum ink, one hairline, white, and the aurora used only as light.

### Ink and surfaces
- **Plum ink** (#4F3F63): all body text, headings and icons. 9.44:1 on white.
- **Soft plum ink** (#685B7C): secondary text, labels, captions and section headings. 6.22:1 on white, 5.16:1 on pink, 4.58:1 on lavender. The wireframes' #6F6283 is darkened here so secondary text stays above 4.5:1 on the selected step's slice too.
- **Surface** (#FFFFFF): every card, panel, sidebar and dialog.
- **Wash** (#F6F4F9): the quiet fill of a ghost placeholder and a pressed row. Plum ink is 8.65:1 on it.
- **Hairline** (#E7E3EE): card borders and dividers. **Hairline strong** (#DDD7E6): the composer's outline on the glow. **Hairline soft** (#F1EEF5, `--line-soft`): the rules between a table's rows. Both are decorative edges. Each control is identified by its label, never by its border alone.

### The aurora (fills only)
- **Pink** (#FFE3E8), **Lavender** (#E7D6FF), **Periwinkle** (#C6CFFF), **Blue** (#8EB7FF). On white they reach only 1.21:1 to 2.03:1, so they never carry text or a boundary that matters.
- **Selected slice:** the light end of the gradient: light pink across most of the element, turning toward lavender only in its last part and ending short of full lavender at #EAD8FB (`linear-gradient(115deg, pink 40%, 78%, #EAD8FB)`; Owen, December 13). Used on the selected sidebar row. Plum ink is at least 7.06:1 on it, and soft plum ink 4.65:1.
- **Primary slice:** the deepest section, periwinkle into blue. Used on primary buttons. Plum ink is 6.19:1 on periwinkle and 4.66:1 on blue.
- **Glow:** two soft radial blooms, pink and lavender, behind the start screen only.

### Action and status
- **Action blue** (#2F56B0): links, info links and the focus ring. 6.82:1 on white, 6.24:1 on the wash.
- **Looks fine** (#256B55, 6.34:1), **Violated** (#A52C48, 6.88:1), **Can't be tested** (#946000, 5.34:1; the wireframes' #A66A00 reached only 4.48:1), **Reasoned through** (#3F4AA8, 7.62:1): each colours its own status symbol only, with no tinted chip.
- **Not checked** (#857C93, 3.96:1): the dashed ring, and the border of inputs, both non-text edges above 3:1.

### Charts
Marks that fill (bars, areas, bands) take a gradient from the primary button's blue to the selected step's lavender, with an edge in **Chart mark** (#5B6BD0, 4.71:1) so every mark keeps 3:1 against white. Lines and points use Chart mark or darker aurora steps. Never a flat block of blue.

**Diagrams** (the reasoning cards' pictures) are inline SVG drawn at one unit to one pixel, 340 wide: their width and height equal their viewBox, centred, shrinking only where the panel is narrower. Their labels stay on the type scale (11px for notes, 13px for node names, never above the card title), and lines use ink and soft ink, never a status colour. A name past 14 characters is cut to 13 and an ellipsis (past 11, to 10, where three nodes stand side by side, as the instruments' picture has them), with the full name in the SVG's `<title>` tooltip.

### Named Rules
**The Light Rule.** The aurora marks only where the user is and what they do next. If a lit element is neither, remove the light.
**The No-Text Rule.** No aurora hue is ever text or an essential edge. One named exception sets text in a gradient, and it is not the aurora: the variable of interest's name, wherever it marks the variable of interest (the equation, results tables, Check, Compare, Robustness and the Report), runs rose into plum (`--focus-from` #B0327C, 5.84:1 on white, into `--focus-to` #6B3FA0, 7.38:1) as gradient text at regular weight, on white only, never on a slice (Owen, December 13). Its row takes no fill and its numbers stay in plum ink. Under forced colours the name falls back to `CanvasText`.

## Typography

**Interface font:** Google Sans Flex (variable, weights 400 to 600), bundled from `@fontsource-variable/google-sans-flex` under the SIL Open Font Licence 1.1, with `system-ui` as the fallback.
**Code font:** Google Sans Code (variable), bundled from `@fontsource-variable/google-sans-code`, for the exported script and code views only. It is never used as a "technical" costume.

One family carries the whole interface on a tight scale (about 1.15 per step), set in `tokens.css` as `--text-xs` 11, `--text-sm` 12, `--text-md` 13, `--text-lg` 14, `--text-composer` 16, `--text-title` 17, `--text-headline` 18 and `--text-display` 28px; no rule sets a size outside it. The scale sits one step below a typical desktop app's (Owen, December 13), and a size changes only through its token, never per component. Every number uses tabular figures (`.tn`, or a table's numeric cell), and prose never does: tabular figures widen this font's spaces and punctuation, so a table of sentences stays proportional. Headings balance their lines (`text-wrap: balance`).

### Hierarchy
- **Display** (500, 28px, 1.2, -0.01em): the start screen's question only.
- **Headline** (600, 18px, 1.3): dialog titles and Result's headline.
- **Title** (600, 17px, 1.3): the step's name in the top bar and the side peek's title.
- **Body** (400, 13px, 1.5): the default for text, tables and controls. Prose stays within 65 to 75 characters.
- **Reading** (500, 14px, 1.4): the plain-English reading that leads a result.
- **Small** (400, 12px, 1.45): captions, breadcrumbs, menu descriptions and notes.
- **Label** (600, 11px, 0.06em, uppercase): sidebar section headings (Groups, Projects, Help) only. Field labels use the same size and weight without uppercase.

## Layout

- **Window:** the sidebar (220 to 420px, 272px to start) or the collapsed rail (64px) on the left, and the main area on the right. The main area is a top bar (56px; navigation and the Explanations coin only), the step's body (24px padding) and, on steps with a decision, the decision bar pinned to the bottom (at least 68px; primary action at the right, going back on a decision on its left; a bar with nothing in it isn't shown).
- **Fit:** at 1512 by 945 every step fits with no page scroll; long content (the data grid, long tables, the report) scrolls inside its own card. Down to 1280 by 800 the body may scroll while the top bar and decision bar stay pinned.
- **Spacing rhythm:** 4, 8, 12, 16, 24 and 32px, as `--space-1` to `--space-6`. Control paddings between the steps (7, 9, 10, 14 and 18px) are optical, set so text sits centred in a 32 to 36px control, and stay in their component's rule. Cards sit 16px apart; a card's content has 16px by 18px padding; card headers are at least 48px tall. More space above a heading than below it.
- **Detailed:** a step's introduction runs across its full width, above its cards, with no heading of its own. The rest is one margin of notes (248px) at the right of the body. The workbench keeps its layout beside it. Where the main area is under 1000px wide the notes go under the body, in columns, at most 30 percent of its height, and scroll inside themselves.
- **Overlays:** the side peek is half the window wide (at least 600px), from the right, over a step blurred by 2.5px. The expanded card and dialogs are centred over a step blurred by 7px and dimmed with plum at 20 percent.

## Elevation & Depth

Flat by default. Cards are separated by a hairline and white space, never by a shadow. Shadows appear only on things that float above the page, all tinted with plum and offset downward.

**Shadow Vocabulary**
- **Composer** (`0 1px 2px rgba(79,63,99,.05), 0 8px 24px -8px rgba(79,63,99,.14)`): the start screen's only box, so it sits lightly on the glow.
- **Popover** (`0 14px 34px -12px rgba(79,63,99,.18)`): menus, tooltips and the lifted project while it is dragged.
- **Dialog** (`0 30px 60px -20px rgba(79,63,99,.5)`): dialogs and the expanded card.
- **Peek** (`-30px 0 60px -34px rgba(79,63,99,.5)`): the side peek's left edge.

## Shapes

Corners are concentric and never go below half their container's radius: cards at 16px hold controls at 10px and chips at 8px, and dialogs at 20px hold controls at 10px. Icons drawn at 15px take a 2.1 stroke, so their line matches the 18px icons' 1.75. Small icon buttons are 32px (24px for row pluses and dots) and carry an invisible hit slop of 6px around them. Round things are only the Explanations coin, the rail's action circles, the brand mark and the start screen's group picker and Import project.

## Components

### Buttons
- **Primary:** the primary slice with plum text (600). One per view, at the bottom right of its card or decision bar. Hover saturates the gradient slightly; press scales to 0.97.
- **Secondary:** white with a hairline border, plum text (500). Hover darkens the border to soft plum ink.
- **Icon button:** 32px, transparent; hover fills with plum at 8 percent. Always a tooltip and an accessible name. A text label appears only when it carries information an icon can't ("Lock and see result", a count).
- **Focus:** a 2px action-blue outline 2px outside every focusable element.
- **Disabled:** a control that can't be used yet is not drawn; it appears once it can be used (Show it when it's needed). The step's own way on is the exception: Estimate and Next: Model are always drawn, off while something is missing. One that stays in place while it is off (those two, Robustness's Add row before the result shows, Clean's Add block before its settings are filled) is at 55 percent opacity, keeps its focus and says why in its tooltip: `Button`'s `off`. One busy for a moment, such as Start while the file is read, looks the same, and it or a line beside it says what is happening.

### Chips
White, hairline border, 8px corners, 12px text. A chip that is a choice shows a soft plum border when on. Extra-small chips have 11px text and 6px corners.

### Key caps
`.kbd`, everywhere a key is named (Search's ⌘K, the palette's footer, Help's Keyboard list): flat, a 1px Not-checked (#857C93) outline all round, 6px corners, 11px text, no shadow, gradient or heavier bottom edge (Owen, December 14).

### Cards
White, hairline border, 16px corners, no shadow, never nested. A header row (title at 600, end actions) sits above a hairline divider; dividers and space separate the content. Every card that reports numbers carries the expand button in its header.

### Sidebar rows
8px by 7px padding, 10px corners. Hover fills with plum at 7 percent. The selected row takes the selected slice and weight 600, so where you are never rests on the slice's 1.21:1 tint alone. A folding row's arrow sits right after its name; a dataset's or estimand's arrow is a button of its own that folds the entry and never navigates, with a 6px hit slop around it and soft plum turning to ink on hover. A row's three dots and its plus show only on hover or keyboard focus, fading in over 150ms while growing from 0.9 (out over 100ms; no growth under reduced motion). The row stays put; a group's count hides and the name's ellipsis moves in to leave the dots their slot. An estimand's row shows its question in up to two lines, then an ellipsis; an exploratory one's compass sits at the end of the question's first line; one that can be removed has its dots in the right-end column on that line, whose slot stays free at rest so the question never wraps anew on hover; with two or more datasets in the project, the dataset it uses follows on a line of its own in 11px soft plum, with no box (Owen, December 20).

**Resize handle** (Owen, December 14): the sidebar's right edge is a 6px handle centred on its border, with the column-resize pointer. Hovered or dragged it shows the strong hairline, and focused from the keyboard a 4px line in the action colour; the arrows move it 16px and a double-click puts it back to 272px.

**The list's lower edge:** the scrolling list fades out over its last 16px, so a row leaves softly above Settings instead of being sliced.

**New** is alone on its row (Owen, December 13): a 36px-tall row with a plus and "New"; on the start screen it takes the selected slice as its fill, like any current row. Import project lives on the start screen, in the File menu and on the rail; New group on the Groups heading's plus, the start screen's group picker and the sidebar's menu.

**The right-end column** (Owen, December 13): the fold button, Search's key, a heading's plus and a row's dots and plus are centred 20px from the sidebar's inner edge (`--slot-centre`), in 28px slots (`--slot`), so they line up down the sidebar; a group's dots sit one slot to the left of its plus.

**Search row** (Owen, December 13): directly under New, a sidebar row with the magnifier, "Search" and a quiet ⌘K (Ctrl K on Windows) key cap in the right-end column in soft plum on a hairline, shown only while the row is hovered or has keyboard focus (it fades in over 150ms and out over 100ms). It is never shown as selected: the palette opens over the app and is not a page. The rail carries the same action as a circle.

**Space in the sidebar** (Owen, December 13): three steps, each measured from a row's edge to the next heading's words. Rows sit 2px apart; the two sections 24px (`--between-sections`, `--space-5`), so they read as separate; the top actions (New, Search) 32px above the first section (`--after-actions`, `--space-6`), so the actions read as their own block.

**Sections** (Owen, December 13): Groups and Projects are both always shown, Groups before any group exists. Either heading drags to swap them: its whole section, heading and rows, lifts as one block on the surface with the pop shadow, and once it passes the middle of the other section that one slides into the place it left over 130ms, letting go dropping the block there; Alt with the up or down arrow on a focused heading swaps them too, and from the keyboard or the menu they slide past each other over 150ms (instant under reduced motion). The order and the sort are kept beside the recent list.

**The sidebar's menu** (Owen, December 13): a right-click or Control-click on the sidebar, or Shift+F10 or the context-menu key, opens the menu surface at the pointer: New project, New group, a separator, Sort by (Recent, Name, Date created, the current one ticked), Move Groups below (or above) Projects, Collapse all, Expand all. On a group's or project's row, or an estimand's that can be removed, the same gesture opens that row's own menu, under its dots.

**Archive** sits beside Remove from the list in an unopened project's menu (archive icon, hint "Find it in Search, under Archived"). Search's Archived tab lists archived projects with a Restore button on each row (Shift+Enter from the keyboard, as its footer says).

**Unopened project rows:** no icon (Owen, December 14): the name starts 20px from the sidebar's edge, 42px inside a group, and runs to the first dataset's name, with "+N" for more, at the row's right end in 11px soft plum. On hover, on keyboard focus or while its menu is open, the dataset's name (or a closed group's count) steps aside and the row's dots take that room; at rest the name has it. The open project's row has no icon either.

### Search palette
A 680px dialog 14 percent down the window, 20px corners, the dialog shadow, over the light scrim (the side peek's: 7 percent plum, 2.5px blur). Laid out like the Claude desktop app's palette in Ceteris's light surfaces: a 16px search field with a close button; tabs All, Projects, Groups, Estimands, Data, Archived, the current one on the selected slice at 600; 44px result rows with the kind's icon, the name, and right-aligned in 12px soft plum when a project was last opened or which project an estimand or dataset belongs to; the highlighted row fills with plum at 7 percent and shows no key; a footer of key hints (Close Esc, Change type ← →, on Archived Restore ⇧↵, Open ↵). It keeps one height, 480px, at every window size: the field, tabs and footer stay put, only the results scroll, and a short list leaves space below it. Opened from the keyboard many times a day, it appears and goes at once, its scrim too: no fade or scale (Owen, December 20).

### Group picker and Import project
Under the composer, at its left, a quiet 32px pill (folder icon, the group's name or "No group", a chevron that turns over 180ms) like the Claude desktop app's "Project or folder" control; at its right, Import project as a quiet folder-and-words button. Both rest transparent in soft plum and take a 70 percent white face and plum ink on hover. The picker's menu is the menu surface: the groups with a tick on the current one, then New group (the pill turns into a 220px naming field) and No group once one is picked.

### Fields
- **Select** (`Select`): a compact picker, as the wireframes' "lwage ⌄": the chosen label at 500 and a small chevron in a 10px-cornered white control with a hairline border, 5px by 10px padding. Hover and open darken the border to soft plum; the chevron turns over 180ms. Its list is the menu surface with a tick on the current choice and an optional hint per option; arrow keys, typeahead, Enter and Escape behave as the operating system's. Its accessible name is its label, for when the words beside it say what it picks.
- **Text field** (`TextField`): the label above (11px, 600, soft plum, not uppercase), one line in a 10px-cornered field with a Not-checked (#857C93) border, an optional note below in small soft plum, and the error below in Violated red, which also turns the border red. The note and error are the field's description.
- **Choice group** (`ChoiceGroup`): a labelled row of choice chips, 8px apart, with radio semantics: the arrow keys move the choice, Tab leaves the set, and the chosen chip shows the soft plum border at 500.

### Tables
`Table`, `Th` and `Td`: text cells read left, wrap and align to the top; a numeric cell (`num`) sits at the right edge in tabular figures and never wraps. Headers are 11px at 600 in soft plum over a hairline; rows are divided by the soft hairline (#F1EEF5); the first column has no left padding, so it lines up with the card's text. In a side panel or an expanded card, a long table scrolls inside itself with its headings pinned, so the panel around it never scrolls as a whole.

### Panels
`Panel`: a card whose header ends in a chevron button (Hide or Show and its title, as tooltip and name) that folds it to its header, for the assumption cards, History and Robustness. The body's height eases out over 180ms (`--dur-fold`); under reduced motion it folds at once. Folded or open is remembered per screen while the project is open, and its header actions show only while it is open. 2SLS's first stage and reduced form are panels whose whole header is that button's target, with the F in the title so it reads while closed.

### Empty states and how-to hints
- **Empty state** (`EmptyState`): centred in the empty place, both ways and with no card of its own when it is all a step has, 32px by 24px padding: an optional 24px soft plum icon, a line at 600 saying what goes here, a small soft plum sentence if needed, and the one action that fills it.
- **How-to hint** (`Hint`, `useHintDone`): a small soft plum line ("Drag a variable in") where something is empty, shown until the user first does its action, in either explanation setting; the step calls `done()` when the action happens, and Settings › Show tips again brings every hint back. Screen readers skip the hint, because the control's own accessible name carries the instruction.

### Dragging a project into a group
The project lifts after 4px into a flat pill under the pointer: white, a hairline-strong border and the popover shadow, so it never reads as focused. Its slot closes as its neighbours slide together over 130ms (`--dur-slot`, ease-out). A group's whole block is the drop target, open or closed, empty or not: a 1.5px chart-mark (#5B6BD0) inset outline with a 6 percent blue fill, thinner and softer than the 2px focus ring. The drop lands at once.

### Model's equation and tray
- **The line** is one row whose text steps down from 18px (`--text-headline`) to 13px (`--text-md`) before any term folds into a group chip; chips and separators are sized in em so the whole line scales together.
- **Dragging a variable** lifts it flat; where it will land, its neighbours part around a dashed slot (1.5px action blue, 10px corners). The tray, as a drop target for a term dragged out, takes a 2px dashed action-blue outline inside its edge.
- **A term that stopped the estimate** takes an amber (#946000) border and an amber alert symbol after its name, matching the note at the card's top.
- **Search** is a 28px pill with a magnifier that opens into a box in place on a click, Tab or "/" (width over 200ms, `--ease-turn`), and closes once empty and left.
- **Step tokens** in `model.css`: `--tray-label` 118px (the section labels' column), `--tray-height` 210px (the tray before it scrolls), `--tray-search` 224px (the open search box).

### Notes inside a card
A card never holds a box. What the user should know about a card's content (the equation changed since the run shown, an engine's reason with its fixes) is a 13px line at the card's top over the soft hairline, its icon in action blue (amber for a stopped estimate), its actions at its end or, when there are fixes, wrapping under the words. A long variable name in an action shortens with an ellipsis and the full words in its tooltip.

### Brand mark
The approved app icon (`docs/design/app-icon.svg`, bundled) at 22px beside the name at the top of the sidebar.

### Status symbols
A symbol in its status colour, 20px with a 2 stroke: a ticked circle (looks fine), a triangle (violated), a question circle (can't be tested), a pen (reasoned through) and a dashed ring (not checked). The words are in the tooltip and accessible name, and a legend sits above Check's full list and in Help. The line of folded cards on Check pairs each symbol with its words, so it needs no legend.

### Rows that need the user
Check opens on them (SPEC 5.6): the status symbol, the card's name with one sentence of soft plum under it, and at the row's end what a press does ("Review", "Reason through") in the action blue before the chevron. The count above them is the group heading's size and weight, never a badge.

### Skeletons
Rounded bars in the shape of the content that is loading, shimmering left to right over 1.4s, and still under reduced motion.

### Signature component: the Explanations coin
A 32px round button at the right of every top bar that flips on its vertical axis between Concise (lines, white face) and Detailed (book, plum face) over 400ms. It is a transition, so a second press mid-flip turns it back.

## Motion

Motion reports a change of state and nothing else. Durations are tokens: `--dur-out` 100ms (exits and the hover plus fading out), `--dur-press` 120ms (press and tooltips), `--dur-hover` 150ms (hover, menus and the step cross-fade), `--dur-fold` 180ms (folds, the sidebar's collapse, the dragged project's slot), `--dur-panel` 200ms (scrims, turning chevrons), `--dur-dialog` 220ms, `--dur-expand` 240ms (a card growing into the expanded view), `--dur-drawer` 280ms (the side peek) and `--dur-flip` 400ms (the coin). Entrances ease out with `cubic-bezier(.23,1,.32,1)`; the side peek uses the drawer curve `cubic-bezier(.32,.72,0,1)`.

View transitions (`ui/transition.ts`) carry the bigger changes: moving between steps cross-fades the main area over 150ms; folding the sidebar to its rail and back morphs over 180ms; an expanded card grows out of its card over 240ms, sharing one `view-transition-name`. A new transition interrupts the one running. Folds in the sidebar grow open from nothing over 180ms and close at once. Everything is a transition, so it can be reversed mid-way. Under reduced motion, movement and scaling stop and only opacity and colour change.

## Do's and Don'ts

### Do:
- **Do** keep text plum (#4F3F63) or soft plum (#685B7C) on white.
- **Do** use one aurora slice per lit element, stretched so it shows a section, never the full sweep.
- **Do** give every icon-only button a tooltip and an accessible name.
- **Do** isolate a column name inside a sentence (`Name`, a `<bdi>`), so a right-to-left name keeps the words around it in order; cut a long name in a table or chip with `Cut`, in a sentence with `Name among`, and on a one-line row with `Line`, its whole text in a tooltip: one that begins like another beside it keeps the words that tell it apart, or wraps where those are long or where the name mixes writing directions. A picker's list wraps names too.
- **Do** put the primary action at the bottom right of its card or bar, with going back on a decision (Unlock, Fix in Model) on its left. **Don't** add a Back button: the sidebar moves between steps.
- **Do** show every number in tabular figures, right-aligned at fixed decimals per column so decimal points line up: 3 for estimates, SEs, limits and summary statistics (a whole-number column's minimum, quartiles and maximum on Summary show none and still end at the right edge, and years no comma); 2 for test statistics; 3 for p, with "< 0.001" below; 4 for R².

### Don't:
- **Don't** set aurora colours as text or as the only edge of a control.
- **Don't** nest cards or add borders inside a card; use dividers and space.
- **Don't** show an always-visible "New …" or "Add …" row in the sidebar; use the hover or focus plus.
- **Don't** animate keyboard-driven actions, or use `ease-in` or `transition: all`.
- **Don't** use a tinted chip behind a status symbol.
- **Don't** let a step throw when its dataset or thread is gone (no `find(...)!`): during a step transition the old route renders for about a frame against the new state, so it renders nothing instead.
