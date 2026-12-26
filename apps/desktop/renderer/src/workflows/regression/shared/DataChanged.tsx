import type { Dataset, Project, Run } from '@ceteris/contracts';
import { changedSince, followsUnit } from '@ceteris/project';
import { actions } from '../../../state';
import { Button } from '../../../ui/buttons';
import { CardNote } from './CardNote';

/** Check's and Result's line when the data changed since the run they show (5.5, 5.7), with the way to estimate on Model. */
export function DataChanged({ project, dataset, run }: { project: Project; dataset: Dataset; run: Run }) {
  if (!changedSince(project, dataset, run, run.spec).data && !followsUnit(project, dataset, run)) return null;
  const number = project.runs.filter((r) => r.threadId === run.threadId).indexOf(run) + 1;
  return (
    <CardNote
      actions={
        <Button
          variant="quiet"
          onClick={() => {
            actions.navigate({ screen: 'estimand', threadId: run.threadId, step: 'model' });
          }}
        >
          Estimate on Model
        </Button>
      }
    >
      Data changed since Run {number}. Showing Run {number}.
    </CardNote>
  );
}
