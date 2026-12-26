// The project as the UI holds it and recipe.json stores it (SPEC §9).
import { z } from 'zod';
import { suggestion } from './ask';
import { cleanBlock, dataset, datasetStep, isoTime, run, sha256, termRecipe, thread } from './model';

const name = z.string().min(1);

export const project = z.strictObject({
  id: name,
  name,
  createdAt: isoTime,
  track: z.enum(['data-first', 'question-first']),
  workflow: z.literal('regression'),
  datasets: z.array(dataset),
  pipelines: z.record(sha256, z.array(cleanBlock)),
  recipes: z.record(sha256, z.array(termRecipe)),
  threads: z.array(thread),
  // The Datasets steps reached, per dataset hash (4.2).
  reached: z.record(sha256, z.array(datasetStep)),
  runs: z.array(run),
  // This project's AI autofill switch (P3.1).
  ai: z.boolean(),
  // Those waiting for the user, and the points and concerns kept (P3.3): nothing else reads them.
  suggestions: z.array(suggestion),
});
export type Project = z.infer<typeof project>;
