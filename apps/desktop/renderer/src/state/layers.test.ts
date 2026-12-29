import { expect, test } from 'vitest';

/** The store's parts, each standing only on those before it. */
const ORDER = ['store', 'failure', 'writes', 'engine', 'library', 'datasets', 'runs', 'session', 'index'];

const at = (path: string, from = 'file:///src/state/') => new URL(path, from).href;
const sources = new Map(Object.entries(import.meta.glob<string>('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })).map(([path, source]) => [at(path), source]));

const importsOf = (file: string): string[] =>
  [...(sources.get(file) ?? '').matchAll(/\b(?:from|import)\s*\(?\s*['"](\.[^'"]*)['"]/g)].flatMap(([, path = '']) => {
    const bare = path.replace(/(\/|\.js)$/, '');
    return [`${bare}.ts`, `${bare}.tsx`, `${bare}/index.ts`].map((f) => at(f, file)).filter((f) => sources.has(f));
  });

/** Every module a file stands on, itself too when a ring leads back to it, by way of ui as well: ui reads the store. */
function standsOn(file: string, found = new Set<string>()): Set<string> {
  for (const next of importsOf(file)) {
    if (found.has(next)) continue;
    found.add(next);
    standsOn(next, found);
  }
  return found;
}

test.each(ORDER.map((part, i) => [part, ORDER.slice(0, i)] as const))('%s stands only on the parts before it, so it loads without the others', (part, before) => {
  const parts = [...standsOn(at(`${part}.ts`))].filter((file) => file.startsWith(at('.')));
  expect(parts.filter((file) => !before.some((name) => file === at(`${name}.ts`)))).toEqual([]);
});

test('every part of the store has its place in the order, and what session takes from ui is followed', () => {
  expect([...sources.keys()].filter((file) => file.startsWith(at('.')) && !file.includes('.test.')).sort()).toEqual(ORDER.map((part) => at(`${part}.ts`)).sort());
  expect(standsOn(at('session.ts'))).toContain(at('../ui/buttons.tsx'));
});
