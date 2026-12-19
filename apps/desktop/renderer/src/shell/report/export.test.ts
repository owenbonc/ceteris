// The exported report carries its own copy of the tokens it uses: each must be the app's own value, so the file and the
// screen read the same (DESIGN.md).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const tokens = (file: string) =>
  Object.fromEntries([...readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name = '', value = '']) => [name, value.trim()]));

test('every token the exported report declares has tokens.css’s value, and it sets no colour or type size outside them', () => {
  const app = tokens('../../ui/tokens.css');
  const own = tokens('./export.css');
  expect(Object.keys(own).length).toBeGreaterThan(0);
  for (const [name, value] of Object.entries(own)) expect([name, value]).toEqual([name, app[name]]);
  const rules = readFileSync(new URL('./export.css', import.meta.url), 'utf8').replace(/:root\s*\{[^}]*\}/, '');
  expect(rules.match(/#[0-9a-f]{3,6}\b/gi)).toBeNull();
  expect(rules.match(/font(-size)?:[^;]*\b\d+px/g)).toBeNull();
});
