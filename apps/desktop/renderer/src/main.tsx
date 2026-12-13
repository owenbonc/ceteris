import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './shell/App';
import { engine } from './state';
import { FailureBoundary } from './ui/failure';
import './ui/tokens.css';
import './ui/ui.css';
import './shell/shell.css';

engine.start();
const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element.');
createRoot(root).render(
  <StrictMode>
    <FailureBoundary>
      <App />
    </FailureBoundary>
  </StrictMode>,
);
