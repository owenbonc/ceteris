import type { ElectronApplication } from '@playwright/test';

/** Runs body, which may use the system clipboard, then puts back what the person at the machine had on it, whether or not body throws. */
export async function keepingClipboard<T>(ceteris: Pick<ElectronApplication, 'evaluate' | 'evaluateHandle'>, body: () => Promise<T>): Promise<T> {
  const saved = await ceteris.evaluateHandle(async ({ clipboard, ClipboardItem }) => {
    // An empty clipboard reads as an item with no types, which no ClipboardItem can be made from; one that can't be read has nothing to put back.
    const items = await clipboard.read().catch(() => []);
    const kept = await Promise.all(
      items.map(async (item) => {
        // Read each form now: the items clipboard.read() returns fetch their data lazily, after the copy has replaced it.
        const forms = await Promise.allSettled(item.types.map(async (type) => [type, await item.getType(type)] as const));
        return forms.flatMap((form) => (form.status === 'fulfilled' ? [form.value] : []));
      }),
    );
    return kept.filter((forms) => forms.length > 0).map((forms) => new ClipboardItem(Object.fromEntries(forms)));
  });
  try {
    return await body();
  } finally {
    await ceteris.evaluate(async ({ clipboard }, items) => {
      if (items.length) await clipboard.write(items);
      else clipboard.clear();
    }, saved);
  }
}
