/*
 * Outbound HTTP helpers: every call has a timeout, and callers that read
 * untrusted bodies can cap their size. Uses the Node 18+ global fetch.
 */

const DEFAULT_TIMEOUT_MS = 10000;

/** fetch with a hard timeout. A caller-supplied `signal` still wins. */
function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch) {
  return fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), ...options });
}

/** Read a response body as text, refusing anything larger than `maxBytes`. */
async function readTextLimited(resp, maxBytes) {
  const declared = Number(resp.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) throw new Error('Response too large');
  const text = await resp.text();
  if (text.length > maxBytes) throw new Error('Response too large');
  return text;
}

module.exports = { fetchWithTimeout, readTextLimited, DEFAULT_TIMEOUT_MS };
