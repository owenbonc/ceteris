// Each step's screen, by route, from a fixed module in its wave-2 owner's folder. A step renders its StepBody and, below
// it, its DecisionBar, so the bar stays pinned while the body scrolls (section 10).
import type { DatasetStep, EstimandStep } from '@ceteris/contracts';
import type { ComponentType } from 'react';
import { Check } from '../workflows/regression/check/Check';
import { Model } from '../workflows/regression/model/Model';
import { Result } from '../workflows/regression/result/Result';
import { Robustness } from '../workflows/regression/robustness/Robustness';
import { Clean } from './datasets/Clean';
import { Data } from './datasets/Data';
import { Summary } from './datasets/Summary';
import { EstimandPage } from './estimand/EstimandPage';
import { Report } from './report/Report';

export const DATASET_STEPS: Record<DatasetStep, ComponentType<{ dataset: string }>> = { data: Data, clean: Clean, summary: Summary };

export const ESTIMAND_STEPS: Record<EstimandStep, ComponentType<{ threadId: string }>> = {
  estimand: EstimandPage,
  model: Model,
  check: Check,
  result: Result,
  robustness: Robustness,
  report: Report,
};
