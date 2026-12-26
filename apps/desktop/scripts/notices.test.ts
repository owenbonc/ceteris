import { strToU8, zipSync } from 'fflate';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { BUNDLES, shipped, writeNotices } from './notices.mjs';

let web: string;
beforeEach(async () => {
  web = await mkdtemp(path.join(tmpdir(), 'ceteris-notices-'));
  await mkdir(path.join(web, 'pyodide'));
});
afterEach(async () => {
  await rm(web, { recursive: true, force: true });
});

/** A wheel named name, holding a licence and the given other files. */
async function addWheel(name: string, files: string[]) {
  const info = `${name}-1.0.dist-info`;
  const zip = zipSync({
    [`${info}/METADATA`]: strToU8(`Metadata-Version: 2.1\nName: ${name}\nVersion: 1.0\n\nAbout ${name}.`),
    [`${info}/LICENSE.txt`]: strToU8(`${name}'s own licence`),
    ...Object.fromEntries(files.map((f) => [f, strToU8('binary')])),
  });
  await writeFile(path.join(web, 'pyodide', `${name}-1.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl`), zip);
}

/** The bundles as shipped() keeps them, the renderer's holding these module ids. */
function bundles(renderer: string[] = []) {
  const into = new Map<string, Set<string>>();
  for (const name of BUNDLES) {
    const plugin = shipped(name, into) as unknown as { generateBundle: (this: unknown, options: unknown, bundle: unknown) => void };
    const moduleIds = name === 'renderer' ? renderer : [];
    plugin.generateBundle.call({ environment: { config: { root: web } } }, {}, { 'index.js': { type: 'chunk', moduleIds } });
  }
  return into;
}

const notices = () => readFile(path.join(web, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
const headings = (text: string) => [...text.matchAll(/^={80}\n(.+)\n={80}$/gm)].map(([, heading]) => heading ?? '');

describe('THIRD-PARTY-NOTICES.txt', () => {
  test('gives the library a wheel vendors in its .libs folder its own section, with where its text came from', async () => {
    await addWheel('scipy', ['scipy/linalg/_flapack.cpython-314-wasm32-emscripten.so', 'scipy.libs/libopenblas.so']);
    await writeNotices(bundles(), web);
    const text = await notices();
    expect(headings(text)).toContain('openblas (in scipy 1.0)');
    expect(text).toMatch(/Source: the OpenBLAS and LAPACK entries of LICENSE.txt in SciPy/);
    expect(text).toMatch(/Copyright \(c\) 2011-2014, The OpenBLAS Project/);
  });

  test('fails the build when a wheel ships a library no notice is mapped to, naming it', async () => {
    await addWheel('scipy', ['scipy.libs/libopenblas.so', 'scipy.libs/libgfortran.so.5']);
    await expect(writeNotices(bundles(), web)).rejects.toThrow(/scipy 1\.0 ships scipy\.libs\/libgfortran\.so\.5/);
  });

  test('fails the build on a shared library outside a .libs folder that is not an extension module', async () => {
    await addWheel('numpy', ['numpy/_core/_multiarray_umath.cpython-314-wasm32-emscripten.so', 'numpy/libextra.so']);
    await expect(writeNotices(bundles(), web)).rejects.toThrow(/numpy 1\.0 ships numpy\/libextra\.so/);
  });

  test('has a section, with its source, for each library Pyodide links into pyodide.asm.wasm', async () => {
    await writeNotices(bundles(), web);
    const text = await notices();
    const linked = headings(text).filter((h) => h.endsWith('(linked into pyodide.asm.wasm)'));
    expect(linked.map((h) => h.split(' ')[0])).toEqual([
      'libffi', 'expat', 'mpdecimal', 'hacl', 'zlib', 'bzip2', 'liblzma', 'zstd', 'sqlite', 'emscripten', 'musl', 'libc++', 'libc++abi', 'compiler-rt',
    ]);
    for (const heading of linked) expect(text.split(`${heading}\n${'='.repeat(80)}\n\n`)[1]).toMatch(/^Source: /);
  });

  test('lists nothing as shipped without its text, and gives Python the code CPython incorporates', async () => {
    await writeNotices(bundles(), web);
    const text = await notices();
    const head = text.split(`\n${'='.repeat(80)}\n`)[0] ?? '';
    expect(head).not.toMatch(/not included/);
    const python = text.split(/^python \S+ \(the standard library\)\n={80}\n\n/m)[1]?.split(`\n${'='.repeat(80)}\n`)[0] ?? '';
    expect(python).toMatch(/Licenses and Acknowledgements for Incorporated Software/);
  });

  test('takes a package’s text from licences/ only where it is known to carry none, and fails the build on any other', async () => {
    const packaged = async (name: string) => {
      const dir = path.join(web, 'node_modules', name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
      return path.join(dir, 'index.js');
    };
    await writeNotices(bundles([await packaged('standardwebhooks')]), web);
    expect(await notices()).toMatch(/^standardwebhooks 1\.0\.0\n={80}\n\nSource: .+\n\nThe MIT License\n\nCopyright \(c\) 2023 Svix/m);
    await expect(writeNotices(bundles([await packaged('unknown')]), web)).rejects.toThrow('unknown ships in the app but has no licence file.');
  });

  test('has one section for the bundler’s runtime helpers when a bundle holds them', async () => {
    await writeNotices(bundles(['\0rolldown/runtime.js', '\0vite/modulepreload-polyfill.js']), web);
    const text = await notices();
    const helpers = headings(text).filter((h) => /rolldown|vite/.test(h));
    expect(helpers).toHaveLength(1);
    expect(helpers[0]).toMatch(/^rolldown \S+ and vite \S+ \(their runtime helpers inside the bundles\)$/);
    expect(text).toMatch(/Copyright \(c\) 2024-present VoidZero Inc\. & Contributors/);
    expect(text).toMatch(/Copyright \(c\) 2019-present, VoidZero Inc\. and Vite contributors/);
    expect(text).not.toMatch(/Licenses of bundled dependencies/);
  });

  test('names the bundle it still needs instead of writing a partial file', async () => {
    const partial = bundles();
    partial.delete('worker');
    await expect(writeNotices(partial, web)).rejects.toThrow(/worker/);
  });
});
