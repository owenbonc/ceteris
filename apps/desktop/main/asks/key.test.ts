import type { SafeStorage } from 'electron';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { keychainStore } from './key';

const KEY = 'sk-ant-fake-0123456789-WXYZ';
const platform = process.platform;
const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });

/** A keychain that scrambles, and refuses as Electron's does when there is none or the bytes aren't its own. */
function keychain({ available = true, backend = 'gnome_libsecret' } = {}) {
  const flip = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0xa5));
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text: string) => Buffer.concat([Buffer.from('v11'), flip(Buffer.from(text))]),
    decryptString: (bytes: Buffer) => {
      if (bytes.subarray(0, 3).toString() !== 'v11') throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      return flip(bytes.subarray(3)).toString();
    },
  } as unknown as SafeStorage;
}

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-key-'));
  file = path.join(dir, 'anthropic-key');
});
afterEach(() => {
  onPlatform(platform);
});

test('a saved key is there after a restart, and nothing on disk holds its characters', async () => {
  await keychainStore(file, keychain()).save(KEY);
  expect(await keychainStore(file, keychain()).read()).toBe(KEY);
  expect(await readdir(dir)).toEqual(['anthropic-key']);
  const onDisk = await readFile(file, 'latin1');
  for (let i = 0; i + 6 <= KEY.length; i += 1) expect(onDisk).not.toContain(KEY.slice(i, i + 6));
});

test('forgetting removes the file, and forgetting again changes nothing', async () => {
  const store = keychainStore(file, keychain());
  await store.save(KEY);
  await store.forget();
  await store.forget();
  expect(await store.read()).toBeNull();
  expect(await store.missing()).toBe(true);
  expect(await readdir(dir)).toEqual([]);
});

test.each([
  ['the keychain can’t open', () => writeFile(file, 'written by another keychain')],
  ['the disk won’t give up', () => mkdir(file)],
  ['the disk can’t look for', () => writeFile(file, '').then(() => path.join(file, 'under-a-file'))],
])('a file %s reads as no key, and isn’t missing', async (_, leave) => {
  const store = keychainStore((await leave()) ?? file, keychain());
  expect(await store.read()).toBeNull();
  expect(await store.missing()).toBe(false);
});

test.each([
  ['linux', { available: true, backend: 'gnome_libsecret' }, true],
  ['linux', { available: true, backend: 'basic_text' }, false],
  ['linux', { available: false, backend: 'gnome_libsecret' }, false],
  ['darwin', { available: true }, true],
  ['darwin', { available: false }, false],
  ['win32', { available: true }, true],
] as const)('on %s with %o a key can be saved: %s', (on, offered, expected) => {
  onPlatform(on);
  expect(keychainStore(file, keychain(offered)).available()).toBe(expected);
});
