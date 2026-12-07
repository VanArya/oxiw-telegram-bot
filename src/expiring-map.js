'use strict';

function createExpiringMap({ ttlMs, maxEntries, clock = () => Date.now() } = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 ||
      !Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
      typeof clock !== 'function') {
    throw new TypeError('Invalid expiring map configuration.');
  }

  const entries = new Map();

  function pruneExpired(now) {
    // Entries are kept in least-recently-used order.
    while (entries.size > 0) {
      const [key, entry] = entries.entries().next().value;
      if (now - entry.lastAccessAt < ttlMs) break;
      entries.delete(key);
    }
  }

  const store = {
    get(key) {
      const now = clock();
      pruneExpired(now);
      const entry = entries.get(key);
      if (!entry) return undefined;
      entry.lastAccessAt = now;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },

    set(key, value) {
      const now = clock();
      pruneExpired(now);
      entries.delete(key);
      while (entries.size >= maxEntries) {
        entries.delete(entries.keys().next().value);
      }
      entries.set(key, { value, lastAccessAt: now });
      return store;
    },

    delete(key) {
      return entries.delete(key);
    },

    clear() {
      entries.clear();
    },

    get size() {
      pruneExpired(clock());
      return entries.size;
    }
  };

  return store;
}

module.exports = { createExpiringMap };
