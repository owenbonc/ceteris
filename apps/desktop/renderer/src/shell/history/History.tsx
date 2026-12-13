export function History({ threadId }: { threadId: string }) {
  return (
    <p className="muted small">
      History comes in wave 2 (H: Result, Robustness, history, report). Estimand <code>{threadId}</code>
    </p>
  );
}
