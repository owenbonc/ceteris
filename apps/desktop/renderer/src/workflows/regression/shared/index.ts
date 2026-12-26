// The regression pieces Model, Result, compare and the report share: each takes masked views and shows exactly what
// they carry (rule 5).
export { CardNote } from './CardNote';
export { EstimatorChip, estimatorLabel, type PanelChoice } from './EstimatorChip';
export { DataChanged } from './DataChanged';
export { CoefTable, Num, ResultsTable, formats, fewClusters, pText, rowsLostLine, seReason, testsUnderWideTable, type Precision, type CoefTableProps, type ResultsTableProps, type RowGroups } from './ResultsTable';
export { SeChip, seChoiceLabel, type ClusterColumns, type SeChoice } from './SeChip';
export { Division, FirstStage, FirstStageCard, ReducedForm, ReducedFormCard, Weak, stageTitle } from './Stages';
export { Formula, TestBuilder, TestList, type TestBuilderProps, type TestItem, type TestListProps } from './tests';
export { Helpers, atText, gapBetween, perPercent, perStep, type AtRequest, type HelperItem, type HelpersProps } from './helpers';
export { atDummyValues, helperRequests, readBeyondCoefficient } from './helperRequests';
export { NoSeMark, noSeReasons, seCell, seIn, termLabel } from './noSe';
export { atMeans, levelOf, mdeNames, mdeReading, rescaleHint, type MdeNames } from './mde';
export { ASKS, NO_TEXTBOOK, decidingP, isRestrictionTest, listed, nullOf, oncePerSe, questionOf, seName, statOf, termsOf, wordsOf, type Ask, type Line, type TestOf } from './hypothesis';
export { equationLine, judgingHc3, namesOf, robustnessSummary, rowName, type RobustnessSummary, type ShownCoef } from './robustness';
export { conclusionOf, leading, readsOf, saidOf, whereAt, whereOf, type Conclusion, type Read } from './verdict';
export { useHidden, useRunTests } from './hooks';
