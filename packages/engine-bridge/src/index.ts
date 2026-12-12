// What the renderer may use: the bridge and its masked views. The raw client lives in './client', out of the UI's reach.
import { Bridge, type BridgeOptions } from './bridge';
import { EngineClient, type Restore } from './client';

export { Bridge, type OpenRequest, type RunContext } from './bridge';
export { EngineError, type EngineFailure, type Restore } from './client';

/** One engine worker for the app's life, booting now; the bridge masks everything it returns. */
export function createBridge({ restore, ...options }: { restore: Restore } & Omit<BridgeOptions, 'engine'>): Bridge {
  const engine = new EngineClient({
    restore,
    spawn: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'engine' }),
  });
  engine.start();
  return new Bridge({ engine, ...options });
}
