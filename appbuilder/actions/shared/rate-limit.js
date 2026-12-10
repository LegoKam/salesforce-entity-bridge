/*
 * Fixed-window rate limit keyed by a hash of the client IP.
 *
 * Counters live in App Builder State so the limit holds across Runtime
 * containers. If State is unavailable the limit falls back to this
 * container's memory, which is weaker but never fails open completely.
 */

const crypto = require('crypto');

const memory = new Map();
let statePromise = null;

/**
 * Client IP from X-Forwarded-For, counted from the right. Entries on the left
 * are client-supplied and spoofable; the I/O Runtime gateway appends the real
 * client IP followed by its own proxy hops (CloudFront edge, internal LB).
 * TRUSTED_PROXY_HOPS is how many of those trailing hops to skip.
 */
function clientIp(params) {
  // eslint-disable-next-line no-underscore-dangle
  const headers = params.__ow_headers || {};
  const hops = Number.isInteger(Number(params.TRUSTED_PROXY_HOPS))
    ? Math.max(0, Number(params.TRUSTED_PROXY_HOPS)) : 2;
  const chain = String(headers['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!chain.length) return 'unknown';
  return chain[Math.max(0, chain.length - 1 - hops)];
}

function clientKey(params) {
  return crypto.createHash('sha256').update(clientIp(params)).digest('hex').slice(0, 32);
}

function defaultStore() {
  if (!statePromise) {
    // eslint-disable-next-line global-require
    statePromise = require('@adobe/aio-lib-state').init().catch((error) => {
      statePromise = null;
      throw error;
    });
  }
  return statePromise;
}

function memoryHit(key, ttlSeconds) {
  const now = Date.now();
  memory.forEach((entry, k) => {
    if (entry.expires <= now) memory.delete(k);
  });
  const entry = memory.get(key) || { count: 0, expires: now + ttlSeconds * 1000 };
  entry.count += 1;
  memory.set(key, entry);
  return entry.count;
}

/**
 * Count one request for this client and report whether it is within the limit.
 * @returns {Promise<{ allowed: boolean, count: number, retryAfter: number }>}
 */
async function hit(params, {
  scope = 'submit',
  limit = 5,
  windowSeconds = 60,
  logger,
  store = defaultStore,
} = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const windowIndex = Math.floor(nowSeconds / windowSeconds);
  const retryAfter = (windowIndex + 1) * windowSeconds - nowSeconds;
  const key = `rl-${scope}-${clientKey(params)}-${windowIndex}`;
  const ttl = windowSeconds * 2;

  let count;
  try {
    const state = await store();
    const current = await state.get(key);
    count = Number(current?.value || 0) + 1;
    await state.put(key, String(count), { ttl });
  } catch (error) {
    logger?.warn(`Rate limit store unavailable, using memory: ${error.message}`);
    count = memoryHit(key, ttl);
  }

  return { allowed: count <= limit, count, retryAfter };
}

module.exports = {
  hit,
  clientIp,
  clientKey,
  _resetMemory: () => memory.clear(),
};
