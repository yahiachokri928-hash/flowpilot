import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  name: string;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

const stores = new Map<string, Map<string, Bucket>>();

// Periodically prune expired buckets to bound memory usage
const pruneInterval = setInterval(() => {
  const now = Date.now();
  for (const bucketMap of stores.values()) {
    for (const [key, bucket] of bucketMap.entries()) {
      if (bucket.resetAt <= now) {
        bucketMap.delete(key);
      }
    }
  }
}, 60_000);
pruneInterval.unref?.();

export function createRateLimiter(options: RateLimiterOptions) {
  let bucketMap = stores.get(options.name);
  if (!bucketMap) {
    bucketMap = new Map<string, Bucket>();
    stores.set(options.name, bucketMap);
  }

  return (req: Request, res: Response, next: NextFunction) => {
    const key = options.keyGenerator
      ? options.keyGenerator(req)
      : `${req.ip || req.socket?.remoteAddress || 'unknown'}:${req.path || '/'}`;
    const now = Date.now();
    let bucket = bucketMap!.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      bucketMap!.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const resetSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > options.maxRequests) {
      res.setHeader('Retry-After', String(resetSeconds));
      res.status(429).json({
        error: options.message || `Too many requests. Please wait ${resetSeconds}s before trying again.`,
      });
      return;
    }

    next();
  };
}

export function resetRateLimitersForTests(): void {
  for (const bucketMap of stores.values()) {
    bucketMap.clear();
  }
}
