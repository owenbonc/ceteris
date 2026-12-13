// Bootstrap page: the engine's state only.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { engine, useEngineStatus } from './state';

function EngineLine() {
  const engine = useEngineStatus();
  if (engine.state === 'starting') return <p role="status">Engine starting…</p>;
  if (engine.state === 'failed') return <p role="alert">Engine failed: {engine.message}</p>;
  const { python, pandas, statsmodels } = engine.versions;
  return <p role="status">{`Engine ready: Python ${python}, pandas ${pandas}, statsmodels ${statsmodels}`}</p>;
}

engine.start();
const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element.');
createRoot(root).render(
  <StrictMode>
    <EngineLine />
  </StrictMode>,
);
