// The app: the sidebar on the left on every screen, the main area built for the current step (4.1).
import { menuCommand, type MenuCommand } from '@ceteris/contracts';
import { useEffect, useRef, useState } from 'react';
import { actions, useEngineStatus, useRoute, useSession, type Route } from '../state';
import { Button, TipProvider } from '../ui/buttons';
import { Notice } from '../ui/card';
import { PlaceContext, placeKey } from '../ui/place';
import { transition } from '../ui/transition';
import { attempt, dismissFailure, useFailure } from '../ui/failure';
import { SettingsScreen } from './Settings';
import { Sidebar } from './Sidebar';
import { PickDataset, Start } from './Start';
import { StepFrame } from './StepFrame';

/** Carries out a File menu command as the matching button would. */
function onMenu(command: MenuCommand, open: boolean): void {
  switch (command.command) {
    case 'new':
      actions.navigate({ screen: 'start', groupId: null });
      return;
    case 'open':
      attempt(actions.openProject(null));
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
  }
}

const screenKey = (route: Route): string => {
  switch (route.screen) {
    case 'start':
      return 'start';
    case 'settings':
      return `settings/${route.page}`;
    case 'dataset':
      return `dataset/${route.dataset}/${route.step}`;
    case 'estimand':
      return `estimand/${route.threadId}/${route.step}`;
  }
};

function Screen({ route }: { route: Route }) {
  const session = useSession();
  if (route.screen === 'settings') return <SettingsScreen page={route.page} entry={route.entry} />;
  if (route.screen === 'start' || !session) return <Start groupId={route.screen === 'start' ? route.groupId : null} />;
  if (route.screen === 'estimand' && route.step === 'estimand' && session.project.datasets.length === 0) {
    const thread = session.project.threads.find((t) => t.id === route.threadId);
    if (thread) return <PickDataset thread={thread} />;
  }
  return <StepFrame route={route} />;
}

export function App() {
  const route = useRoute();
  const session = useSession();
  const engine = useEngineStatus();
  const failure = useFailure();

  const open = useRef(false);
  open.current = session !== null;
  useEffect(() => window.ceteris.on('app:menu', (command) => { onMenu(menuCommand.parse(command), open.current); }), []);

  // The main area follows the route through a cross-fade (section 10); entering another project swaps it at once, so a
  // step never draws for a frame against a project it doesn't belong to.
  const projectId = session?.project.id ?? null;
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
  const screen = shown.projectId === projectId ? shown.route : route;

  const key = screen.screen === 'start' ? placeKey(false, 'start') : placeKey(session !== null, screenKey(screen));
  return (
    <TipProvider>
      <div className="app">
        <Sidebar />
        <main className={screen.screen === 'start' || (screen.screen === 'estimand' && session?.project.datasets.length === 0) ? 'main main-glow' : 'main'}>
          {(failure || engine.state === 'failed') && (
            <div className="frame-notices">
              {engine.state === 'failed' && <Notice>The engine couldn't start: {engine.message}</Notice>}
              {failure && (
                <Notice
                  actions={
                    <Button variant="quiet" onClick={dismissFailure}>
                      Dismiss
                    </Button>
                  }
                >
                  {failure}
                </Notice>
              )}
            </div>
          )}
          <PlaceContext value={key}>
            <Screen key={key} route={screen} />
          </PlaceContext>
        </main>
      </div>
    </TipProvider>
  );
}
