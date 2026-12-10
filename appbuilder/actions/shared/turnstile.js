/*
 * Cloudflare Turnstile server-side verification.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */

const fetch = require('node-fetch');

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Verify a widget token. Tokens are single use and expire after 300 seconds.
 * When `expectedHostname` is set, the token must have been issued on that host.
 * @returns {Promise<{ success: boolean, reason?: string }>}
 */
async function verifyTurnstile({
  secret,
  token,
  remoteIp,
  expectedHostname,
  fetchImpl = fetch,
}) {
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
    });
    data = await resp.json();
  } catch (error) {
    return { success: false, reason: `siteverify-unavailable: ${error.message}` };
  }

  if (!data?.success) {
    return { success: false, reason: (data?.['error-codes'] || ['rejected']).join(',') };
  }
  if (expectedHostname && data.hostname && data.hostname !== expectedHostname) {
    return { success: false, reason: `hostname-mismatch: ${data.hostname}` };
  }
  return { success: true };
}

module.exports = { verifyTurnstile, SITEVERIFY_URL };
