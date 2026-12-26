import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { e2eFiles, SECONDS, shardFiles } from './shards';

test('the shards together run every end-to-end file exactly once, one with no measured time too', () => {
  const files = [...e2eFiles(), 'unmeasured.e2e.ts'];
  const shards = ['1/5', '2/5', '3/5', '4/5', '5/5'].flatMap((shard) => shardFiles(shard, files));
  expect(files).toContain('check.e2e.ts');
  expect(shards.sort()).toEqual(files.sort());
});

test('a file in a subfolder is found, as Playwright finds it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shards-'));
  try {
    mkdirSync(path.join(dir, 'sub'));
    writeFileSync(path.join(dir, 'sub', 'later.e2e.ts'), '');
    expect(e2eFiles(dir)).toEqual([path.join('sub', 'later.e2e.ts')]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the slowest files go to different shards', () => {
  const files = ['a.e2e.ts', 'check.e2e.ts', 'engine.e2e.ts', 'long-names.e2e.ts'];
  expect(shardFiles('1/3', files)).toEqual(['long-names.e2e.ts']);
  expect(shardFiles('2/3', files)).toEqual(['check.e2e.ts']);
  expect(shardFiles('3/3', files)).toEqual(['engine.e2e.ts', 'a.e2e.ts']);
});

test('every measured time is of a file that exists', () => {
  expect(e2eFiles()).toEqual(expect.arrayContaining(Object.keys(SECONDS)));
});

test.each(['', '0/5', '6/5', '1/0', '2', '1/5x'])('“%s” is an error, never an empty or whole suite', (shard) => {
  expect(() => shardFiles(shard, ['check.e2e.ts'])).toThrow('isn’t a shard');
});
