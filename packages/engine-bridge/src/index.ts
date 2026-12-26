// What the renderer may use: the bridge and its masked views. The raw client lives in './client', out of the UI's reach.
import { Bridge, type BridgeOptions } from './bridge';
import { EngineClient } from './client';

export { Bridge, isRefusal, type OpenRequest } from './bridge';
export { EngineError, wentUnanswered, type EngineFailure, type Restore, type Waiting } from './client';

/** The app's one engine, booting now, on a new worker whenever one dies or is stopped; the bridge masks everything it returns. */
export function createBridge({ restore, onWait, ...options }: Omit<ConstructorParameters<typeof EngineClient>[0], 'spawn'> & Omit<BridgeOptions, 'engine'>): Bridge {
  const engine = new EngineClient({
    restore,
    onWait,
    spawn: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'engine' }),
  });
  engine.start();
  return new Bridge({ engine, ...options });
}
