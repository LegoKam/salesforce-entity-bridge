/*
 * Create a Salesforce record from a published `sf-form` submission.
 *
 * Public endpoint. Request body (JSON, sent by blocks/sf-form):
 *   {
 *     "form":   { "url": "https://main--site--org.aem.live/contact", "index": 0 },
 *     "entity": "Lead",
 *     "fields": { "LastName": "…", "Company": "…" },
 *     "_sf_hp": "",            // honeypot, must stay empty
 *     "_sf_ts": 1733812345678, // when the form was rendered
 *     "turnstileToken": "…"    // Cloudflare Turnstile widget token
 *   }
 *
 * Every submission needs a valid Turnstile token issued on the submitting
 * page's host. Only set ALLOW_INSECURE_SUBMIT=true on a throwaway dev
 * deployment to run without it.
 *
 * Only entities in ALLOWED_ENTITIES (or the default SALESFORCE_OBJECT_NAME)
 * can be created, whatever a page's form definition says.
 *
 * The entity and fields are taken from the form definition published on that
 * page (see shared/form-definition.js), never from the request alone.
 */

const { createRecord, missingConfig, matchEntity } = require('../shared/salesforce');
const { createLogger } = require('../shared/logger');
const rateLimit = require('../shared/rate-limit');
const { verifyTurnstile, TURNSTILE_ACTION } = require('../shared/turnstile');
const {
  buildRecord,
  definitionUrl,
  loadFormDefinitions,
  originAllowed,
  pickDefinition,
} = require('../shared/form-definition');
const {
  isOptions,
  jsonResponse,
  optionsResponse,
  parseJsonBody,
  methodOf,
  summarizeError,
} = require('../shared/utils');

const MIN_FILL_MS = 2000;

function positiveInt(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function looksAutomated(input) {
  // eslint-disable-next-line no-underscore-dangle
  if (String(input._sf_hp || '').trim()) return 'honeypot';
  // eslint-disable-next-line no-underscore-dangle
  const renderedAt = Number(input._sf_ts);
  // A timestamp in the future also fails: age is negative.
  if (!Number.isFinite(renderedAt) || Date.now() - renderedAt < MIN_FILL_MS) return 'too-fast';
  return '';
}

/** Browsers always send Origin on a cross-origin POST; refuse one outside the allowlist. */
function originRejected(params, formUrl) {
  // eslint-disable-next-line no-underscore-dangle
  const origin = String((params.__ow_headers || {}).origin || '').trim();
  if (!origin) return false;
  return !originAllowed(origin, params.ALLOWED_FORM_ORIGINS) || origin !== new URL(formUrl).origin;
}

/**
 * Labels of the form's own fields that Salesforce rejected with a 400. Only
 * labels from the published definition are returned; Salesforce's messages,
 * error codes, and any other field names stay in the logs.
 */
function invalidFieldLabels(error, definition) {
  if (error.status !== 400 || !Array.isArray(error.details)) return [];
  const labels = new Map(definition.fields.map((f) => [f.name, f.label]));
  const rejected = error.details.flatMap((d) => (Array.isArray(d?.fields) ? d.fields : []));
  return [...new Set(rejected.filter((name) => labels.has(name)).map((name) => labels.get(name)))];
}

async function main(params, deps = {}) {
  const logger = createLogger('submit', params.LOG_LEVEL || 'info');

  if (isOptions(params)) return optionsResponse();
  if (methodOf(params) !== 'POST') {
    return jsonResponse(405, { status: 'failure', message: 'Method not allowed' }, { Allow: 'POST, OPTIONS' });
  }

  const missing = missingConfig(params);
  if (!String(params.ALLOWED_FORM_ORIGINS || '').trim()) missing.push('ALLOWED_FORM_ORIGINS');
  if (missing.length) {
    logger.error(`Missing configuration: ${missing.join(', ')}`);
    return jsonResponse(500, { status: 'failure', message: 'Salesforce integration is not configured' });
  }

  const input = parseJsonBody(params);

  const automated = looksAutomated(input);
  if (automated) {
    logger.warn(`Dropped submission (${automated})`);
    // Look successful so bots do not learn which check caught them.
    return jsonResponse(200, { status: 'success', message: 'Submitted.' });
  }

  const limit = await rateLimit.hit(params, {
    scope: 'submit',
    limit: positiveInt(params.SUBMIT_RATE_LIMIT, 5),
    windowSeconds: positiveInt(params.SUBMIT_RATE_WINDOW_SECONDS, 60),
    logger,
    ...(deps.store ? { store: deps.store } : {}),
  });
  if (!limit.allowed) {
    logger.warn(`Rate limited client ${rateLimit.clientKey(params).slice(0, 8)}…`);
    return jsonResponse(
      429,
      { status: 'failure', message: 'Too many submissions. Please try again shortly.' },
      { 'Retry-After': String(limit.retryAfter) },
    );
  }

  const url = definitionUrl(input.form?.url, params.ALLOWED_FORM_ORIGINS);
  if (!url) {
    return jsonResponse(400, { status: 'failure', message: 'This form is not allowed to submit here.' });
  }

  if (originRejected(params, url)) {
    logger.warn('Rejected submission from a disallowed Origin');
    return jsonResponse(403, { status: 'failure', message: 'This form is not allowed to submit here.' });
  }

  const turnstileSecret = String(params.TURNSTILE_SECRET_KEY || '').trim();
  if (turnstileSecret) {
    const check = await (deps.verifyTurnstile || verifyTurnstile)({
      secret: turnstileSecret,
      token: input.turnstileToken,
      remoteIp: rateLimit.clientIp(params),
      expectedAction: TURNSTILE_ACTION,
      expectedHostname: new URL(url).hostname,
    });
    if (!check.success) {
      logger.warn(`Turnstile rejected submission (${check.reason})`);
      return jsonResponse(403, { status: 'failure', message: 'Please complete the verification and try again.' });
    }
  } else if (String(params.ALLOW_INSECURE_SUBMIT).toLowerCase() === 'true') {
    logger.warn('ALLOW_INSECURE_SUBMIT is on; submissions are not captcha-verified');
  } else {
    logger.error('TURNSTILE_SECRET_KEY is not set; refusing submissions');
    return jsonResponse(500, { status: 'failure', message: 'Salesforce integration is not configured' });
  }

  let definition;
  try {
    const definitions = await loadFormDefinitions(url, deps);
    definition = pickDefinition(definitions, input.form?.index, input.entity, input.fields);
  } catch (error) {
    logger.error(`Could not load form definition from ${url}: ${error.message}`);
  }
  if (!definition || (input.entity && input.entity !== definition.entity)) {
    return jsonResponse(400, { status: 'failure', message: 'This form is not published or has changed. Reload the page and try again.' });
  }

  const entity = matchEntity(params, definition.entity);
  if (!entity) {
    logger.warn(`Entity ${definition.entity} is not in ALLOWED_ENTITIES`);
    return jsonResponse(403, { status: 'failure', message: 'This form is not allowed to submit here.' });
  }

  const { record, errors, ignored } = buildRecord(definition, input.fields);
  if (ignored.length) logger.warn(`Ignored ${ignored.length} field(s) not in the form definition`);
  if (errors.length) {
    return jsonResponse(400, { status: 'failure', message: errors.join('; ') });
  }

  try {
    const result = await (deps.createRecord || createRecord)(params, entity, record);
    logger.info(`Created ${entity} ${result.id}`);
    // The record id stays in the logs; visitors get no Salesforce identifiers.
    return jsonResponse(201, { status: 'success', message: 'Thank you. Your submission was received.' });
  } catch (error) {
    logger.error(`Salesforce create failed (${summarizeError(error)})`);
    const invalid = invalidFieldLabels(error, definition);
    if (invalid.length) {
      return jsonResponse(400, {
        status: 'failure',
        message: `Salesforce did not accept: ${invalid.join(', ')}. Check ${invalid.length > 1 ? 'these values' : 'this value'} and try again.`,
      });
    }
    return jsonResponse(502, {
      status: 'failure',
      message: 'Salesforce could not save this submission. Please try again later.',
    });
  }
}

exports.main = main;
exports.looksAutomated = looksAutomated;
