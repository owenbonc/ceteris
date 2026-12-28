import { expect, test } from 'vitest';

const at = (path: string, from = 'file:///src/state/') => new URL(path, from).href;
/** Every module of the renderer by its place from this folder: a ring can leave the store and come back, as ui reads it too. */
const sources = new Map(Object.entries(import.meta.glob<string>('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })).map(([path, source]) => [at(path), source]));

/** The modules a file imports by path, types included. */
const importsOf = (file: string): string[] =>
  [...(sources.get(file) ?? '').matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]*)['"]/g)].flatMap(([, path = '']) =>
    [`${path}.ts`, `${path}.tsx`, `${path}/index.ts`].map((f) => at(f, file)).filter((f) => sources.has(f)),
  );

const clear = new Set<string>();
/** The first ring of imports a file leads into, in order; null when every way from it ends. */
function ringFrom(file: string, way: string[] = []): string[] | null {
  if (way.includes(file)) return [...way.slice(way.indexOf(file)), file];
  if (clear.has(file)) return null;
  for (const next of importsOf(file)) {
    const ring = ringFrom(next, [...way, file]);
    if (ring) return ring;
  }
  clear.add(file);
  return null;
}

test('the store’s parts import one way, so each loads without the others that stand on it', () => {
  expect(ringFrom(at('./index.ts'))).toBeNull();
  const parts = [...sources.keys()].filter((file) => file.startsWith(at('.')) && !file.includes('.test.'));
  expect(parts.filter((file) => !clear.has(file))).toEqual([]);
  expect(clear).toContain(at('../ui/name.tsx'));
});
