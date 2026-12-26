import { readdirSync } from 'node:fs';

/** Each file's seconds on CI's Linux runner, to balance the shards by; a wrong one only makes them less even. */
export const SECONDS: Record<string, number> = {
  'check.e2e.ts': 243,
  'datasets.e2e.ts': 53,
  'engine.e2e.ts': 227,
  'estimand.e2e.ts': 39,
  'few-units.e2e.ts': 70,
  'file-reading.e2e.ts': 25,
  'instruments.e2e.ts': 57,
  'long-names.e2e.ts': 310,
  'menu.e2e.ts': 33,
  'model.e2e.ts': 13,
  'panel-long-names.e2e.ts': 28,
  'panel.e2e.ts': 51,
  'projects.e2e.ts': 101,
  'reading.e2e.ts': 28,
  'recipes.e2e.ts': 20,
  'report.e2e.ts': 24,
  'restore.e2e.ts': 1,
  'result-layout.e2e.ts': 13,
  'result.e2e.ts': 11,
  'shell-fold.e2e.ts': 55,
  'shell.e2e.ts': 41,
  'smoke.e2e.ts': 15,
  'update.e2e.ts': 6,
  'whole-project.e2e.ts': 46,
  'wide-table.e2e.ts': 4,
};
const UNMEASURED = 50;

export const e2eFiles = (dir = import.meta.dirname) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.e2e.ts'));

/**
 * The files of one shard, such as 2/5. Playwright's own shards hold equal numbers of tests, which take from 0.2 to 45
 * seconds; these hold about equal time, each file going to the lightest shard so far, longest first.
 */
export function shardFiles(shard: string, files: string[]): string[] {
  const [index, total] = (/^(\d+)\/(\d+)$/.exec(shard) ?? []).slice(1).map(Number);
  if (!index || !total || index > total) throw new Error(`${shard} isn’t a shard: write 1/5 for the first of five`);
  const seconds = (file: string) => SECONDS[file] ?? UNMEASURED;
  const shards = Array.from({ length: total }, () => ({ load: 0, files: [] as string[] }));
  for (const file of files.toSorted((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    const lightest = shards.reduce((least, next) => (next.load < least.load ? next : least));
    lightest.load += seconds(file);
    lightest.files.push(file);
  }
  return shards.flatMap(({ files }, i) => (i === index - 1 ? files : []));
}
