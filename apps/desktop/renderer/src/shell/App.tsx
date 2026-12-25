// The app: the sidebar on the left on every screen, the main area built for the current step (4.1).
import { CSPProvider } from '@base-ui/react/csp-provider';
import { menuCommand, type MenuCommand } from '@ceteris/contracts';
import { useEffect, useRef, useState } from 'react';
import { actions, useEngineStatus, useFailure, useLoadingDataset, useRoute, useSession, type Route, type Session } from '../state';
import { Button, TipProvider } from '../ui/buttons';
import { Notice } from '../ui/card';
import { PlaceContext, placeKey, stepScreen } from '../ui/place';
import { transition } from '../ui/transition';
import { attempt, FailureBoundary } from '../ui/failure';
import { exportAs } from './report/exports';
import { SettingsScreen } from './Settings';
import { Sidebar } from './Sidebar';
import { PickDataset, Start } from './Start';
import { StepFrame } from './StepFrame';
import { UpdateNotice } from './UpdateNotice';
import { DatasetLoading } from './datasets/Data';
import { EngineWait } from './EngineWait';

/** Carries out a File menu command as the matching button would. */
function onMenu(command: MenuCommand, session: Session | null, route: Route): void {
  const open = session !== null;
  switch (command.command) {
    case 'new':
      actions.navigate({ screen: 'start', groupId: null });
      return;
    case 'import':
      attempt(actions.openProject(null));
      return;
    case 'openRequested':
      attempt(actions.openRequested(command.request));
      return;
    case 'openFailed':
      actions.fail(new Error(command.message));
      return;
    case 'sample':
      attempt(open ? actions.addDataset({ sample: command.sample }) : actions.start({ question: '', dataset: { sample: command.sample }, groupId: null }));
      return;
    case 'save':
    case 'saveAs':
      if (open) attempt(actions.saveProject(command.command === 'saveAs'));
      return;
    case 'close':
      if (open) attempt(actions.closeProject());
      return;
    case 'export':
      if (session) attempt(exportAs(command.export, session, route.screen === 'estimand' ? route.threadId : null));
  }
}

const screenKey = (route: Route): string => {
  switch (route.screen) {
    case 'start':
      return 'start';
    case 'settings':
      return `settings/${route.page}`;
    case 'dataset':
      return stepScreen(route.dataset, route.step);
    case 'estimand':
      return `estimand/${route.threadId}/${route.step}`;
  }
};

function Screen({ route }: { route: Route }) {
  const session = useSession();
  if (route.screen === 'settings') return <SettingsScreen page={route.page} entry={route.entry} />;
  if (route.screen === 'start' || !session) {
    const groupId = route.screen === 'start' ? route.groupId : null;
    return <Start key={groupId} groupId={groupId} />;
  }
  if (route.screen === 'estimand' && route.step === 'estimand' && session.project.datasets.length === 0) {
    const thread = session.project.threads.find((t) => t.id === route.threadId);
    if (thread) return <PickDataset thread={thread} />;
  }
  return <StepFrame route={route} />;
}

function useShownRoute(route: Route, projectId: string | null): Route {
  const [shown, setShown] = useState({ route, projectId });
  const target = useRef(shown);
  useEffect(() => {
    if (target.current.route === route && target.current.projectId === projectId) return;
    const next = { route, projectId };
    const sameProject = target.current.projectId === projectId;
    target.current = next;
    if (sameProject) transition('step', () => { setShown(next); });
    else setShown(next);
  }, [route, projectId]);
  return shown.projectId === projectId ? shown.route : route;
}

export function App() {
  const route = useRoute();
  const session = useSession();
  const engine = useEngineStatus();
  const failure = useFailure();
  const loading = useLoadingDataset();

  const latest = useRef({ session, route });
  latest.current = { session, route };
  useEffect(() => {
    const off = window.ceteris.on('app:menu', (command) => { onMenu(menuCommand.parse(command), latest.current.session, latest.current.route); });
    // The sidebar's subscription, a child's effect, is already on.
    attempt(window.ceteris.invoke('app:listening'));
    return off;
  }, []);
  const estimandOpen = session !== null && route.screen === 'estimand';
  const estimands = (session?.project.threads.length ?? 0) > 0;
  useEffect(() => {
    attempt(window.ceteris.invoke('menu:exports', { project: session !== null, estimands, estimand: estimandOpen }));
  }, [session !== null, estimands, estimandOpen]);

  const screen = useShownRoute(route, session?.project.id ?? null);
  const key = screen.screen === 'start' ? placeKey(false, 'start') : placeKey(session !== null, screenKey(screen));
  return (
    // The CSP refuses style elements, so Base UI's scrollbar rule lives in ui.css instead.
    <CSPProvider disableStyleElements>
      <TipProvider>
        <div className="app">
          <Sidebar />
          <main className={screen.screen === 'start' || (screen.screen === 'estimand' && session?.project.datasets.length === 0) ? 'main main-glow' : 'main'}>
            <div className="frame-notices">
              {engine.state === 'failed' && <Notice>The engine couldn’t start, so nothing can be calculated. Ceteris starts it again when you next need it; if this comes back, quit Ceteris and open it again.</Notice>}
              {!loading && <EngineWait />}
              {failure && (
                <Notice
                  actions={
                    <Button variant="quiet" onClick={actions.dismissFailure}>
                      Dismiss
                    </Button>
                  }
                >
                  {failure}
                </Notice>
              )}
              <UpdateNotice />
            </div>
            <PlaceContext value={key}>
              <FailureBoundary key={key}>
                <Screen route={screen} />
              </FailureBoundary>
            </PlaceContext>
            <DatasetLoading />
          </main>
        </div>
      </TipProvider>
    </CSPProvider>
  );
}
