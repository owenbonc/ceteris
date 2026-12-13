// What Result and Robustness share: they show the estimand's locked model (thread.lockedRunId) and nothing else, say
// what they need when there is none (4.2), and end in the same bar.
import type { Dataset, ModelSpec, Project, Run, Thread } from '@ceteris/contracts';
import { variableName } from '@ceteris/project';
import type { ReactNode } from 'react';
import { actions } from '../../../state';
import { Button } from '../../../ui/buttons';
import { Card, DecisionBar, EmptyState, StepBody } from '../../../ui/card';
import { attempt } from '../../../ui/failure';
import { Icon } from '../../../ui/icons';
import { seChoiceLabel } from '../shared';
import './result.css';

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** The model's SE type as its chip names it. */
export const seOf = (spec: ModelSpec) => seChoiceLabel(spec.se === 'cluster' ? { se: 'cluster', clusterBy: spec.clusterBy } : { se: spec.se });

/** The run's own Clean pipeline and term recipes, from its snapshots. */
export const frameOf = (project: Project, dataset: Dataset, run: Run) => ({
  clean: project.pipelines[run.pipelineHash] ?? dataset.clean,
  recipes: project.recipes[run.recipeHash] ?? dataset.terms,
});

/** The variable of interest under its name in the run's frame. */
export function focusIn(project: Project, thread: Thread, dataset: Dataset, run: Run): string | null {
  const { clean, recipes } = frameOf(project, dataset, run);
  return thread.estimand.focus && variableName(thread.estimand.focus, clean, recipes);
}

/** Never locked, or unlocked since: the step says what it needs and shows no result of an unlocked model. */
export function NoLockedModel({ threadId }: { threadId: string }) {
  return (
    <>
      <StepBody className="conclude">
        <Card className="conclude-none">
          <EmptyState icon="unlock" title="No locked model">
            Result, Robustness and Report show the model you lock on Check.
          </EmptyState>
        </Card>
      </StepBody>
      <DecisionBar>
        <Button
          variant="primary"
          trailingIcon="arrowr"
          onClick={() => {
            attempt(actions.reach({ screen: 'estimand', threadId, step: 'check' }));
          }}
        >
          Go to Check
        </Button>
      </DecisionBar>
    </>
  );
}

/** Unlock on the left with when the model was locked, the step's way back and its Next at the right. */
export function LockedBar({ thread, children }: { thread: Thread; children: ReactNode }) {
  const at = thread.lockLog.findLast((entry) => entry.runId === thread.lockedRunId)?.at;
  return (
    <DecisionBar
      back={
        <Button
          icon="unlock"
          onClick={() => {
            attempt(actions.unlock(thread.id));
          }}
        >
          Unlock
        </Button>
      }
      note={
        at && (
          <span className="muted">
            <Icon name="lock" small /> Locked {clock(at)}
          </span>
        )
      }
    >
      {children}
    </DecisionBar>
  );
}
