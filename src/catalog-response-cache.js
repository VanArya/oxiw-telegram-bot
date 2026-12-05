'use strict';

function createInMemoryResponseCache({
  ttlMs = 30000,
  maxEntries = 200,
  clock = () => Date.now(),
} = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
      typeof clock !== 'function') {
    throw new TypeError('Invalid response cache configuration.');
  }

  const entries = new Map();
  const maxAgeSeconds = Math.floor(ttlMs / 1000);

  function middleware(request, response, next) {
    if (request.method !== 'GET') return next();

    const key = `${request.method}:${request.originalUrl || request.url || request.path || ''}`;
    const now = clock();
    const cached = entries.get(key);

    if (cached && cached.expiresAt > now) {
      entries.delete(key);
      entries.set(key, cached);
      response.set('X-Cache', 'HIT');
      response.set('Cache-Control', `public, max-age=${maxAgeSeconds}, stale-while-revalidate=15`);
      return response.status(cached.status).json(cached.body);
    }
    if (cached) entries.delete(key);

    const originalJson = response.json.bind(response);
    response.json = function cacheJson(body) {
      const status = response.statusCode || 200;
      if (status >= 200 && status < 300) {
        try {
          const snapshot = JSON.parse(JSON.stringify(body));
          entries.set(key, { status, body: snapshot, expiresAt: clock() + ttlMs });
          while (entries.size > maxEntries) {
            entries.delete(entries.keys().next().value);
          }
          response.set('X-Cache', 'MISS');
          response.set('Cache-Control', `public, max-age=${maxAgeSeconds}, stale-while-revalidate=15`);
        } catch {
          // A non-serializable response is returned normally but is not cached.
        }
      }
      return originalJson(body);
    };

    return next();
  }

  middleware.clear = () => entries.clear();
  middleware.size = () => entries.size;
  return middleware;
}

module.exports = { createInMemoryResponseCache };
