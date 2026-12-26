// asks.jsonl (P3.9): every ask of a project, beside log.jsonl in its working copy, two lines an ask.
import { ask, askLine, type Ask, type AskLine } from '@ceteris/contracts';
import path from 'node:path';
import { appendLines, parseLines, parseValue, readText, wholeLines } from './files';

export type AsksFiles = {
  /** Appends, then fsyncs before resolving: an ask goes only once its sent line is on disk (P3-6). */
  append: (projectId: string, lines: AskLine[]) => Promise<void>;
  /** Every ask in the order it went, each with how it ended when its second line is there; none when the file is missing. */
  read: (projectId: string) => Promise<Ask[]>;
};

/**
 * asks.jsonl's asks in the order they went. Each line is checked, then each ask its lines make together: only that shows
 * an answer is to its own job.
 */
export function parseAsks(text: string): Ask[] {
  const asks = new Map<string, unknown>();
  for (const line of parseLines(askLine, text, 'asks.jsonl')) {
    if (line.type === 'sent') {
      const sent: Omit<typeof line, 'type'> & { type?: 'sent' } = { ...line };
      delete sent.type;
      asks.set(line.id, sent);
    } else {
      const sent = asks.get(line.id);
      if (sent) asks.set(line.id, { ...sent, ended: line.ended });
    }
  }
  return [...asks.values()].map((merged, index) => parseValue(ask, merged, `Ask ${String(index + 1)} of asks.jsonl`));
}

/** dir: a project id's working copy folder, as workingCopies gives it. */
export function asksFiles(dir: (projectId: string) => string): AsksFiles {
  const file = (projectId: string) => path.join(dir(projectId), 'asks.jsonl');
  return {
    append: async (projectId, lines) => appendLines(file(projectId), lines),
    read: async (projectId) => parseAsks(wholeLines((await readText(file(projectId))) ?? '')),
  };
}
