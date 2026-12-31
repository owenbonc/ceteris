// Pure domain logic over the Project model, no Electron or DOM. Each operation returns the next state and the
// log.jsonl entries that record it; the 5.10 label and 5.4 marking are worked out from the log alone (./history), and
// opening applies its looks, runs, locks, rows and removals to the project again (./replay).

export { NUMBER_KINDS, builtFrom, columnName, columnRecipes, datasetColumns, frameOf, heldFor, hiddenFrom, isNumberKind, nameNow, recipesOf, refOf, sameRef, specNow, termNames, variableName, type BuiltColumn } from './variables';
export { answersOf, entriesOf, settledAnswers, unmatchedAnswer, unmatchedAnswers } from './answers';
export { createProject, datasetOf, estimated, plainName, renameProject, sameValue, threadOf, type Change } from './project';
export {
  DraftRefusedError,
  estimatorName,
  draftOf,
  groupedBy,
  hausmanOf,
  instrumentsOf,
  panelNow,
  panelOf,
  reportsHausman,
  seStart,
  setPanel,
  specToEstimate,
  startingModel,
  unitOf,
  withPrintedTests,
  type DraftRefusal,
  type DraftSpec,
  type EstimatorChoice,
  type ModelDraft,
  type SeChoice,
} from './panel';
export { instrumentList, specChanges } from './changes';
export { datasetLabel, projectStage, projectSummary } from './summary';
export {
  appMade,
  chanceLines,
  copiedFrom,
  countLine,
  estimandMarking,
  modelLabel,
  rowMade,
  sampleChanges,
  threadLog,
  type EstimandMarking,
  type ModelLabel,
  type ReportedResult,
} from './history';
export {
  addBuiltFrom,
  addDataset,
  changeClean,
  describeColumn,
  followKinds,
  freeName,
  namesOnly,
  readAs,
  readingFixed,
  renameLine,
  rereadDataset,
  setColumnRecipe,
  setColumnType,
  setSource,
  type ColumnType,
} from './datasets';
export { byEquation, changedSince, findRun, findRunNow, readsTheSame, sameEstimator, sameModel, sameSpec, specNames, specVariables } from './identity';
export { addRun, addTest, claimRun, landRun, lostRuns, nestedTest, nests, noteRun, recordRun, runName, termsLine } from './runs';
export { changeRecipe, changeTerms, recipeFixed, renameColumn, renameInputs, renameTerm, usedBy } from './terms';
export {
  askOnAnotherDataset,
  confirmCard,
  confirmed,
  editEstimand,
  newEstimand,
  openSteps,
  pageComplete,
  pageNeeds,
  type PagePart,
  type RetypedRole,
  pickDataset,
  reach,
  removable,
  removeEstimand,
  retypedReason,
  retypedVariables,
  setCard,
  setReleased,
  usableVariable,
  written,
} from './estimands';
export { AppMadeRunError, landing, lastLock, lock, lockInForce, lockReplaced, promote, refusedRows, refuseRow, unlock, type LockId } from './lock';
export { markLooked, reopened } from './replay';
