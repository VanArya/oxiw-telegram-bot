'use strict';

function createInMemoryRateLimiter({
  windowMs = 60000,
  maxRequests = 300,
  clock = () => Date.now(),
  keyGenerator = (request) => request.ip || request.socket?.remoteAddress || 'unknown',
} = {}) {
  if (!Number.isSafeInteger(windowMs) || windowMs < 1000 ||
      !Number.isSafeInteger(maxRequests) || maxRequests < 1 ||
      typeof clock !== 'function' || typeof keyGenerator !== 'function') {
    throw new TypeError('Invalid rate limiter configuration.');
  }

  const buckets = new Map();

  return function rateLimit(request, response, next) {
    const key = String(keyGenerator(request) || 'unknown').slice(0, 256);
    const now = clock();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    const resetSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    response.set('RateLimit-Policy', `${maxRequests};w=${Math.ceil(windowMs / 1000)}`);
    response.set('RateLimit-Limit', String(maxRequests));
    response.set('RateLimit-Remaining', String(remaining));
    response.set('RateLimit-Reset', String(resetSeconds));

    if (bucket.count > maxRequests) {
      response.set('Retry-After', String(resetSeconds));
      return response.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'تعداد درخواست‌ها بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.',
        },
      });
    }

    if (buckets.size > 10000) {
      for (const [bucketKey, value] of buckets) {
        if (value.resetAt <= now) buckets.delete(bucketKey);
      }
    }

    return next();
  };
}

module.exports = { createInMemoryRateLimiter };
