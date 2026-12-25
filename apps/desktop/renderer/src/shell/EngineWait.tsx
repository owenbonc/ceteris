// The notice over a long wait for the engine (section 8), whichever step or dataset is waiting.
import { engine, useEngineStatus, useEngineWaiting } from '../state';
import { Button } from '../ui/buttons';
import { Notice } from '../ui/card';

export function EngineWait() {
  const starting = useEngineStatus().state === 'starting';
  if (!useEngineWaiting()) return null;
  return (
    <Notice
      tone="info"
      actions={
        <Button variant="quiet" onClick={engine.cancel}>
          Stop
        </Button>
      }
    >
      {starting
        ? 'The engine is still starting, which takes longer on a slow or busy computer. Stop starts it again, gives up on what is waiting and keeps your work.'
        : 'The engine hasn’t answered for 10 seconds. A large dataset can take a minute or more. Stop gives up on what is waiting and keeps your work.'}
    </Notice>
  );
}
