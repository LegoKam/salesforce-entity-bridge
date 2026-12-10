/*
 * Shared HTTP helpers for Adobe I/O Runtime web actions
 * (aligned with securgov/demo-open-auth actions/utils.js).
 */

function corsHeaders(extra = {}) {
  // Do not set Access-Control-* here: Adobe I/O Runtime's API gateway already
  // adds CORS for web actions. Duplicating them yields invalid values like
  // `Access-Control-Allow-Origin: *,*` which browsers reject ("Failed to fetch").
  return {
    'Content-Type': 'application/json',
    ...extra,
  };
}

function methodOf(params) {
  // eslint-disable-next-line no-underscore-dangle
  return String(params.__ow_method || 'GET').toUpperCase();
}

function isOptions(params) {
  return methodOf(params) === 'OPTIONS';
}

function jsonResponse(statusCode, body, extraHeaders = {}) {
  return {
    statusCode,
    headers: corsHeaders(extraHeaders),
    body,
  };
}

function optionsResponse() {
  return {
    statusCode: 200,
    headers: corsHeaders(),
    body: {},
  };
}

function errorResponse(statusCode, message, logger, extra = {}) {
  if (logger) logger.error(message);
  return jsonResponse(statusCode, { status: 'failure', message, ...extra });
}

/**
 * Merge a JSON (or base64 JSON) __ow_body into params, matching Runtime + AEM Forms.
 */
function parseJsonBody(params) {
  // eslint-disable-next-line no-underscore-dangle
  if (!params.__ow_body || typeof params.__ow_body !== 'string') return params;
  // eslint-disable-next-line no-underscore-dangle
  let raw = params.__ow_body;
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    const trimmed = decoded.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) raw = decoded;
  } catch {
    // keep original
  }
  try {
    const parsed = JSON.parse(raw);
    return { ...params, ...parsed };
  } catch {
    return params;
  }
}

/**
 * With require-adobe-auth the gateway has already validated the IMS token and
 * that the user belongs to the org in x-gw-ims-org-id. This also pins that org
 * to the ones this deployment serves.
 */
function imsOrgAllowed(params) {
  const allowed = String(params.ALLOWED_IMS_ORG_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.length) return false;
  // eslint-disable-next-line no-underscore-dangle
  const org = String((params.__ow_headers || {})['x-gw-ims-org-id'] || '').trim();
  return allowed.includes(org);
}

module.exports = {
  corsHeaders,
  methodOf,
  isOptions,
  jsonResponse,
  optionsResponse,
  errorResponse,
  parseJsonBody,
  imsOrgAllowed,
};
