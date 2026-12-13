// Placeholder until H builds the history panel, which Model and Result open beside their content.
export function History({ threadId }: { threadId: string }) {
  return (
    <p className="muted small">
      History comes in wave 2 (H: Result, Robustness, history, report). Estimand <code>{threadId}</code>
    </p>
  );
}
