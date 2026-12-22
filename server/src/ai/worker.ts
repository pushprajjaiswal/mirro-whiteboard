import { config } from '../config.js';
import { one, query } from '../db.js';
import { loadDocState } from '../docs/persistence.js';
import { listObjects } from '../docs/model.js';
import { applyAiEdit } from './apply.js';
import { runCluster, runCritique, runDiagram, runSummary } from './tasks.js';
import type { AiEdit, BoardItem } from './types.js';

/**
 * Async AI worker. Jobs live in Postgres (ai_jobs); a worker claims one with
 * FOR UPDATE SKIP LOCKED so several workers never take the same job. Progress is
 * written back to the row and polled by the browser. The finished edit is handed to
 * the API process that owns the live document (HTTP when running as a separate service).
 */
interface Job { id: string; board_id: string; user_id: string; kind: string; input: any }

async function setProgress(id: string, progress: number, message: string) {
  await query(`UPDATE ai_jobs SET progress = $2, message = $3, updated_at = now() WHERE id = $1`, [id, progress, message]);
}

async function deliver(job: Job, edit: AiEdit) {
  if (!config.internalApiUrl) return applyAiEdit(job.board_id, job, edit);
  const r = await fetch(`${config.internalApiUrl}/api/internal/boards/${job.board_id}/ai-apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-secret': config.internalSecret },
    body: JSON.stringify({ job: { id: job.id, kind: job.kind, user_id: job.user_id }, edit }),
  });
  if (!r.ok) throw new Error(`apply failed: ${r.status} ${await r.text()}`);
}

export async function runJob(job: Job) {
  const progress = (p: number, m: string) => setProgress(job.id, p, m);
  try {
    const { doc } = await loadDocState(job.board_id);
    const all = listObjects(doc) as unknown as BoardItem[];
    doc.destroy();
    for (const o of all) o.text = String(o.text ?? '');
    const pick = (ids?: string[]) => (ids?.length ? all.filter((o) => ids.includes(o.id)) : all);
    let edit: AiEdit;
    switch (job.kind) {
      case 'cluster': edit = await runCluster(pick(job.input.objectIds).filter((o) => o.type === 'sticky'), progress); break;
      case 'diagram': edit = await runDiagram(String(job.input.prompt), Number(job.input.x) || 0, Number(job.input.y) || 0, progress); break;
      case 'summary': edit = await runSummary(all, progress); break;
      case 'critique': edit = await runCritique(pick(job.input.objectIds).concat(all.filter((o) => o.type === 'connector')), progress); break;
      default: throw new Error(`unknown job kind ${job.kind}`);
    }
    await progress(90, 'Applying to the board');
    await deliver(job, edit);
    await query(`UPDATE ai_jobs SET status = 'done', progress = 100, message = $2, result = $3, updated_at = now() WHERE id = $1`,
      [job.id, edit.label, JSON.stringify({ label: edit.label, created: edit.create.length, updated: edit.update.length, comments: edit.comments?.length ?? 0 })]);
  } catch (e) {
    console.error('[ai] job failed', job.id, e);
    await query(`UPDATE ai_jobs SET status = 'failed', error = $2, message = $2, updated_at = now() WHERE id = $1`,
      [job.id, (e as Error).message.slice(0, 500)]);
  }
}

async function claim(): Promise<Job | undefined> {
  return one<Job>(
    `UPDATE ai_jobs SET status = 'running', progress = 5, message = 'Starting', updated_at = now()
      WHERE id = (SELECT id FROM ai_jobs WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, board_id, user_id, kind, input`);
}

export function startWorker(concurrency = Number(process.env.AI_CONCURRENCY ?? 3)) {
  let running = 0;
  let stopped = false;
  // Jobs stuck in "running" (worker crashed) are failed after 5 minutes.
  const reaper = setInterval(() => {
    query(`UPDATE ai_jobs SET status = 'failed', error = 'worker timed out', message = 'worker timed out'
            WHERE status = 'running' AND updated_at < now() - interval '5 minutes'`).catch(() => {});
  }, 60_000);
  const tick = async () => {
    if (stopped) return;
    try {
      while (running < concurrency) {
        const job = await claim();
        if (!job) break;
        running++;
        void runJob(job).finally(() => { running--; void tick(); });
      }
    } catch (e) {
      console.error('[ai] poll failed', (e as Error).message);
    }
  };
  const poll = setInterval(tick, 500);
  console.log(`[ai] worker started (concurrency ${concurrency}, ${config.aiEnabled ? `model ${config.anthropicModel}` : 'heuristic mode: no API key'})`);
  return () => { stopped = true; clearInterval(poll); clearInterval(reaper); };
}
