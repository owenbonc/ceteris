---
version: 1
slug: "renderer-src-shell"
primary_target: "renderer/src/shell"
related_targets: ["renderer/src/ui"]
---

# Surface brief: the Ceteris shell (start screen, sidebar, step frame, Settings and Help)

- **Scope:** the app shell and the shared components every step uses. Steps E to H fill the step frames later.
- **Mode:** Operate.
- **Audience and job:** an applied economist or student moving between projects, groups and steps, and starting a new project.
- **Constraints:** SPEC §3, §4.1, §4.2, §5.12, §5.13, §10; the approved wireframes (revision 12); Owen's Aurora Blend reference. Fits 1512 by 945 with no page scroll; 1280 by 800 may scroll with the decision bar pinned.
- **Open decisions:** listed in the builder's report (recent-list stage icons and dataset chips, the drag's "New section" pill).

## Direction contract

- **THESIS:** A white workbench where the aurora lights only where you are and what you do next; it refuses the chat-app imitation in the main area and the dashboard of tinted tiles.
- **OWN-WORLD:** White surfaces with plum ink (#4F3F63), hairline cards at 16px corners, the pink-to-lavender slice on the selected row and variable of interest, the periwinkle-to-blue slice on primary buttons, one 1.75-stroke icon set, Google Sans Flex with tabular figures.
- **STORY:** The user sees their groups and projects in a familiar sidebar, starts a project from one composer, files projects by dragging, and moves through steps that each end at one decision at the bottom right.
- **FIRST VIEWPORT:** Start screen: sidebar at left (272px), the main area a white field with a pink and lavender glow; centred as one group, the 32px question, the one-line composer (paperclip, text, arrow) and, before the first project, the six sample chips.
- **FORM:** The approved wireframes' layout, position 1 of 1. seed: none (pinned) "Owen approved them on December 13, 2026 (artifact version `1797131131-b7e3`, revision 12)".
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
