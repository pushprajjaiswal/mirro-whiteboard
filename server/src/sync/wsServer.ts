import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { userFromToken } from '../auth.js';
import { atLeast, boardRole } from '../permissions.js';
import { getRoom, MSG_AWARENESS, MSG_SYNC, type BoardRoom, type Conn } from '../docs/docManager.js';

/**
 * Realtime sync endpoint: ws(s)://host/sync/<boardId>?token=<jwt>
 * Speaks the standard y-websocket wire protocol (sync step1/step2/update + awareness)
 * so the browser can use the stock WebsocketProvider. Permissions are enforced here:
 * viewers and commenters may *read* the document and share presence, but any document
 * update they send is dropped and never reaches the CRDT.
 */
export function attachSyncServer(server: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 20 * 1024 * 1024 });

  server.on('upgrade', async (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/sync')) return; // not ours; let other handlers (e.g. Vite HMR) take it
    const m = url.pathname.match(/^\/sync\/([0-9a-f-]{36})$/i);
    if (!m) {
      // It IS ours (the /sync prefix matched) but the board id is malformed: refuse now
      // instead of leaving the upgrade hanging until the client's own connect timeout.
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const boardId = m[1];
    const user = await userFromToken(url.searchParams.get('token'));
    const role = user ? await boardRole(user.id, boardId) : null;
    if (!user || !role) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // `noServer: true` means `ws` never fires its own 'connection' event unless we
      // emit it ourselves -- without this, the keep-alive listener below never attaches,
      // every socket's `alive` entry stays unset, and the first ping tick (30s) treats
      // every connection as dead and terminates it.
      wss.emit('connection', ws, req);
      void onConnection(ws, boardId, user.id, !atLeast(role, 'editor'));
    });
  });

  // Keep-alive: drop sockets that stop answering pings (e.g. a closed laptop lid).
  const alive = new WeakMap<WebSocket, boolean>();
  wss.on('connection', (ws) => { alive.set(ws, true); ws.on('pong', () => alive.set(ws, true)); });
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!alive.get(ws)) return ws.terminate();
      alive.set(ws, false);
      ws.ping();
    });
  }, 30_000);
  wss.on('close', () => clearInterval(interval));
  return wss;
}

async function onConnection(ws: WebSocket, boardId: string, userId: string, readonly: boolean) {
  ws.binaryType = 'arraybuffer';
  // Buffer messages that arrive while the board loads from the database.
  const early: ArrayBuffer[] = [];
  const bufferEarly = (d: ArrayBuffer) => early.push(d);
  ws.on('message', bufferEarly);

  let room: BoardRoom;
  try {
    room = await getRoom(boardId);
  } catch (e) {
    console.error('[sync] failed to load board', boardId, e);
    ws.close(1011, 'load failed');
    return;
  }
  const conn: Conn = { ws, userId, readonly, awarenessIds: new Set() };
  room.addConn(conn);
  ws.off('message', bufferEarly);
  ws.on('message', (d: ArrayBuffer) => handleMessage(room, conn, new Uint8Array(d)));
  ws.on('close', () => room.removeConn(conn));
  ws.on('error', () => ws.close());

  // Kick off sync: send our state vector (step 1) and current presence.
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeSyncStep1(enc, room.doc);
  ws.send(encoding.toUint8Array(enc));
  const states = room.awareness.getStates();
  if (states.size > 0) {
    const a = encoding.createEncoder();
    encoding.writeVarUint(a, MSG_AWARENESS);
    encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(states.keys())));
    ws.send(encoding.toUint8Array(a));
  }
  for (const d of early) handleMessage(room, conn, new Uint8Array(d));
}

function handleMessage(room: BoardRoom, conn: Conn, data: Uint8Array) {
  try {
    const decoder = decoding.createDecoder(data);
    const encoder = encoding.createEncoder();
    const type = decoding.readVarUint(decoder);
    if (type === MSG_SYNC) {
      encoding.writeVarUint(encoder, MSG_SYNC);
      if (conn.readonly) {
        const sub = decoding.readVarUint(decoder);
        // Read-only clients may ask for state (step 1) but cannot push edits (step 2 / update).
        if (sub === syncProtocol.messageYjsSyncStep1) syncProtocol.readSyncStep1(decoder, encoder, room.doc);
        else return;
      } else {
        syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn);
      }
      if (encoding.length(encoder) > 1) conn.ws.send(encoding.toUint8Array(encoder));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), conn);
    }
  } catch (e) {
    console.error('[sync] bad message', e);
  }
}
