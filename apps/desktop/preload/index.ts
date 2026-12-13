// Sandboxed preload: window.ceteris forwards to main, which parses every message.
import type { AppEvent, CeterisApi, Channel } from '@ceteris/contracts';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const api: CeterisApi = {
  invoke: (channel: Channel, ...input: unknown[]) => ipcRenderer.invoke('ceteris', channel, input[0]) as Promise<never>,
  on(event: AppEvent, listener: (payload: never) => void) {
    // main is trusted: it builds each event's payload from the contracts.
    const forward = (_event: IpcRendererEvent, payload: unknown) => {
      listener(payload as never);
    };
    ipcRenderer.on(`ceteris:${event}`, forward);
    return () => ipcRenderer.off(`ceteris:${event}`, forward);
  },
};

contextBridge.exposeInMainWorld('ceteris', api);
