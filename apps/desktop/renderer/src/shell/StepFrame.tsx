// The frame every step sits in: a top bar with only navigation and the Explanations coin (section 10), the warnings the
// project opened with, then the step itself.
import { useState } from 'react';
import { useSession, type Route, type Session } from '../state';
import { Button } from '../ui/buttons';
import { Notice } from '../ui/card';
import { Coin } from '../ui/explain';
import { DATASET_STEPS, ESTIMAND_STEPS } from './steps';
import { datasetLabel } from './tree';

type StepRoute = Extract<Route, { screen: 'dataset' | 'estimand' }>;

const TITLES: Record<string, string> = {
  data: 'Data',
  clean: 'Clean',
  summary: 'Summary',
  model: 'Model',
  check: 'Check',
  result: 'Result',
  robustness: 'Robustness',
  report: 'Report',
};

/** The breadcrumb and title; the Estimand page shows its breadcrumb alone (4.1). */
function heading(session: Session, route: StepRoute): { crumb: string; title: string | null } {
  if (route.screen === 'dataset') {
    const dataset = session.project.datasets.find((d) => d.meta.hash === route.dataset);
    return { crumb: `Datasets · ${dataset ? datasetLabel(dataset.meta) : ''}`, title: TITLES[route.step] ?? null };
  }
  if (route.step === 'estimand') return { crumb: 'Estimands', title: null };
  const question = session.project.threads.find((t) => t.id === route.threadId)?.estimand.text ?? '';
  const stage = route.step === 'model' || route.step === 'check' ? 'Specify' : 'Conclude';
  return { crumb: `${question} · ${stage}`, title: TITLES[route.step] ?? null };
}

/** Top bar for screens outside a project's steps, such as Settings. */
export function TopBar({ crumb, title }: { crumb?: string; title: string | null }) {
  return (
    <header className="top">
      {crumb && <span className="crumb nm">{crumb}</span>}
      {title && <h1 className="top-title">{title}</h1>}
      <div className="top-end">
        <Coin />
      </div>
    </header>
  );
}

function step(route: StepRoute) {
  if (route.screen === 'dataset') {
    const Step = DATASET_STEPS[route.step];
    return <Step dataset={route.dataset} />;
  }
  const Step = ESTIMAND_STEPS[route.step];
  return <Step threadId={route.threadId} />;
}

export function StepFrame({ route }: { route: StepRoute }) {
  const session = useSession();
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!session) return null;
  const { crumb, title } = heading(session, route);
  const warnings = dismissed === session.project.id ? [] : session.warnings;
  return (
    <>
      <TopBar crumb={crumb} title={title} />
      {warnings.length > 0 && (
        <div className="frame-notices">
          <Notice
            actions={
              <Button variant="quiet" onClick={() => { setDismissed(session.project.id); }}>
                Dismiss
              </Button>
            }
          >
            {warnings.join(' ')}
          </Notice>
        </div>
      )}
      <div className="work">{step(route)}</div>
    </>
  );
}
