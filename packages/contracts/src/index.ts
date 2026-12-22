// Everything the UI may use. Full results live in './engine', which renderer code reaches only through the bridge (rule 5).
export * from './model';
export * from './log';
export * from './ipc';
export type * from './views';
export {
  diagnoseResult,
  engineError,
  fixedEffectsTerms,
  healthReport,
  initResult,
  panelShape,
  pipelineResult,
  rowsResult,
  summaryResult,
  type ColumnSummary,
  type DiagnoseResult,
  type EngineErrorBody,
  type FixedEffectsTerms,
  type HealthReport,
  type InitResult,
  type PanelShape,
  type PipelineResult,
  type RowsResult,
  type SummaryResult,
} from './engine';
