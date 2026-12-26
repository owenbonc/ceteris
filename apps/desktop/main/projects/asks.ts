// asks.jsonl (P3.9): every ask of a project, beside log.jsonl in its working copy, two lines an ask.
import type { Ask, AskLine } from '@ceteris/contracts';

export type AsksFiles = {
  /** Appends, then fsyncs before resolving: an ask goes only once its sent line is on disk (P3-6). */
  append: (projectId: string, lines: AskLine[]) => Promise<void>;
  /** Every ask in the order it went, each with how it ended when its second line is there; none when the file is missing. */
  read: (projectId: string) => Promise<Ask[]>;
};

/** dir: a project id's working copy folder, as workingCopies gives it. */
export function asksFiles(_dir: (projectId: string) => string): AsksFiles {
  return {
    append: () => Promise.reject(new Error('not implemented: asksFiles.append')),
    read: () => Promise.reject(new Error('not implemented: asksFiles.read')),
  };
}
