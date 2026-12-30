import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const root = path.join(import.meta.dirname, '..');

// Their tests are in the boncstack skill's repo, so an edit made here would go untested.
it('the scripts shared with the boncstack skill are its own, unedited', () => {
  const list = readFileSync(path.join(root, 'scripts/shared.sha256'), 'utf8').trim().split('\n');
  for (const line of list) {
    const [sum, file = ''] = line.split('  ');
    expect(createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex'), file).toBe(sum);
  }
});
