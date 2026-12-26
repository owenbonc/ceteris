import { describe, expect, test } from 'vitest';
import { keepingClipboard } from './clipboard';

type Forms = Record<string, Blob>;

const FIND_TEXT = 'electron application/findtext';

/** Electron's own rule: an item needs at least one type. */
class ClipboardItem {
  readonly types: string[];
  constructor(readonly forms: Forms) {
    this.types = Object.keys(forms);
    if (this.types.length === 0) throw new TypeError("Failed to construct 'ClipboardItem': at least one MIME type is required.");
  }
  getType(type: string) {
    return Promise.resolve(this.forms[type]);
  }
}

/** An app whose clipboard is this list, never the system's. As Electron's, an empty one reads as an item with no types, and an item read fetches its data late. */
function fakeApp(start: Forms[], { unreadable = false, broken = '' } = {}) {
  let held = start;
  const clipboard = {
    read: () =>
      unreadable
        ? Promise.reject(new Error('The clipboard cannot be read.'))
        : Promise.resolve(
            (held.length ? held : [{}]).map((forms, i) => ({
              types: Object.keys(forms),
              getType: (type: string) => {
                const data = held[i]?.[type];
                return data && type !== broken ? Promise.resolve(data) : Promise.reject(new Error(`No ${type}.`));
              },
            })),
          ),
    write: (items: ClipboardItem[]) => {
      // On macOS the text last searched for has a pasteboard of its own: writing it alone leaves the clipboard as it was.
      if (items.some((item) => item.types.some((type) => type !== FIND_TEXT))) held = items.map((item) => item.forms);
      return Promise.resolve();
    },
    clear: () => {
      held = [];
    },
  };
  const evaluate = (run: (electron: unknown, arg: unknown) => unknown, arg: unknown) => Promise.resolve(run({ clipboard, ClipboardItem }, arg));
  return {
    ceteris: { evaluate, evaluateHandle: evaluate } as unknown as Parameters<typeof keepingClipboard>[0],
    copy: () => clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<table>']), 'text/plain': new Blob(['Term']) })]),
    held: () => Promise.all(held.map(async (forms) => Object.fromEntries(await Promise.all(Object.entries(forms).map(async ([type, data]) => [type, await data.text()] as const))))),
  };
}

const text = { 'text/plain': new Blob(['mine']) };
const image = { 'image/png': new Blob(['pixels']) };
const page = { 'text/plain': new Blob(['mine']), 'text/html': new Blob(['<b>mine</b>']) };

describe.each<[string, Parameters<typeof fakeApp>, Record<string, string>[]]>([
  ['an empty clipboard', [[]], []],
  ['a clipboard with only the text last searched for', [[{ [FIND_TEXT]: new Blob(['wage']) }]], []],
  ['text', [[text]], [{ 'text/plain': 'mine' }]],
  ['an image', [[image]], [{ 'image/png': 'pixels' }]],
  ['several types', [[page]], [{ 'text/plain': 'mine', 'text/html': '<b>mine</b>' }]],
  ['several items', [[text, image]], [{ 'text/plain': 'mine' }, { 'image/png': 'pixels' }]],
  ['a clipboard that cannot be read', [[text], { unreadable: true }], []],
  ['several types, one of them unreadable', [[page], { broken: 'text/html' }], [{ 'text/plain': 'mine' }]],
])('%s', (_name, app, after) => {
  test('is empty until the copy and comes back after it', async () => {
    const { ceteris, copy, held } = fakeApp(...app);
    const during = await keepingClipboard(ceteris, async () => {
      expect(await held()).toEqual([]);
      await copy();
      return held();
    });
    expect(during).toEqual([{ 'text/html': '<table>', 'text/plain': 'Term' }]);
    expect(await held()).toEqual(after);
  });

  test('comes back when the body throws, and its error is the one reported', async () => {
    const { ceteris, copy, held } = fakeApp(...app);
    const failing = keepingClipboard(ceteris, async () => {
      await copy();
      throw new Error('The table is wrong.');
    });
    await expect(failing).rejects.toThrow('The table is wrong.');
    expect(await held()).toEqual(after);
  });
});
