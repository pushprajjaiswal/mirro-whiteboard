import { fileURLToPath } from 'node:url';

// Central place for every environment variable the server reads.
const env = process.env;

export const config = {
  mode: (env.MODE ?? 'all') as 'all' | 'api' | 'sync' | 'worker',
  port: Number(env.PORT ?? 4000),
  databaseUrl: env.DATABASE_URL ?? 'postgres://localhost:5432/mirro',
  jwtSecret: env.JWT_SECRET ?? 'dev-only-secret-change-me',
  redisUrl: env.REDIS_URL || undefined,
  evalHooks: env.EVAL_HOOKS === '1' || env.EVAL_HOOKS === 'true',
  seedDemo: env.SEED_DEMO === '1' || env.SEED_DEMO === 'true',
  internalSecret: env.INTERNAL_SECRET ?? 'dev-internal-secret',
  // Where the worker sends finished AI edits. Empty = worker runs in-process (MODE=all).
  internalApiUrl: env.INTERNAL_API_URL || undefined,
  geminiApiKey: env.GEMINI_API_KEY || undefined,
  aiModel: env.AI_MODEL ?? 'gemini-3.5-flash-lite',
  aiEnabled: Boolean(env.GEMINI_API_KEY),
  // Compaction: fold incremental updates into a snapshot once this many rows pile up.
  compactEvery: Number(env.COMPACT_EVERY ?? 200),
  webDist: env.WEB_DIST ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
  instanceId: env.INSTANCE_ID ?? Math.random().toString(36).slice(2, 10),
};

if (process.env.NODE_ENV === 'production') {
  for (const [k, v] of [['JWT_SECRET', config.jwtSecret], ['INTERNAL_SECRET', config.internalSecret]] as const) {
    if (!v || v.startsWith('dev-')) throw new Error(`${k} must be set to a strong secret in production`);
  }
}
