/*
 * Cloudflare Turnstile server-side verification.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */

const fetch = require('node-fetch');

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 10000;

/**
 * Verify a widget token. Tokens are single use and expire after 300 seconds.
 * The token must have been issued for `expectedAction` on `expectedHostname`.
 * @returns {Promise<{ success: boolean, reason?: string }>}
 */
async function verifyTurnstile({
  secret,
  token,
  remoteIp,
  expectedAction,
  expectedHostname,
  fetchImpl = fetch,
}) {
  if (!secret || !expectedAction || !expectedHostname) {
    return { success: false, reason: 'not-configured' };
  }
  if (!token || typeof token !== 'string' || token.length > 2048) {
    return { success: false, reason: 'missing-token' };
  }

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp && remoteIp !== 'unknown') body.set('remoteip', remoteIp);

  let data;
  try {
    const resp = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!resp.ok) throw new Error(`siteverify ${resp.status}`);
    data = await resp.json();
  } catch (error) {
    return { success: false, reason: `siteverify-unavailable: ${error.message}` };
  }

  if (!data?.success) {
    return { success: false, reason: (data?.['error-codes'] || ['rejected']).join(',') };
  }
  if (data.action !== expectedAction) {
    return { success: false, reason: `action-mismatch: ${data.action}` };
  }
  if (data.hostname !== expectedHostname) {
    return { success: false, reason: `hostname-mismatch: ${data.hostname}` };
  }
  return { success: true };
}

module.exports = { verifyTurnstile, SITEVERIFY_URL, TURNSTILE_ACTION: 'sf-form' };
