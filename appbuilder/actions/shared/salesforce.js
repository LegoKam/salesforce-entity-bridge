/*
 * Shared Salesforce OAuth + REST helpers for App Builder web actions.
 * Patterns drawn from securgov/demo-open-auth salesforce-* actions.
 */

const crypto = require('crypto');
const { fetchWithTimeout } = require('./http');

const TOKEN_TIMEOUT_MS = 10000;
const API_TIMEOUT_MS = 15000;
/** Salesforce does not report expiry on refresh; reuse tokens for a conservative window. */
const TOKEN_TTL_MS = 10 * 60 * 1000;

const tokenCache = new Map();

function first(...values) {
  return values.find((v) => v != null && String(v).trim() !== '') || '';
}

function stripQuotes(value) {
  return String(value || '').trim().replace(/^["']|["']$/g, '');
}

function safeName(value) {
  return String(value || '').replace(/[^a-zA-Z0-9_]/g, '');
}

/** Configuration comes only from deployed action inputs, never the request. */
function credentials(params) {
  const instanceUrl = String(params.SALESFORCE_INSTANCE_URL || '').trim().replace(/\/+$/, '');
  let normalised = instanceUrl;
  if (instanceUrl && !/^https?:\/\//i.test(instanceUrl)) normalised = `https://${instanceUrl}`;
  let apiVersion = first(params.SALESFORCE_API_VERSION, 'v59.0');
  apiVersion = String(apiVersion).replace(/^\/+|\/+$/g, '');
  if (apiVersion && !apiVersion.startsWith('v')) apiVersion = `v${apiVersion}`;

  return {
    instanceUrl: normalised,
    clientId: first(params.SALESFORCE_CONSUMER_KEY),
    clientSecret: first(params.SALESFORCE_CONSUMER_SECRET),
    tokenUrl: first(params.SALESFORCE_TOKEN_URL),
    refreshToken: first(params.SALESFORCE_REFRESH_TOKEN),
    scope: stripQuotes(params.SALESFORCE_OAUTH_SCOPE),
    authorizeUrl: first(params.SALESFORCE_AUTHORIZATION_URL),
    callbackUrl: first(params.SALESFORCE_CALLBACK_URL),
    oauthState: first(params.SALESFORCE_OAUTH_STATE),
    apiVersion,
    objectName: safeName(params.SALESFORCE_OBJECT_NAME),
  };
}

function missingConfig(params) {
  const required = [
    'SALESFORCE_CONSUMER_KEY',
    'SALESFORCE_CONSUMER_SECRET',
    'SALESFORCE_REFRESH_TOKEN',
    'SALESFORCE_TOKEN_URL',
    'SALESFORCE_INSTANCE_URL',
  ];
  return required.filter((key) => {
    const value = String(params[key] || '').trim();
    return !value || value === 'XX';
  });
}

/**
 * Optional deployment-wide cap on the entities that may be read or written:
 * `ALLOWED_ENTITIES` (comma separated). Empty means no cap: the plugin
 * Settings decide which entities authors are offered, and /submit creates
 * the entity of the published form definition.
 */
function allowedEntities(params) {
  const listed = String(params.ALLOWED_ENTITIES || '')
    .split(',')
    .map(safeName)
    .filter(Boolean);
  return [...new Set(listed)];
}

/**
 * The entity name to use with Salesforce, or '' when `ALLOWED_ENTITIES` is
 * set and does not include it.
 */
function matchEntity(params, name) {
  const allowed = allowedEntities(params);
  if (!allowed.length) return safeName(name);
  const wanted = String(name || '').toLowerCase();
  return allowed.find((e) => e.toLowerCase() === wanted) || '';
}

function cacheKey(params) {
  return crypto.createHash('sha256')
    .update(`${params.SALESFORCE_TOKEN_URL}|${params.SALESFORCE_CONSUMER_KEY}|${params.SALESFORCE_REFRESH_TOKEN}`)
    .digest('hex');
}

async function getAccessToken(params, { force = false } = {}) {
  const missing = missingConfig(params);
  if (missing.length) {
    const error = new Error('Salesforce integration is not configured');
    error.status = 500;
    error.missing = missing;
    throw error;
  }

  const key = cacheKey(params);
  const cached = tokenCache.get(key);
  if (!force && cached && cached.expires > Date.now()) return cached.token;

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: params.SALESFORCE_CONSUMER_KEY,
    client_secret: params.SALESFORCE_CONSUMER_SECRET,
    refresh_token: params.SALESFORCE_REFRESH_TOKEN,
  });

  const resp = await fetchWithTimeout(params.SALESFORCE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
  }, TOKEN_TIMEOUT_MS);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    const error = new Error('Salesforce OAuth token exchange failed');
    error.status = resp.status;
    error.details = data;
    throw error;
  }
  const token = {
    accessToken: data.access_token,
    instanceUrl: String(data.instance_url || params.SALESFORCE_INSTANCE_URL).replace(/\/+$/, ''),
  };
  tokenCache.set(key, { token, expires: Date.now() + TOKEN_TTL_MS });
  return token;
}

function dataBaseUrl(params, instanceUrl) {
  const { apiVersion } = credentials(params);
  return `${instanceUrl}/services/data/${apiVersion}`;
}

/** Call the Salesforce REST API. `path` is relative to the versioned data root. */
async function sfFetch(params, path, { method = 'GET', body } = {}, retried = false) {
  const { accessToken, instanceUrl } = await getAccessToken(params, { force: retried });
  const finalUrl = path.startsWith('/services/')
    ? `${instanceUrl}${path}`
    : `${dataBaseUrl(params, instanceUrl)}${path.startsWith('/') ? path : `/${path}`}`;

  const resp = await fetchWithTimeout(finalUrl, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
  }, API_TIMEOUT_MS);

  // A cached token can be revoked or expire early: refresh once and retry.
  if (resp.status === 401 && !retried) {
    tokenCache.delete(cacheKey(params));
    return sfFetch(params, path, { method, body }, true);
  }

  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!resp.ok) {
    const sfMessage = Array.isArray(data)
      ? data.map((e) => e.message || e.errorCode).join('; ')
      : (data?.message || data?.error || text);
    const error = new Error(sfMessage || `Salesforce API ${resp.status}`);
    error.status = resp.status;
    error.details = data;
    throw error;
  }
  return data;
}

async function createRecord(params, objectName, payload) {
  const safeObject = safeName(objectName);
  if (!safeObject) {
    const error = new Error('Missing Salesforce object name');
    error.status = 400;
    throw error;
  }
  return sfFetch(params, `/sobjects/${safeObject}`, { method: 'POST', body: payload });
}

module.exports = {
  credentials,
  missingConfig,
  allowedEntities,
  matchEntity,
  getAccessToken,
  dataBaseUrl,
  sfFetch,
  createRecord,
  _clearTokenCache: () => tokenCache.clear(),
};
