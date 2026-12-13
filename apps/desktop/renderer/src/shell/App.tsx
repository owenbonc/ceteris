// The app: the sidebar on the left on every screen, the main area built for the current step (4.1).
import type { MenuCommand } from '@ceteris/contracts';
import { useEffect, useRef } from 'react';
import { actions, useEngineStatus, useRoute, useSession, type Route } from '../state';
import { Button, TipProvider } from '../ui/buttons';
import { Notice } from '../ui/card';
import { PlaceContext, forgetPlaces, placeKey } from '../ui/place';
import { attempt, dismissFailure, useFailure } from './failure';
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
  const projectId = session?.project.id ?? null;

  const open = useRef(false);
  open.current = session !== null;
  useEffect(() => window.ceteris.on('app:menu', (command) => { onMenu(command, open.current); }), []);

  // A project's places last while it is open (section 10).
  const previous = useRef(projectId);
  useEffect(() => {
    if (previous.current && previous.current !== projectId) forgetPlaces(placeKey(previous.current, ''));
    previous.current = projectId;
  }, [projectId]);

  const key = route.screen === 'start' ? placeKey(null, 'start') : placeKey(projectId, screenKey(route));
  return (
    <TipProvider>
      <div className="app">
        <Sidebar />
        <main className={route.screen === 'start' || (route.screen === 'estimand' && session?.project.datasets.length === 0) ? 'main main-glow' : 'main'}>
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
            <Screen key={key} route={route} />
          </PlaceContext>
        </main>
      </div>
    </TipProvider>
  );
}
