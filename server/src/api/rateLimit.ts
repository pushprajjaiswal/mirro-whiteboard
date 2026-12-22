import type { Request, Response, NextFunction } from 'express';

/**
 * Minimal in-memory fixed-window rate limiter, keyed by client IP.
 * No new dependency, and good enough for the public, unauthenticated
 * routes it protects (auth, eval session creation). Each process enforces
 * its own window, so under Redis scale-out the effective limit is
 * `limit * instance count` -- acceptable here since these routes are cheap
 * to call and the goal is just to blunt casual abuse, not hard-cap it.
 */
export function rateLimit({ windowMs, limit, message }: { windowMs: number; limit: number; message: string }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, v] of hits) if (v.resetAt <= now) hits.delete(key);
  }, windowMs);
  sweep.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - entry.count)));
    if (entry.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    next();
  };
}
