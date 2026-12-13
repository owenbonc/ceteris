// The .ctrs project file (5.11): a zip of readable files, checked dataset by dataset when it is opened.
import { project as projectSchema, type LogEntry, type Project } from '@ceteris/contracts';
import { runResults } from '@ceteris/contracts/engine';
import { renameProject } from '@ceteris/project';
import { unzip, zip, type Unzipped } from 'fflate';
import { z } from 'zod';
import { parseJson, safeName, sha256 } from './files';
import { parseLog, type DataFile } from './working';

// What opening compares; versions.json holds every version the engine reported.
export const versions = z.object({ app: z.string(), pyodide: z.string().nullable(), pandas: z.string(), statsmodels: z.string() });
export type Versions = z.infer<typeof versions>;

export type Unpacked = {
  project: Project;
  log: LogEntry[];
  /** log.jsonl and results.json as the file holds them. */
  raw: { log: Uint8Array; results: Uint8Array };
  data: DataFile[];
  versions: Versions | null;
};

const DATA = /^data\/([0-9a-f]{64})\/([^/\\]+)$/;
const READ = new Set(['recipe.json', 'log.jsonl', 'results.json', 'versions.json']);

export function pack(files: Record<string, Uint8Array | string>): Promise<Uint8Array> {
  const entries = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, typeof data === 'string' ? new TextEncoder().encode(data) : data]));
  return new Promise((resolve, reject) => {
    zip(entries, (error, zipped) => {
      if (error) reject(error);
      else resolve(zipped);
    });
  });
}

/** Reads only the entries Ceteris wrote, so no path in the archive can reach outside the working copy. */
export async function unpack(bytes: Uint8Array): Promise<Unpacked> {
  const files = await new Promise<Unzipped>((resolve, reject) => {
    unzip(bytes, { filter: ({ name }) => READ.has(name) || DATA.test(name) }, (error, unzipped) => {
      if (error) reject(new Error('This isn’t a Ceteris project file: it doesn’t open as a zip archive.'));
      else resolve(unzipped);
    });
  });
  const text = (name: string) => {
    const data = files[name];
    return data && new TextDecoder().decode(data);
  };
  const recipe = text('recipe.json');
  if (recipe === undefined) throw new Error('This isn’t a Ceteris project file: it has no recipe.json.');
  const project = parseJson(projectSchema, recipe, 'Its recipe.json');
  const log = files['log.jsonl'] ?? new Uint8Array();
  const results = files['results.json'] ?? new TextEncoder().encode('{}');
  parseJson(z.record(z.string(), runResults), new TextDecoder().decode(results), 'Its results.json');
  const kept = text('versions.json');
  return {
    project,
    log: parseLog(new TextDecoder().decode(log)),
    raw: { log, results },
    data: project.datasets.map(({ meta }) => {
      const entry = Object.entries(files).find(([name]) => DATA.exec(name)?.[1] === meta.hash);
      if (!entry) throw new Error(`${meta.name} is missing from the project file.`);
      const [name, data] = entry;
      if (sha256(data) !== meta.hash) {
        throw new Error(`${meta.name} in the project file no longer matches its SHA-256 hash, so it was changed outside Ceteris. Every run on it would rest on other data, so Ceteris won’t open it.`);
      }
      return { hash: meta.hash, name: safeName(name.slice(`data/${meta.hash}/`.length)), bytes: data };
    }),
    versions: kept === undefined ? null : parseJson(versions, kept, 'Its versions.json'),
  };
}

export async function renamed(bytes: Uint8Array, name: string): Promise<{ project: Project; bytes: Uint8Array }> {
  const files = await new Promise<Unzipped>((resolve, reject) => {
    unzip(bytes, (error, unzipped) => {
      if (error) reject(new Error('This isn’t a Ceteris project file: it doesn’t open as a zip archive.'));
      else resolve(unzipped);
    });
  });
  const recipe = files['recipe.json'];
  if (recipe === undefined) throw new Error('This isn’t a Ceteris project file: it has no recipe.json.');
  const project = renameProject(parseJson(projectSchema, new TextDecoder().decode(recipe), 'Its recipe.json'), name);
  return { project, bytes: await pack({ ...files, 'recipe.json': JSON.stringify(project) }) };
}

/** The warning 5.11 asks for when the file was saved with other library versions. */
export function versionWarnings(saved: Versions | null, running: Versions): string[] {
  if (!saved || (['pyodide', 'pandas', 'statsmodels'] as const).every((library) => saved[library] === running[library])) return [];
  const list = (v: Versions) => `Pyodide ${v.pyodide ?? 'none'}, pandas ${v.pandas} and statsmodels ${v.statsmodels}`;
  return [`This project was saved with ${list(saved)}; this copy of Ceteris runs ${list(running)}, so results may differ slightly.`];
}

/** How to rerun analysis.py, from its own header: the Python version and the pip line its version check pins. */
function rerun(analysis: string): string {
  // Only comments is the fallback note, whose message lines could read like the header.
  const [, python, pins] = (/^(?!#)./m.test(analysis) && /^# Ceteris ran Python (\S+) with these libraries.*\n#\s+(pip install .+)$/m.exec(analysis)) || [];
  if (!python || !pins) return 'Ceteris couldn’t write analysis.py for this project: the file holds only the reason, so the analysis can’t be rerun without Ceteris.\n';
  return `To rerun the analysis without Ceteris, unzip this file, install Python ${python} and the libraries Ceteris ran with:

    ${pins}

and run "python analysis.py" in the unzipped folder.
`;
}

export const readme = (analysis: string) => `This is a Ceteris project file: a zip archive. Rename it to .zip to open it with any unzip tool.

data/          Every dataset exactly as it was loaded, never modified, in a folder named by its SHA-256 hash.
recipe.json    The project: Clean pipelines and term recipes by hash, estimands with their expected signs,
               model specifications and card answers.
log.jsonl      An append-only log of everything done, one JSON entry per line with its time. It records honest
               work; it can't prove it.
results.json   Every run's full results and test results, by run id. Ceteris refits instead of reading them.
analysis.py    A script that rebuilds each run's Clean pipeline and terms and re-estimates every run.
versions.json  The versions of Ceteris, Python, Pyodide and the libraries that saved this file.

${rerun(analysis)}`;

export const replicationReadme = (app: string, analysis: string) => `A replication package exported by Ceteris ${app}: everything needed to rerun the analysis without Ceteris.

report.html    The combined project report: every estimand, its reported model and every model estimated. Opens in any
               browser and prints to PDF. It shows hidden numbers only for runs looked at in Ceteris.
analysis.py    A script that rebuilds each run's Clean pipeline and terms and re-estimates every run, looked at or not.
data/          Every dataset exactly as it was loaded, never modified, in a folder named by its SHA-256 hash.
log.jsonl      An append-only log of everything done, one JSON entry per line with its time. It records honest
               work; it can't prove it.
versions.json  The versions of Ceteris, Python, Pyodide and the libraries the analysis ran with.

${rerun(analysis)}`;
