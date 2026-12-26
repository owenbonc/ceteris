// The one IPC entry point: every message is parsed with its channel's schema before a handler sees it, and every answer
// before the renderer does, so no hidden number crosses back (rule 5).
import { channels, type Channel, type ChannelInput, type ChannelOutput } from '@ceteris/contracts';
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { inWords } from './projects/files';

export type Handler<C extends Channel> = (input: ChannelInput<C>) => Promise<ChannelOutput<C>> | ChannelOutput<C>;
export type Handlers = { [C in Channel]: Handler<C> };

const channel = z.enum(Object.keys(channels) as [Channel, ...Channel[]]);
// Typed per channel, so a channel's parsed input is known to fit its handler.
const schemas: { [C in Channel]: { input: z.ZodType<ChannelInput<C>>; output: z.ZodType<ChannelOutput<C>> } } = channels;

export async function call<C extends Channel>(handlers: Pick<Handlers, C>, name: C, input: unknown): Promise<ChannelOutput<C>> {
  const parsed = schemas[name].input.parse(input);
  let answer: unknown;
  try {
    answer = await handlers[name](parsed);
  } catch (error) {
    // A handler words what it does to the user's files, so what is left is Ceteris's own (5.11).
    throw inWords(error, 'update its own records');
  }
  return schemas[name].output.parse(answer);
}

/** Answers the preload's invoke, only for the app's own page. */
export function serve(handlers: Handlers): void {
  ipcMain.handle('ceteris', (event: IpcMainInvokeEvent, name: unknown, input: unknown) => {
    if (!event.senderFrame?.url.startsWith('app://ceteris/')) throw new Error('IPC from outside the app.');
    return call(handlers, channel.parse(name), input);
  });
}
