import type { NextFunction, Request, Response } from "express";

type RateLimiterOptions = {
  name: string;
  windowSec: number;
  max: number;
  key: (req: Request) => string;
  skip?: (req: Request) => boolean;
};

type Bucket = {
  count: number;
  resetAtMs: number;
};

const buckets = new Map<string, Bucket>();
let gcCounter = 0;

function gcExpiredBuckets(nowMs: number): void {
  gcCounter += 1;
  if (gcCounter % 200 !== 0) {
    return;
  }
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAtMs <= nowMs) {
      buckets.delete(key);
    }
  }
}

export function createRateLimiter(options: RateLimiterOptions) {
  const windowMs = Math.max(1000, options.windowSec * 1000);
  const limit = Math.max(1, options.max);

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (options.skip?.(req)) {
      next();
      return;
    }

    const nowMs = Date.now();
    gcExpiredBuckets(nowMs);

    const routeKey = `${options.name}:${options.key(req)}`;
    const bucket = buckets.get(routeKey);
    if (!bucket || bucket.resetAtMs <= nowMs) {
      buckets.set(routeKey, { count: 1, resetAtMs: nowMs + windowMs });
      res.setHeader("X-RateLimit-Limit", String(limit));
      res.setHeader("X-RateLimit-Remaining", String(limit - 1));
      res.setHeader("X-RateLimit-Reset", String(Math.ceil((nowMs + windowMs) / 1000)));
      next();
      return;
    }

    if (bucket.count >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAtMs - nowMs) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("X-RateLimit-Limit", String(limit));
      res.setHeader("X-RateLimit-Remaining", "0");
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAtMs / 1000)));
      res.status(429).json({
        ok: false,
        error: "Too many requests",
        code: "RATE_LIMIT_EXCEEDED",
      });
      return;
    }

    bucket.count += 1;
    buckets.set(routeKey, bucket);
    res.setHeader("X-RateLimit-Limit", String(limit));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, limit - bucket.count)));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAtMs / 1000)));
    next();
  };
}
