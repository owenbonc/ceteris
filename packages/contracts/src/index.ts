// Everything the UI may use. Full results live in './engine', which renderer code reaches only through the bridge (rule 5).
export * from './model';
export * from './ask';
export * from './project';
export * from './log';
export * from './ipc';
export type * from './views';
export {
  agentSummary,
  columnValues,
  diagnoseResult,
  engineError,
  fixedEffectsTerms,
  healthReport,
  initResult,
  panelShape,
  pipelineResult,
  rowsResult,
  summaryResult,
  type AgentSummary,
  type AgentSummaryRequest,
  type ColumnSummary,
  type ColumnValues,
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
