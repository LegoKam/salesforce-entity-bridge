/*
 * Salesforce OAuth authorization-code callback.
 * One-time setup only: it hands the refresh token to whoever completes the
 * flow. Remove this action from app.config.yaml and redeploy once the token
 * is stored.
 * Same flow as securgov/demo-open-auth salesforce-oauth-callback:
 * exchange ?code=… for a refresh_token to store in .env.
 */

const crypto = require('crypto');
const { fetchWithTimeout } = require('../shared/http');
const { createLogger } = require('../shared/logger');
const {
  isOptions,
  jsonResponse,
  optionsResponse,
  methodOf,
  summarizeError,
} = require('../shared/utils');

function missingConfiguration(params) {
  const required = [
    'SALESFORCE_CONSUMER_KEY',
    'SALESFORCE_CONSUMER_SECRET',
    'SALESFORCE_TOKEN_URL',
    'SALESFORCE_CALLBACK_URL',
    'SALESFORCE_OAUTH_STATE',
  ];
  return required.filter((key) => !String(params[key] || '').trim() || params[key] === 'XX');
}

const MIN_STATE_LENGTH = 16;

function stateMatches(given, expected) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return String(expected || '').length >= MIN_STATE_LENGTH && crypto.timingSafeEqual(a, b);
}

async function exchangeAuthorizationCode(params) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: params.SALESFORCE_CONSUMER_KEY,
    client_secret: params.SALESFORCE_CONSUMER_SECRET,
    redirect_uri: params.SALESFORCE_CALLBACK_URL,
    code: params.code,
  });
  const response = await fetchWithTimeout(params.SALESFORCE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error('Salesforce authorization code exchange failed');
    error.status = response.status;
    error.details = result;
    throw error;
  }
  return result;
}

async function main(params) {
  const logger = createLogger('oauth-callback', params.LOG_LEVEL || 'info');

  if (isOptions(params)) return optionsResponse();
  if (methodOf(params) !== 'GET') {
    return jsonResponse(405, { status: 'failure', message: 'Method not allowed' }, { Allow: 'GET' });
  }

  const missing = missingConfiguration(params);
  if (missing.length) {
    logger.error(`Missing Salesforce OAuth configuration: ${missing.join(', ')}`);
    return jsonResponse(500, {
      status: 'failure',
      message: 'Salesforce OAuth callback is not configured',
    });
  }
  if (params.error) {
    return jsonResponse(400, {
      status: 'failure',
      message: String(params.error_description || params.error),
    });
  }
  if (!params.code) {
    return jsonResponse(400, { status: 'failure', message: 'Missing authorization code' });
  }
  if (!stateMatches(params.state, params.SALESFORCE_OAUTH_STATE)) {
    return jsonResponse(400, { status: 'failure', message: 'Invalid OAuth state' });
  }

  try {
    const tokens = await exchangeAuthorizationCode(params);
    if (!tokens.refresh_token) {
      return jsonResponse(400, {
        status: 'failure',
        message: 'Salesforce did not return a refresh token. Re-authorize with refresh_token scope.',
      });
    }
    return jsonResponse(200, {
      status: 'success',
      message: 'Copy refreshToken to SALESFORCE_REFRESH_TOKEN in .env, then redeploy.',
      refreshToken: tokens.refresh_token,
      instanceUrl: tokens.instance_url,
      scope: tokens.scope,
    }, {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    });
  } catch (error) {
    logger.error(`${error.message} (${summarizeError(error)})`);
    return jsonResponse(502, {
      status: 'failure',
      message: error.message,
    }, {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    });
  }
}

exports.main = main;
exports.missingConfiguration = missingConfiguration;
