// The regression pieces Model, Result, compare and the report share: each takes masked views and shows exactly what
// they carry (rule 5).
export { CardNote } from './CardNote';
export { EstimatorChip, estimatorLabel, estimatorOf, type PanelChoice } from './EstimatorChip';
export { DataChanged } from './DataChanged';
export { CoefTable, FTable, FewClusters, FocusName, Num, ResultsTable, SeWarningsCell, SeWarningsNote, Waits, Weak, constLast, fitPairs, formats, fewClusters, hc3Column, overallF, pText, rowsLostLine, seReason, testsUnderWideTable, type Precision, type CoefTableProps, type ResultsTableProps, type RowGroups } from './ResultsTable';
export { SeChip, seChoiceLabel, type ClusterColumns } from './SeChip';
export { Division, FirstStage, FirstStageCard, ReducedForm, ReducedFormCard, stageTitle } from './Stages';
export { Formula, TestBuilder, TestList, TestResult, alike, ownNumbers, type TestBuilderProps, type TestItem, type TestListProps, type TestSide } from './tests';
export { Helpers, answeredAt, askedAt, atText, gapBetween, perPercent, perStep, type AtRequest, type HelperItem, type HelpersProps } from './helpers';
export { atDummyValues, helperRequests } from './helperRequests';
export { NoSeMark, noSeReasons, seCell, seIn, termLabel } from './noSe';
export { atMeans, levelOf, mdeNames, mdeReading, rescaleHint, type MdeNames } from './mde';
export { ASKS, NO_TEXTBOOK, TEST_NAMES, decidingP, inSeOrder, isRestrictionTest, listed, nullOf, oncePerSe, questionOf, seName, statOf, termsOf, wordsOf, type Ask, type Line, type TestOf } from './hypothesis';
export { judgedIn, readings, readsIn, type Readings } from './readings';
export { against, equationLine, judgingHc3, namesOf, rowName, unread, type Judged, type ShownCoef } from './robustness';
export { conclusionOf, leading, readsOf, saidOf, whereAt, whereOf, type Conclusion, type Read } from './verdict';
export { useHidden, useRunTests, useRunView, type ListedTest } from './hooks';
export { NoAnswer, Retry } from './NoAnswer';
export { RunName } from './RunName';
