// The app's fixed instructions to Claude for each job, which What was sent shows beside the content (P3.9, P3.10).
import type { AskJob } from '@ceteris/contracts';

export function instructionsFor(_job: AskJob): string {
  throw new Error('not implemented: instructionsFor');
}
