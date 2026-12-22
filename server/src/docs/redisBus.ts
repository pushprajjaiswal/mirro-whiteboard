import { Redis } from 'ioredis';
import { config } from '../config.js';

/**
 * Optional Redis pub/sub so several server instances can serve the same board.
 * Every Yjs update / awareness update made on one instance is published on
 * `mirro:board:<id>`; other instances that have the board loaded apply it locally
 * and forward it to their own websocket clients. Only the originating instance
 * persists an update, so the database never sees duplicates (they'd be harmless anyway).
 */
type Handler = (kind: 'u' | 'a', data: Uint8Array) => void;

let pub: Redis | null = null;
let sub: Redis | null = null;
const handlers = new Map<string, Handler>();

export function redisEnabled() { return !!config.redisUrl; }

function init() {
  if (!config.redisUrl || pub) return;
  pub = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  sub = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  pub.on('error', (e) => console.error('[redis pub]', e.message));
  sub.on('error', (e) => console.error('[redis sub]', e.message));
  sub.on('messageBuffer', (channel: Buffer, message: Buffer) => {
    const boardId = channel.toString().slice('mirro:board:'.length);
    const h = handlers.get(boardId);
    if (!h) return;
    // Frame: [instanceIdLen][instanceId][kind byte][payload]
    const idLen = message[0];
    const from = message.subarray(1, 1 + idLen).toString();
    if (from === config.instanceId) return; // our own echo
    const kind = String.fromCharCode(message[1 + idLen]) as 'u' | 'a';
    h(kind, new Uint8Array(message.subarray(2 + idLen)));
  });
}

export async function subscribeBoard(boardId: string, h: Handler) {
  init();
  if (!sub) return;
  handlers.set(boardId, h);
  await sub.subscribe(`mirro:board:${boardId}`);
}

export async function unsubscribeBoard(boardId: string) {
  handlers.delete(boardId);
  if (sub) await sub.unsubscribe(`mirro:board:${boardId}`);
}

export function publish(boardId: string, kind: 'u' | 'a', data: Uint8Array) {
  if (!pub) return;
  const id = Buffer.from(config.instanceId);
  const frame = Buffer.concat([Buffer.from([id.length]), id, Buffer.from(kind), Buffer.from(data)]);
  pub.publish(`mirro:board:${boardId}`, frame).catch((e) => console.error('[redis publish]', e.message));
}
