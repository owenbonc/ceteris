// Where the Anthropic API key is kept (rule 9): encrypted with the system keychain in a file only main reads, or in memory
// for the tests. Nothing here writes the key as plain text, and no error or message names it.
import type { SafeStorage } from 'electron';
import { access, readFile, rm } from 'node:fs/promises';
import { isMissing, serial, writeAtomic } from '../projects/files';

/**
 * available: whether the system offers keychain encryption, without which nothing is saved; read: null when there is no
 * key to use; missing: whether none is saved, which one that can't be read just now still is.
 */
export type KeyStore = {
  available: () => boolean;
  read: () => Promise<string | null>;
  missing: () => Promise<boolean>;
  save: (key: string) => Promise<void>;
  forget: () => Promise<void>;
};

/* eslint-disable @typescript-eslint/no-deprecated --
   With no keychain on Linux, safeStorage's async calls say encryption is available and encrypt with a key built into
   Chromium, which protects nothing (seen on Electron 45.7.0). Only the calls they replace refuse. */
export function keychainStore(file: string, safeStorage: SafeStorage): KeyStore {
  return {
    available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    read: () =>
      serial(file, async () => {
        try {
          return safeStorage.decryptString(await readFile(file));
        } catch {
          // None saved, or one the disk or the keychain won't give (a new keychain, a copied folder): the user can paste it again.
          return null;
        }
      }),
    missing: () => serial(file, () => access(file).then(() => false, isMissing)),
    save: (key) => serial(file, () => writeAtomic(file, safeStorage.encryptString(key))),
    forget: () => serial(file, () => rm(file, { force: true })),
  };
}
/* eslint-enable @typescript-eslint/no-deprecated */

/** The tests' store: CI has no keychain (P3.12). */
export function memoryStore(): KeyStore {
  let saved: string | null = null;
  return {
    available: () => true,
    read: () => Promise.resolve(saved),
    missing: () => Promise.resolve(saved === null),
    save: (key) => {
      saved = key;
      return Promise.resolve();
    },
    forget: () => {
      saved = null;
      return Promise.resolve();
    },
  };
}
