// The frame every step sits in: a top bar with only navigation and the Explanations coin (section 10), the warnings the
// project opened with, then the step itself.
import { useEffect, useRef, type ReactNode } from 'react';
import { actions, useSession, type Route, type Session } from '../state';
import { Button, Tip } from '../ui/buttons';
import { Notice } from '../ui/card';
import { Coin } from '../ui/explain';
import { DATASET_STEPS, ESTIMAND_STEPS } from './steps';
import { STEP_NAMES, datasetLabel } from './tree';

type StepRoute = Extract<Route, { screen: 'dataset' | 'estimand' }>;

/** The step's name and where it is; the Estimand page shows its question alone (4.1). */
function heading(session: Session, route: StepRoute): { title: string | null; place: ReactNode } {
  if (route.screen === 'dataset') {
    const dataset = session.project.datasets.find((d) => d.meta.hash === route.dataset);
    return { title: STEP_NAMES[route.step], place: <span className="crumb nm">{`Datasets · ${dataset ? datasetLabel(dataset.meta) : ''}`}</span> };
  }
  const question = session.project.threads.find((t) => t.id === route.threadId)?.estimand.text;
  return {
    title: route.step === 'estimand' ? null : STEP_NAMES[route.step],
    place: question && (
      <Tip label={question}>
        <span className="crumb nm" tabIndex={0}>
          {question}
        </span>
      </Tip>
    ),
  };
}

/** The top bar: the screen's name, where it is, and the Explanations coin at its right end. */
export function TopBar({ title, place }: { title: string | null; place?: ReactNode }) {
  return (
    <header className="top">
      {title && <h1 className="top-title">{title}</h1>}
      {place}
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
  const work = useRef<HTMLDivElement>(null);
  // The press that led here went with the step it was on, and keyboard focus with it: this step takes it (section 10).
  useEffect(() => {
    if (document.activeElement === document.body) work.current?.focus({ preventScroll: true });
  }, [route.step]);
  if (!session) return null;
  const { title, place } = heading(session, route);
  const { warnings } = session;
  return (
    <>
      <TopBar title={title} place={place} />
      {warnings.length > 0 && (
        <div className="frame-notices">
          <Notice
            actions={
              <Button variant="quiet" onClick={() => { actions.dismissWarnings(); }}>
                Dismiss
              </Button>
            }
          >
            {warnings.join(' ')}
          </Notice>
        </div>
      )}
      <div ref={work} className="work" role="group" aria-label={STEP_NAMES[route.step]} tabIndex={-1}>
        {step(route)}
      </div>
    </>
  );
}
