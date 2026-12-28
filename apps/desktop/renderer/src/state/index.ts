// The renderer's project store and the hooks every screen reads. The rule-5 bridge is private to this folder: steps get
// masked views from the run actions and open results from `engine`, and only lock and promote reveal.
import { datasetActions } from './datasets';
import { failureActions } from './failure';
import { libraryActions } from './library';
import { runActions } from './runs';
import { sessionActions } from './session';
import { screenActions } from './store';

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

export const actions = { ...screenActions, ...failureActions, ...libraryActions, ...sessionActions, ...datasetActions, ...runActions };
