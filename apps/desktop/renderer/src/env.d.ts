/// <reference types="vite/client" />
import type { CeterisApi } from '@ceteris/contracts';

declare global {
  interface Window {
    /** The preload's IPC API; main parses every message. */
    ceteris: CeterisApi;
  }
}
