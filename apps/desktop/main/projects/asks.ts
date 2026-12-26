// asks.jsonl (P3.9): every ask of a project, beside log.jsonl in its working copy, two lines an ask.
import { askLine, type Ask, type AskLine } from '@ceteris/contracts';
import path from 'node:path';
import { appendLines, parseLines, readText, wholeLines } from './files';

export type AsksFiles = {
  /** Appends, then fsyncs before resolving: an ask goes only once its sent line is on disk (P3-6). */
  append: (projectId: string, lines: AskLine[]) => Promise<void>;
  /** Every ask in the order it went, each with how it ended when its second line is there; none when the file is missing. */
  read: (projectId: string) => Promise<Ask[]>;
};

export const parseAsks = (text: string): AskLine[] => parseLines(askLine, text, 'asks.jsonl');

function merged(lines: AskLine[]): Ask[] {
  const asks = new Map<string, Ask>();
  for (const line of lines) {
    if (line.type === 'sent') {
      const sent: Ask & { type?: 'sent' } = { ...line };
      delete sent.type;
      asks.set(line.id, sent);
    } else {
      const sent = asks.get(line.id);
      if (sent) asks.set(line.id, { ...sent, ended: line.ended });
    }
  }
  return [...asks.values()];
}

/** dir: a project id's working copy folder, as workingCopies gives it. */
export function asksFiles(dir: (projectId: string) => string): AsksFiles {
  const file = (projectId: string) => path.join(dir(projectId), 'asks.jsonl');
  return {
    append: async (projectId, lines) => appendLines(file(projectId), lines),
    read: async (projectId) => merged(parseAsks(wholeLines((await readText(file(projectId))) ?? ''))),
  };
}
