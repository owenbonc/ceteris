// Each step's screen, by route. Wave 2 replaces each placeholder with its step: a step renders its StepBody and, below
// it, its DecisionBar, so the bar stays pinned while the body scrolls (section 10).
import type { DatasetStep, EstimandStep } from '@ceteris/contracts';
import type { ComponentType, ReactNode } from 'react';
import { Card, StepBody } from '../ui/card';

export type DatasetStepProps = { dataset: string };
export type EstimandStepProps = { threadId: string };

function placeholder(route: string, owner: string): () => ReactNode {
  return function Placeholder() {
    return (
      <StepBody>
        <Card title="Not built yet" className="placeholder">
          <p className="muted">
            This step comes in wave 2 ({owner}). Route: <code>{route}</code>
          </p>
        </Card>
      </StepBody>
    );
  };
}

export const DATASET_STEPS: Record<DatasetStep, ComponentType<DatasetStepProps>> = {
  data: placeholder('dataset/data', 'E: Data, Clean, Summary'),
  clean: placeholder('dataset/clean', 'E: Data, Clean, Summary'),
  summary: placeholder('dataset/summary', 'E: Data, Clean, Summary'),
};

export const ESTIMAND_STEPS: Record<EstimandStep, ComponentType<EstimandStepProps>> = {
  estimand: placeholder('estimand/estimand', 'F: Estimand and Model'),
  model: placeholder('estimand/model', 'F: Estimand and Model'),
  check: placeholder('estimand/check', 'G: Check and lock'),
  result: placeholder('estimand/result', 'H: Result, Robustness, history, report'),
  robustness: placeholder('estimand/robustness', 'H: Result, Robustness, history, report'),
  report: placeholder('estimand/report', 'H: Result, Robustness, history, report'),
};
