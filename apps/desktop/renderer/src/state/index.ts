// The renderer's project store and the hooks every screen reads. The rule-5 bridge is private to this folder: steps get
// masked views from the run actions and open results from `engine`, and only lock and promote reveal.
// The parts import one way, each only from those before it: store, failure, writes, engine, library, datasets, runs, session.
import { datasetActions } from './datasets';
import { fail, failureActions } from './failure';
import { libraryActions, load } from './library';
import { runActions } from './runs';
import { quit, sessionActions } from './session';
import { api, onFirstScreen, screenActions } from './store';

export { engine } from './engine';
export { plainMessage, failureKind, askedFor } from './failure';
export { onProjectClosed } from './session';
export { onKeepTyped, whileOpen } from './writes';
export {
  useRoute,
  useSession,
  useRecentProjects,
  useArchived,
  useGroups,
  useArchivedGroups,
  useSidebarLayout,
  useRecoverable,
  useSettings,
  useTipsDone,
  useSettingsLoaded,
  useUpdateDismissed,
  useEngineStatus,
  useEngineWaiting,
  useFailure,
  useLoadingDataset,
  useShownRun,
  useEstimating,
  shownRun,
  useReadyRun,
  type Route,
  type SettingsPage,
  type Session,
  type StartInput,
  type DatasetSource,
  type Recoverable,
  type EngineStatus,
  type Estimating,
  type LoadingDataset,
} from './store';

onFirstScreen(() => {
  api().on('app:closeRequested', () => void quit().catch(fail));
  load();
});

export const actions = { ...screenActions, ...failureActions, ...libraryActions, ...sessionActions, ...datasetActions, ...runActions };
