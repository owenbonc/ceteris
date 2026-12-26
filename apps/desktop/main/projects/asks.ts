// asks.jsonl (P3.9): every ask of a project, beside log.jsonl in its working copy, two lines an ask.
import { ask, askLine, type Ask, type AskLine } from '@ceteris/contracts';
import path from 'node:path';
import { appendLines, parseLines, parseValue, readText, wholeLines } from './files';

/** The project named isn’t the open one, or no longer is: a close or a Save As, which gives it a new id, came first. */
export class ProjectNotOpen extends Error {
  override name = 'ProjectNotOpen';
  constructor() {
    super('That project isn’t open.');
  }
}

export type AsksFiles = {
  /**
   * Appends, then fsyncs before resolving: an ask goes only once its sent line is on disk (P3-6). Lines the file couldn't
   * be read back with are refused, and none of them is written.
   */
  append: (projectId: string, lines: AskLine[]) => Promise<void>;
  /** Every ask in the order it went, each with how it ended when its second line is there; none when the file is missing. */
  read: (projectId: string) => Promise<Ask[]>;
};

/**
 * asks.jsonl's asks in the order they went. Each line is checked, then the ask it makes with its sent line: only that shows
 * an answer is to its own job, and an ending is of an ask that went. A line that repeats an ask's sent or its ending changes nothing.
 */
export function parseAsks(text: string): Ask[] {
  const asks = new Map<string, Ask>();
  parseLines(askLine, text, 'asks.jsonl').forEach((line, index) => {
    const known = asks.get(line.id);
    if (line.type === 'sent') {
      const sent: Omit<typeof line, 'type'> & { type?: 'sent' } = { ...line };
      delete sent.type;
      if (!known) asks.set(line.id, sent);
    } else {
      const merged = parseValue(ask, { ...known, ended: line.ended }, `The ask line ${String(index + 1)} of asks.jsonl ends`);
      if (!known?.ended) asks.set(line.id, merged);
    }
  });
  return [...asks.values()];
}

function checkReadable(text: string): void {
  try {
    parseAsks(text);
  } catch (cause) {
    throw new Error('Ceteris can’t record this ask: with it, asks.jsonl couldn’t be read back.', { cause });
  }
}

/** dir: a project id's working copy folder, as workingCopies gives it. */
export function asksFiles(dir: (projectId: string) => string): AsksFiles {
  const file = (projectId: string) => path.join(dir(projectId), 'asks.jsonl');
  return {
    append: async (projectId, lines) => appendLines(file(projectId), lines, checkReadable),
    read: async (projectId) => parseAsks(wholeLines((await readText(file(projectId))) ?? '')),
  };
}
