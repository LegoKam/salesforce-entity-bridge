const {
  sfFetch, credentials, missingConfig, matchEntity,
} = require('../shared/salesforce');
const { createLogger } = require('../shared/logger');
const {
  isOptions,
  jsonResponse,
  optionsResponse,
  methodOf,
  imsOrgAllowed,
  parseJsonBody,
  summarizeError,
} = require('../shared/utils');

function slimField(f) {
  return {
    name: f.name,
    label: f.label,
    type: f.type,
    length: f.length,
    createable: f.createable,
    nillable: f.nillable,
    defaultedOnCreate: f.defaultedOnCreate,
    autoNumber: f.autoNumber,
    calculated: f.calculated,
    htmlFormatted: f.htmlFormatted,
    picklistValues: (f.picklistValues || [])
      .filter((p) => p.active !== false)
      .map((p) => ({ value: p.value, label: p.label })),
  };
}

/**
 * Describe one Salesforce sObject (fields for the form builder).
 */
async function main(params) {
  const logger = createLogger('describe', params.LOG_LEVEL || 'info');

  if (isOptions(params)) return optionsResponse();
  if (methodOf(params) !== 'POST' && methodOf(params) !== 'GET') {
    return jsonResponse(405, { status: 'failure', message: 'Method not allowed' }, { Allow: 'GET, POST, OPTIONS' });
  }

  if (!imsOrgAllowed(params)) {
    logger.warn('Rejected caller from an IMS org that is not allowlisted');
    return jsonResponse(403, { status: 'failure', message: 'Forbidden' });
  }

  const missing = missingConfig(params);
  if (missing.length) {
    logger.error(`Missing Salesforce configuration: ${missing.join(', ')}`);
    return jsonResponse(500, {
      status: 'failure',
      message: 'Salesforce integration is not configured',
    });
  }

  const input = parseJsonBody(params);
  const { objectName: defaultObject } = credentials(params);
  const requested = input.entity || input.name || defaultObject;
  if (!requested) {
    return jsonResponse(400, { status: 'failure', message: 'Missing entity name.' });
  }
  const entity = matchEntity(params, requested);
  if (!entity) {
    logger.warn(`Refused describe of ${String(requested).slice(0, 80)}: not in ALLOWED_ENTITIES`);
    return jsonResponse(403, { status: 'failure', message: 'This entity is not enabled.' });
  }

  try {
    const data = await sfFetch(params, `/sobjects/${encodeURIComponent(entity)}/describe`);
    // Send only what the form builder reads, and only fields a form can create.
    const fields = (data.fields || []).filter((f) => f.createable).map(slimField);
    logger.info(`Described ${data.name} (${fields.length} creatable fields)`);
    return jsonResponse(200, {
      status: 'success',
      name: data.name,
      label: data.label,
      fields,
    });
  } catch (error) {
    logger.error(`Salesforce request failed (${summarizeError(error)})`);
    return jsonResponse(502, {
      status: 'failure',
      message: 'Salesforce request failed',
    });
  }
}

exports.main = main;
