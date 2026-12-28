import type { CleanBlock, Dataset, DatasetMeta, FrameKey, InitResult, PipelineResult, TermRecipe } from '@ceteris/contracts';
import { createBridge, EngineError, type Bridge, type OpenRequest } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { plainMessage } from './failure';
import { api, current, set, state } from './store';
import { reader, settled } from './writes';

/** The blocks and recipes behind each hash the engine answered this session, newest last, so a lost frame can be rebuilt. */
const applied = { pipelines: new Map<string, CleanBlock[]>(), recipes: new Map<string, TermRecipe[]>() };
function remember<T>(kept: Map<string, T>, hash: string, value: T): void {
  kept.delete(hash);
  kept.set(hash, value);
  // shortcut: the last 48 of each, well past the engine's 8 frames; raise it if a step asks for older ones.
  for (const old of kept.keys()) if (kept.size > 48) kept.delete(old);
}
type Asked<T extends OpenRequest> = Parameters<typeof engine.request<T>>[1];
type Said<T extends OpenRequest> = ReturnType<typeof engine.request<T>> extends Promise<infer R> ? R : never;
/** What is kept of an answer, by its request's type. */
const keeps: { [T in OpenRequest]?: (asked: Asked<T>, said: Said<T>) => void } = {
  applyPipeline({ clean, terms }, { pipelineHash, recipeHash }) {
    remember(applied.pipelines, pipelineHash, clean);
    remember(applied.recipes, recipeHash, terms);
  },
};

/** Datasets whose rows are being compared, one for each add, so the engine can be sent one again before the project holds it. */
export const adding = new Set<{ meta: DatasetMeta; bytes: Uint8Array<ArrayBuffer> }>();

let booted: { bridge: Bridge; ready: () => Promise<InitResult> } | undefined;

/** A Stop while the engine starts replaces it, so its start is asked of the one that takes its place. */
const init = (bridge: Bridge): Promise<InitResult> =>
  bridge.request('init', {}).catch((error: unknown) => {
    if (error instanceof EngineError && error.failure.kind === 'cancelled') return init(bridge);
    throw error;
  });

/** The app's one engine behind the rule-5 bridge, booted on first use. Only actions.lock and actions.promote reveal. */
function boot(): NonNullable<typeof booted> {
  if (booted) return booted;
  const bridge = createBridge({
    restore: {
      async dataset(hash) {
        const project = await settled();
        const { meta, bytes } = [...adding].find((a) => a.meta.hash === hash) ?? { ...domain.datasetOf(project, hash), bytes: await api().invoke('project:readData', { projectId: project.id, hash }) };
        return { type: 'loadDataset', payload: { name: meta.name, format: fileFormatOf(meta), firstRow: meta.reading.firstRow, saved: { csv: meta.reading.csv, rows: meta.rows, columns: meta.columns.map((c) => c.name) }, bytes } };
      },
      pipeline(key) {
        const { project } = current();
        // A run's frame comes from its snapshots; any other frame from a pipeline applied this session.
        const clean = project.pipelines[key.pipeline] ?? applied.pipelines.get(key.pipeline);
        const terms = project.recipes[key.recipes] ?? applied.recipes.get(key.recipes);
        if (!clean || !terms) return Promise.reject(new Error('Ceteris no longer holds this cleaned data; open the step again to rebuild it.'));
        const { firstRow, csv } = domain.datasetOf(project, key.dataset).meta.reading;
        return Promise.resolve({ firstRow, csv, clean, terms });
      },
    },
    onWait: (engineWaiting) => {
      set({ engineWaiting });
    },
    async record(runId, results) {
      const { id: projectId } = await settled();
      await api().invoke('project:recordResults', { projectId, runId, results }).catch((error: unknown) => {
        throw new Error(`Ceteris couldn’t keep this model’s results in the project. Try again: ${plainMessage(error)}`, { cause: error });
      });
    },
  });
  const ready = reader(async () => {
    set({ engine: { state: 'starting' } });
    try {
      const result = await init(bridge);
      set({ engine: { state: 'ready', ...result } });
      return result;
    } catch (error) {
      set({ engine: { state: 'failed' } });
      throw error;
    }
  });
  ready().catch(() => undefined);
  return (booted = { bridge, ready });
}

/** Every use of the engine comes through here, so one that couldn't start is started again by the next (section 8). */
export function theBridge(): Bridge {
  const { bridge, ready } = boot();
  if (state.engine.state === 'failed') ready().catch(() => undefined);
  return bridge;
}

/** The library versions the engine reported, which a project file records and opening one compares (5.11). */
export const versions = async () => (await boot().ready()).versions;

/** Requests rule 5 never hides: rows, summary, health check, diagnose and the rest. Runs go through the actions. */
export const engine: Pick<Bridge, 'request' | 'cancel'> & { start(): void; frame(dataset: Pick<Dataset, 'meta' | 'clean' | 'terms'>): Promise<{ key: FrameKey; said: PipelineResult }> } = {
  /** Boots the engine now, so it is ready before a step asks; any request boots it too. */
  start() {
    theBridge();
  },
  async request(type, payload) {
    const result = await theBridge().request(type, payload);
    keeps[type]?.(payload, result);
    return result;
  },
  /** The frame the dataset's Clean pipeline and recipes build: its key, and what the engine says of it. */
  async frame({ meta, clean, terms }) {
    const said = await engine.request('applyPipeline', { ...domain.readAs(meta), clean, terms });
    return { key: { dataset: meta.hash, pipeline: said.pipelineHash, recipes: said.recipeHash }, said };
  },
  cancel() {
    booted?.bridge.cancel();
  },
};

/** A sample is the bundled CSV's bytes, kept in data/ like any loaded file, so a newer bundle can't change it. */
export const fileFormatOf = ({ format }: DatasetMeta) => (format === 'sample' ? 'csv' : format);
