// Puts Pyodide's core (from the npm package) and the wheels pandas, statsmodels and python-calamine need into public/pyodide/,
// each wheel checked against the sha256 in pyodide-lock.json. Downloads go through a cache shared by worktrees and CI.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const core = fileURLToPath(new URL('../node_modules/pyodide/', import.meta.url));
const out = fileURLToPath(new URL('../public/pyodide/', import.meta.url));
/** @type {{ version: string }} */
const { version } = JSON.parse(await readFile(join(core, 'package.json'), 'utf8'));
const cache = process.env.CETERIS_PYODIDE_CACHE ?? join(homedir(), '.cache', 'ceteris', `pyodide-${version}`);
const cdn = `https://cdn.jsdelivr.net/pyodide/v${version}/full/`;
const roots = ['pandas', 'statsmodels', 'python-calamine'];

/** @param {Buffer} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** @param {string} path @param {string} expected */
async function matches(path, expected) {
  try {
    return sha256(await readFile(path)) === expected;
  } catch {
    return false;
  }
}

/** @param {string} file @param {string} expected */
async function cached(file, expected) {
  const path = join(cache, file);
  if (await matches(path, expected)) return path;
  const response = await fetch(cdn + file);
  if (!response.ok) throw new Error(`${cdn + file}: HTTP ${String(response.status)}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== expected) throw new Error(`${file}: sha256 does not match pyodide-lock.json`);
  await writeFile(`${path}.part`, bytes);
  await rename(`${path}.part`, path);
  return path;
}

await mkdir(out, { recursive: true });
await mkdir(cache, { recursive: true });
for (const file of ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) {
  await copyFile(join(core, file), join(out, file));
}

/** @type {{ packages: Record<string, { depends: string[], file_name: string, sha256: string }> }} */
const lock = JSON.parse(await readFile(join(core, 'pyodide-lock.json'), 'utf8'));
const needed = new Set();
/** @param {string} name */
const visit = (name) => {
  const entry = lock.packages[name];
  if (!entry) throw new Error(`${name} is not in pyodide-lock.json`);
  if (needed.has(name)) return;
  needed.add(name);
  entry.depends.forEach(visit);
};
roots.forEach(visit);

for (const name of needed) {
  const { file_name: file, sha256: expected } = lock.packages[name] ?? {};
  if (!file || !expected) throw new Error(`${name} has no wheel in pyodide-lock.json`);
  if (!(await matches(join(out, file), expected))) await copyFile(await cached(file, expected), join(out, file));
}
console.log(`pyodide ${version}: ${[...needed].sort().join(', ')}`);
