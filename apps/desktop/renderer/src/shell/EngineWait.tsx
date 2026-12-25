// The notice over a long wait for the engine (section 8), whichever step or dataset is waiting.
import { engine, useEngineWaiting } from '../state';
import { Button } from '../ui/buttons';
import { Notice } from '../ui/card';

export function EngineWait() {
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
      The engine hasn’t answered for 10 seconds. A large dataset can take a minute or more. Stop gives up on what is waiting and keeps your work.
    </Notice>
  );
}
