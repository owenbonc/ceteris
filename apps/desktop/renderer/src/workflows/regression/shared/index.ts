// The regression pieces Model, Result, compare and the report share: each takes masked views and shows exactly what
// they carry (rule 5).
export { CardNote } from './CardNote';
export { DataChanged } from './DataChanged';
export { CoefTable, Num, ResultsTable, formats, pText, rowsLostLine, seReason, testsUnderWideTable, type Precision, type CoefTableProps, type ResultsTableProps } from './ResultsTable';
export { SeChip, seChoiceLabel, type ClusterColumns, type SeChoice } from './SeChip';
export { Formula, TestBuilder, TestList, type TestBuilderProps, type TestItem, type TestListProps } from './tests';
export { Helpers, answeredAt, askedAt, atText, gapBetween, perPercent, perStep, type AtRequest, type HelperItem, type HelpersProps } from './helpers';
export { atDummyValues, helperRequests } from './helperRequests';
export { NoSeMark, noSeReasons, seCell, seIn, termLabel } from './noSe';
export { atMeans, levelOf, mdeNames, mdeReading, rescaleHint, type MdeNames } from './mde';
export { ASKS, TEST_NAMES, decidingP, isRestrictionTest, listed, nullOf, oncePerSe, questionOf, seName, statOf, termsOf, wordsOf, type Ask, type Line, type TestOf } from './hypothesis';
export { judgedIn, readings, readsIn, type Readings } from './readings';
export { against, asTable, judgingHc3, namesOf, robustnessSummary, rowName, unread, type Judged, type RobustnessSummary, type ShownCoef } from './robustness';
export { conclusionOf, leading, readsOf, saidOf, whereAt, whereOf, type Conclusion, type Read } from './verdict';
export { useHidden, useRunTests, useRunView, type ListedTest } from './hooks';
export { NoAnswer, Retry } from './NoAnswer';
export { RunName } from './RunName';
