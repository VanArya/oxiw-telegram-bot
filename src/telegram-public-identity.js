'use strict';

const CACHE_TTL_MS = 60 * 60 * 1000;
const USERNAME_PATTERN = /^[A-Za-z0-9_]{5,32}$/;

function createTelegramPublicIdentityHandler({
  botToken,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  cacheTtlMs = CACHE_TTL_MS,
} = {}) {
  if (typeof fetchImpl !== 'function' || typeof now !== 'function' ||
      !Number.isSafeInteger(cacheTtlMs) || cacheTtlMs < 0) {
    throw new TypeError('Invalid public Telegram identity dependencies.');
  }

  let cachedIdentity;
  let cacheExpiresAt = 0;

  return async function telegramPublicIdentityHandler(req, res) {
    res.set('Cache-Control', 'public, max-age=3600');
    if (cachedIdentity && now() < cacheExpiresAt) {
      return res.status(200).json({ username: cachedIdentity });
    }
    if (typeof botToken !== 'string' || botToken.trim() === '') {
      return res.status(503).json({ status: 'unavailable' });
    }

    try {
      const response = await fetchImpl(
        `https://api.telegram.org/bot${botToken}/getMe`,
        { signal: AbortSignal.timeout(5000) },
      );
      const payload = await response.json();
      const username = payload?.ok === true && typeof payload.result?.username === 'string'
        ? payload.result.username.trim()
        : '';
      if (!response.ok || !USERNAME_PATTERN.test(username)) {
        return res.status(503).json({ status: 'unavailable' });
      }

      cachedIdentity = username;
      cacheExpiresAt = now() + cacheTtlMs;
      return res.status(200).json({ username });
    } catch {
      return res.status(503).json({ status: 'unavailable' });
    }
  };
}

module.exports = { createTelegramPublicIdentityHandler };
