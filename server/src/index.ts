import http from 'node:http';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { createApp } from './api/app.js';
import { attachSyncServer } from './sync/wsServer.js';
import { shutdownRooms } from './docs/docManager.js';
import { startWorker } from './ai/worker.js';
import { seedDemo } from './seed.js';

/**
 * One codebase, several services selected by MODE:
 *   api    - REST API + realtime sync server (they share the live documents)
 *   worker - async AI worker only
 *   all    - api + worker in one process (local dev / smallest deploy)
 */
async function main() {
  await migrate();
  let stopWorker: (() => void) | null = null;
  let server: http.Server | null = null;

  if (config.mode !== 'worker') {
    server = http.createServer(createApp());
    attachSyncServer(server);
    await new Promise<void>((r) => server!.listen(config.port, r));
    console.log(`[mirro] ${config.mode} listening on :${config.port} (instance ${config.instanceId}, eval hooks ${config.evalHooks ? 'on' : 'off'})`);
    if (config.seedDemo) await seedDemo().catch((e) => console.error('[seed] failed', e));
  }
  if (config.mode === 'worker' || config.mode === 'all') stopWorker = startWorker();

  const shutdown = async (sig: string) => {
    console.log(`[mirro] ${sig}: flushing documents`);
    stopWorker?.();
    server?.close();
    await shutdownRooms();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => { console.error(e); process.exit(1); });
