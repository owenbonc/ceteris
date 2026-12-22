// What History and Compare decide without the engine: which compared run nests which, or why none does (5.5).
import type { Project, Run, Thread } from '@ceteris/contracts';
import { ESTIMATORS, nests, unitOf, variableName } from '@ceteris/project';

/** Up to four runs side by side (5.10). */
export const MAX_COMPARED = 4;

export type Difference = { bigger: Run; smaller: Run } | { why: string };

/** The nested pair "Test the difference" runs on, the bigger run's sample, or why the two can't be compared with an F test. */
export function difference(a: Run, b: Run): Difference {
  if (nests(a.spec, b.spec)) return { bigger: b, smaller: a };
  if (nests(b.spec, a.spec)) return { bigger: a, smaller: b };
  if (a.spec.outcome !== b.spec.outcome) return { why: `The runs explain different outcomes (${a.spec.outcome} and ${b.spec.outcome}), so no F test compares them.` };
  const [one, other] = [a.spec.estimator.kind, b.spec.estimator.kind];
  if (one !== other) return { why: `The runs use different estimators (${ESTIMATORS[one]} and ${ESTIMATORS[other]}), so no F test compares them.` };
  const [unit, otherUnit] = [unitOf(a.spec), unitOf(b.spec)];
  if (unit !== null && otherUnit !== null && unit !== otherUnit) return { why: `The runs have different units (${unit} and ${otherUnit}), so no F test compares them.` };
  const rows = (run: Run) => JSON.stringify([...(run.spec.excludeRows ?? [])].sort((x, y) => x - y));
  if (rows(a) !== rows(b)) return { why: 'The runs leave out different rows, and an F test needs one sample.' };
  const terms = (run: Run) => JSON.stringify([...run.spec.regressors].sort());
  if (terms(a) === terms(b)) return { why: 'The runs have the same terms: only the SE type differs, so there is no difference to test.' };
  return { why: 'Neither run has every term of the other: an F test compares a model with one it contains.' };
}

/** The variable of interest's name in the run's own frame, from its snapshots, or null when they don't name one. */
export function focusName(project: Project, thread: Thread, run: Run): string | null {
  const { focus } = thread.estimand;
  return focus && variableName(focus, project.pipelines[run.pipelineHash] ?? [], project.recipes[run.recipeHash] ?? []);
}
