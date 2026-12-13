// THIRD-PARTY-NOTICES.txt (SPEC 5.13): the third-party components that ship in the app, each with its licence text. The
// bundles' own module ids say which JavaScript packages ship, the wheels in out/web/pyodide which Python packages do;
// what Pyodide links into its runtime is listed here, its texts kept in licences/.
import { strFromU8, unzipSync } from 'fflate';
import { realpathSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const licences = path.join(desktop, 'licences');
const pyodide = path.join(desktop, '../../packages/engine-bridge/node_modules/pyodide');
const electron = path.join(desktop, 'node_modules/electron');
const vite = path.join(desktop, 'node_modules/vite');
// Vite's own dependency, installed beside it.
const rolldown = path.join(realpathSync(vite), '../rolldown');
const RULE = '='.repeat(80);
const LICENCE = /^(licen[cs]e|copying|notice)/i;
// The bundler's own helpers (rolldown's runtime, Vite's preload polyfill) enter a bundle under these virtual ids.
const HELPERS = /^\0(rolldown|vite)\//;
const BUNDLER = '\0bundler';

/** The names shipped() is given, one per bundle the app ships. */
export const BUNDLES = ['main/index.ts', 'preload/index.ts', 'renderer', 'worker'];

/** Libraries CPython's and Emscripten's builds link into pyodide.asm.wasm, each with its text in licences/. */
const LINKED = ['libffi', 'expat', 'mpdecimal', 'zlib', 'zstd', 'sqlite', 'libc++', 'libc++abi', 'compiler-rt'];

/** Also linked into pyodide.asm.wasm, but their licence texts are not in licences/ yet. */
export const UNNOTICED = [
  'HACL* (MIT)',
  'bzip2 1.0.6 (the bzip2 licence)',
  'liblzma from XZ Utils (public domain)',
  'Emscripten 5.0.3’s runtime (MIT and University of Illinois/NCSA)',
  'musl, Emscripten’s C library (MIT)',
  'the code CPython incorporates under other licences, which its Doc/license.rst lists',
];

/** Shared libraries a wheel vendors beside its own code, by file name: each one's text in licences/. */
const VENDORED = new Map([['libopenblas.so', 'openblas']]);
// A wheel's own Python extension modules, which its own licence covers.
const EXTENSION = /\.(cpython-[^/]+|abi3)\.so$/;
const SHARED = /\.libs\/[^/]+$|\.so(\.\d+)*$/;

/** The node_modules package folder a bundled file came from, BUNDLER for the bundler's helpers, or null for the app's own code. @param {string} id */
function origin(id) {
  if (HELPERS.test(id)) return BUNDLER;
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
      into.set(name, new Set(ids.map(origin).filter((dir) => dir !== null)));
    },
  };
}

/** @param {string} heading @param {string[]} texts */
const section = (heading, texts) => `${RULE}\n${heading}\n${RULE}\n\n${texts.map((t) => t.trim()).join('\n\n')}\n`;
/** @param {string} file */
const readText = (file) => readFile(file, 'utf8');
/** @param {string} file @returns {Promise<any>} */
const readJson = async (file) => JSON.parse(await readText(file));
/** @param {string} name */
const kept = (name) => readText(path.join(licences, `${name}.txt`));

/** @param {string} dir @returns {Promise<[string, string[]]>} */
async function npmPackage(dir) {
  const { name, version } = await readJson(path.join(dir, 'package.json'));
  const files = (await readdir(dir)).filter((f) => LICENCE.test(f)).sort();
  if (!files.length) throw new Error(`${name} ships in the app but has no licence file.`);
  return [`${name} ${version}`, await Promise.all(files.map((f) => readText(path.join(dir, f))))];
}

/** The wheel's heading and licence texts, and the names in licences/ of the libraries it vendors. @param {Uint8Array} bytes @returns {[string, string[], string[]]} */
function wheel(bytes) {
  /** @type {string[]} */
  const libraries = [];
  const files = unzipSync(bytes, {
    filter: ({ name }) => {
      if (SHARED.test(name) && !EXTENSION.test(name)) libraries.push(name);
      return /^[^/]+\.dist-info\/(METADATA$|licenses\/|(LICEN[CS]E|COPYING|NOTICE))/i.test(name);
    },
  });
  const metadata = Object.entries(files).find(([f]) => f.endsWith('.dist-info/METADATA'));
  if (!metadata) throw new Error('A wheel without METADATA.');
  /** @param {string} key */
  const field = (key) => new RegExp(`^${key}: (.+)$`, 'm').exec(strFromU8(metadata[1]).split('\n\n')[0] ?? '')?.[1];
  const heading = `${field('Name')} ${field('Version')}`;
  const licenceFiles = Object.entries(files).filter(([f]) => f !== metadata[0]).sort(([a], [b]) => a.localeCompare(b));
  if (!licenceFiles.length) throw new Error(`${field('Name')} ships in the app but has no licence file.`);
  const vendored = libraries.map((file) => {
    const name = VENDORED.get(path.posix.basename(file));
    if (!name) throw new Error(`${heading} ships ${file}, a library with no notice: add its licence text to licences/ and map it in VENDORED.`);
    return name;
  });
  return [heading, licenceFiles.map(([f, data]) => (licenceFiles.length > 1 ? `--- ${f}\n\n` : '') + strFromU8(data)), vendored];
}

/** The MIT texts of rolldown and of Vite itself, without the licences of what Vite bundles into its own CLI. */
async function bundlerSection() {
  const [{ version: rolldownVersion }, { version: viteVersion }] = await Promise.all([readJson(path.join(rolldown, 'package.json')), readJson(path.join(vite, 'package.json'))]);
  const [core, bundled] = (await readText(path.join(vite, 'LICENSE.md'))).split('\n# Licenses of bundled dependencies');
  if (bundled === undefined) throw new Error('Vite’s LICENSE.md no longer separates its own licence from its dependencies’.');
  return section(`rolldown ${rolldownVersion} and vite ${viteVersion} (their runtime helpers inside the bundles)`, [await readText(path.join(rolldown, 'LICENSE')), core ?? '']);
}

/** Writes web/THIRD-PARTY-NOTICES.txt from the package folders shipped() kept for every bundle. @param {Map<string, Set<string>>} bundles @param {string} web */
export async function writeNotices(bundles, web = path.join(desktop, 'out/web')) {
  const missing = BUNDLES.filter((name) => !bundles.has(name));
  if (missing.length) throw new Error(`The notices need every bundle; ${missing.join(', ')} has not been built.`);
  const dirs = new Set([...bundles.values()].flatMap((d) => [...d]));
  /** @type {Map<string, string[]>} */
  const npm = new Map();
  for (const dir of dirs) {
    if (dir === BUNDLER) continue;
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
    ...(dirs.has(BUNDLER) ? [await bundlerSection()] : []),
    section(`pyodide ${pyodideVersion}`, [await kept('MPL-2.0')]),
    section(`python ${info.python} (the standard library)`, [await kept('CPython')]),
    ...(await Promise.all(LINKED.map(async (name) => section(`${name} (linked into pyodide.asm.wasm)`, [await kept(name)])))),
    ...(await Promise.all(
      python.flatMap(([heading, texts, vendored]) => [
        Promise.resolve(section(heading, texts)),
        ...vendored.map(async (name) => section(`${name} (in ${heading})`, [await kept(name)])),
      ]),
    )),
    section('wooldridge (the sample datasets)', [await readText(path.join(desktop, '../../engine/ceteris_engine/samples/LICENSE.md'))]),
  ];
  const head = `Third-party notices for Ceteris. Ceteris itself is open source under the MIT licence.

Each section below is a third-party component that ships with the app, under its name (and version, where its package records one), followed by its licence text: the component's own licence files, or a copy kept with Ceteris's source whose first line says where it came from.

These also ship, linked into Pyodide's runtime (pyodide.asm.wasm), but their licence texts are not included here yet: ${UNNOTICED.join('; ')}.
`;
  await writeFile(path.join(web, 'THIRD-PARTY-NOTICES.txt'), [head, ...sections].join('\n'));
}
