// THIRD-PARTY-NOTICES.txt (SPEC 5.13): every third-party component that ships in the app, each with its licence as the
// component provides it. The bundles' own module ids say which JavaScript packages ship, the wheels in out/web/pyodide
// which Python packages do.
import { strFromU8, unzipSync } from 'fflate';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const web = path.join(desktop, 'out/web');
const pyodide = path.join(desktop, '../../packages/engine-bridge/node_modules/pyodide');
const electron = path.join(desktop, 'node_modules/electron');
const RULE = '='.repeat(80);
const LICENCE = /^(licen[cs]e|copying|notice)/i;

/** The node_modules package folder a bundled file came from, or null for the app's own code. @param {string} id */
function packageDir(id) {
  return /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id.replace(/\?.*/s, '').replaceAll('\\', '/'))?.[1] ?? null;
}

/**
 * Keeps, under name, the package folders a bundle holds: its modules, and its assets (the fonts) by their source file.
 * @param {string} name @param {Map<string, Set<string>>} into @returns {import('vite').Plugin}
 */
export function shipped(name, into) {
  return {
    name: 'ceteris-shipped',
    generateBundle(_, bundle) {
      const { root } = this.environment.config;
      const ids = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? file.moduleIds : file.originalFileNames.map((f) => path.resolve(root, f))));
      into.set(name, new Set(ids.map(packageDir).filter((dir) => dir !== null)));
    },
  };
}

/** @param {string} heading @param {string[]} texts */
const section = (heading, texts) => `${RULE}\n${heading}\n${RULE}\n\n${texts.map((t) => t.trim()).join('\n\n')}\n`;
/** @param {string} file */
const readText = (file) => readFile(file, 'utf8');
/** @param {string} file @returns {Promise<any>} */
const readJson = async (file) => JSON.parse(await readText(file));

/** @param {string} dir @returns {Promise<[string, string[]]>} */
async function npmPackage(dir) {
  const { name, version } = await readJson(path.join(dir, 'package.json'));
  const files = (await readdir(dir)).filter((f) => LICENCE.test(f)).sort();
  if (!files.length) throw new Error(`${name} ships in the app but has no licence file.`);
  return [`${name} ${version}`, await Promise.all(files.map((f) => readText(path.join(dir, f))))];
}

/** @param {Uint8Array} bytes @returns {[string, string[]]} */
function wheel(bytes) {
  const files = unzipSync(bytes, { filter: ({ name }) => /^[^/]+\.dist-info\/(METADATA$|licenses\/|(LICEN[CS]E|COPYING|NOTICE))/i.test(name) });
  const metadata = Object.entries(files).find(([f]) => f.endsWith('.dist-info/METADATA'));
  if (!metadata) throw new Error('A wheel without METADATA.');
  /** @param {string} key */
  const field = (key) => new RegExp(`^${key}: (.+)$`, 'm').exec(strFromU8(metadata[1]).split('\n\n')[0] ?? '')?.[1];
  const licences = Object.entries(files).filter(([f]) => f !== metadata[0]).sort(([a], [b]) => a.localeCompare(b));
  if (!licences.length) throw new Error(`${field('Name')} ships in the app but has no licence file.`);
  return [`${field('Name')} ${field('Version')}`, licences.map(([f, data]) => (licences.length > 1 ? `--- ${f}\n\n` : '') + strFromU8(data))];
}

/** Writes out/web/THIRD-PARTY-NOTICES.txt from the package folders shipped() kept. @param {Map<string, Set<string>>} bundles */
export async function writeNotices(bundles) {
  const npm = new Map();
  for (const dir of new Set([...bundles.values()].flatMap((dirs) => [...dirs]))) {
    const [heading, texts] = await npmPackage(dir);
    npm.set(heading, texts);
  }
  const wheels = (await readdir(path.join(web, 'pyodide'))).filter((f) => f.endsWith('.whl')).sort();
  const python = await Promise.all(wheels.map(async (f) => wheel(await readFile(path.join(web, 'pyodide', f)))));
  const { version: electronVersion } = await readJson(path.join(electron, 'package.json'));
  const { version: pyodideVersion } = await readJson(path.join(pyodide, 'package.json'));
  const { info } = await readJson(path.join(pyodide, 'pyodide-lock.json'));
  const sections = [
    section(`electron ${electronVersion}`, [await readText(path.join(electron, 'dist/LICENSE'))]),
    section(`chromium (in Electron ${electronVersion})`, [
      'Chromium’s notices are too long to show here. They ship with the app as LICENSES.chromium.html: on macOS in Ceteris.app/Contents/Resources, on Windows and Linux beside the Ceteris program file.',
    ]),
    ...[...npm].sort(([a], [b]) => a.localeCompare(b)).map(([heading, texts]) => section(heading, texts)),
    // Neither ships a licence file of its own: the pyodide package names MPL-2.0, and python_stdlib.zip is CPython's.
    section(`pyodide ${pyodideVersion}`, [await readText(path.join(desktop, 'licences/MPL-2.0.txt'))]),
    section(`python ${info.python} (the standard library)`, [await readText(path.join(desktop, 'licences/CPython.txt'))]),
    ...python.map(([heading, texts]) => section(heading, texts)),
    section('wooldridge (the sample datasets)', [await readText(path.join(desktop, '../../engine/ceteris_engine/samples/LICENSE.md'))]),
  ];
  const head = 'Third-party notices for Ceteris. Ceteris itself is open source under the MIT licence. Every component below ships with the app, under its name and version, followed by its licence as the component provides it.\n';
  await writeFile(path.join(web, 'THIRD-PARTY-NOTICES.txt'), [head, ...sections].join('\n'));
}
