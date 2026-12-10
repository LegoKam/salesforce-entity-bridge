const {
  sfFetch, credentials, missingConfig, allowedEntities,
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

/**
 * List createable Salesforce sObjects for the authoring plugin.
 */
async function main(params) {
  const logger = createLogger('entities', params.LOG_LEVEL || 'info');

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

  try {
    const { objectName: defaultObject } = credentials(params);
    const data = await sfFetch(params, '/sobjects');
    // `only` is the entity list from the plugin Settings. ALLOWED_ENTITIES,
    // when set, is a ceiling on top of it.
    const allowed = allowedEntities(params).map((e) => e.toLowerCase());
    const { only } = parseJsonBody(params);
    const wanted = (Array.isArray(only) ? only : [])
      .slice(0, 200)
      .map((name) => String(name).trim().toLowerCase())
      .filter(Boolean);
    let entities = (data.sobjects || [])
      .filter((s) => s.createable && s.queryable && !s.deprecatedAndHidden)
      .filter((s) => !allowed.length || allowed.includes(String(s.name).toLowerCase()))
      .filter((s) => !wanted.length
        || wanted.includes(String(s.name).toLowerCase())
        || wanted.includes(String(s.label).toLowerCase()))
      .map((s) => ({
        name: s.name,
        label: s.label,
        createable: s.createable,
        custom: s.custom,
      }));

    if (defaultObject) {
      const preferred = entities.find((e) => e.name === defaultObject);
      if (preferred) {
        entities = [preferred, ...entities.filter((e) => e.name !== defaultObject)];
      }
    }

    logger.info(`Returning ${entities.length} entities`);
    return jsonResponse(200, {
      status: 'success',
      entities,
      defaultObject: defaultObject || null,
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
