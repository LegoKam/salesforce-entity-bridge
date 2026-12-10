/*
 * Server-side allowlist for /submit.
 *
 * The published `sf-form` block is the source of truth: the action fetches the
 * page's `.plain.html` from an allowlisted Edge Delivery origin, reads the
 * block's JSON definition, and accepts only that entity and those fields.
 * Visitors cannot widen it without publish rights on the site.
 */

const { fetchWithTimeout, readTextLimited } = require('./http');

/** Never writable from a public form, even if an author lists them. */
const DENIED_FIELDS = new Set([
  'Id',
  'OwnerId',
  'RecordTypeId',
  'CreatedById',
  'CreatedDate',
  'LastModifiedById',
  'LastModifiedDate',
  'SystemModstamp',
  'IsDeleted',
  'MasterRecordId',
  'ConnectionReceivedId',
  'ConnectionSentId',
]);

const MAX_VALUE_LENGTH = 32768;
const CACHE_TTL_MS = 60 * 1000;
const NEGATIVE_TTL_MS = 10 * 1000;
const CACHE_MAX_ENTRIES = 200;
const FETCH_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 1024 * 1024;
const cache = new Map();

function originMatchers(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .map((pattern) => {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        // `*` stands for one branch name: lowercase words joined by single dashes.
        .replace(/\*/g, '[a-z0-9]+(?:-[a-z0-9]+)*');
      return new RegExp(`^${escaped}$`);
    });
}

/** True when `origin` (e.g. https://main--site--org.aem.live) is allowlisted. */
function originAllowed(origin, allowedOrigins) {
  return originMatchers(allowedOrigins).some((re) => re.test(String(origin || '')));
}

/**
 * Map the submitting page URL to its `.plain.html` definition URL, or null if
 * the origin is not allowlisted or the path is unusual.
 */
function definitionUrl(formUrl, allowedOrigins) {
  let url;
  try {
    url = new URL(String(formUrl || ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!originAllowed(url.origin, allowedOrigins)) return null;

  let path = url.pathname.replace(/\.html$/, '');
  if (path.endsWith('/')) path = `${path}index`;
  if (!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(path)) return null;
  return `${url.origin}${path}.plain.html`;
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Parse every `sf-form` block on a page, in document order. Blocks without a
 * readable JSON definition are kept as null so indices match the live DOM.
 */
function extractFormDefinitions(html) {
  const chunks = String(html || '').split(/<div class="sf-form(?:\s[^"]*)?">/).slice(1);
  return chunks.map((chunk) => {
    const match = chunk.match(/<code[^>]*>([\s\S]*?)<\/code>/);
    if (!match) return null;
    try {
      const def = JSON.parse(decodeEntities(match[1]));
      if (!def || typeof def.entity !== 'string' || !Array.isArray(def.fields)) return null;
      const entity = def.entity.replace(/[^a-zA-Z0-9_]/g, '');
      const fields = def.fields
        .filter((f) => f && typeof f.name === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(f.name))
        .filter((f) => !DENIED_FIELDS.has(f.name))
        .map((f) => ({
          name: f.name,
          label: String(f.label || f.name),
          type: String(f.type || 'text').toLowerCase(),
          required: !!f.required,
          options: (Array.isArray(f.options) ? f.options : [])
            .map((o) => String(typeof o === 'string' ? o : o?.value ?? ''))
            .filter(Boolean),
        }));
      return entity ? { entity, fields } : null;
    } catch {
      return null;
    }
  });
}

function remember(url, entry) {
  cache.delete(url);
  cache.set(url, entry);
  // Maps iterate in insertion order, so the first key is the oldest entry.
  while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

async function loadFormDefinitions(url, { fetchImpl = fetch } = {}) {
  const cached = cache.get(url);
  if (cached && cached.expires > Date.now()) {
    if (cached.error) throw cached.error;
    return cached.definitions;
  }

  let resp;
  try {
    resp = await fetchWithTimeout(
      url,
      { headers: { Accept: 'text/html' }, redirect: 'error' },
      FETCH_TIMEOUT_MS,
      fetchImpl,
    );
  } catch (cause) {
    const error = new Error(`Form definition could not be fetched: ${cause.message}`);
    error.status = 502;
    throw error;
  }
  if (!resp.ok) {
    const error = new Error(`Form definition not found (${resp.status})`);
    error.status = 404;
    // Remember misses briefly so repeated bad paths do not each hit the origin.
    remember(url, { error, expires: Date.now() + NEGATIVE_TTL_MS });
    throw error;
  }
  const definitions = extractFormDefinitions(await readTextLimited(resp, MAX_PAGE_BYTES));
  remember(url, { definitions, expires: Date.now() + CACHE_TTL_MS });
  return definitions;
}

/**
 * The form a submission belongs to. The ordinal sent by the browser is trusted
 * only when that form has the submitted entity; otherwise the one form on the
 * page with that entity that offers every submitted field is used.
 */
function pickDefinition(definitions, index, entity, submitted) {
  const at = definitions[Number.isInteger(index) && index >= 0 ? index : 0];
  if (at && (!entity || at.entity === entity)) return at;
  if (!entity) return null;
  const keys = submitted && typeof submitted === 'object' ? Object.keys(submitted) : [];
  const matches = definitions.filter((d) => d
    && d.entity === entity
    && keys.every((k) => d.fields.some((f) => f.name === k)));
  return matches.length === 1 ? matches[0] : null;
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isEmpty(value) {
  return value === undefined || value === null || value === '' || value === false;
}

/**
 * Build the Salesforce record from submitted values using only the fields in
 * the definition. Returns `{ record, errors, ignored }`.
 */
function buildRecord(definition, submitted) {
  const source = submitted && typeof submitted === 'object' && !Array.isArray(submitted)
    ? submitted : {};
  const allowed = new Map(definition.fields.map((f) => [f.name, f]));
  const ignored = Object.keys(source).filter((key) => !allowed.has(key));
  const record = {};
  const errors = [];

  definition.fields.forEach((field) => {
    let value = source[field.name];
    if (value !== undefined && value !== null && typeof value === 'object') {
      errors.push(`${field.label} has an invalid value`);
      return;
    }

    // A checkbox with options is a group submitted as `a;b`, like a multi-select.
    const multi = field.type === 'select-multiple'
      || (field.type === 'checkbox' && field.options.length > 0);
    const toggle = field.type === 'checkbox' && !multi;

    if (toggle) {
      value = value === true || value === 'true' || value === 'on';
    } else if (value !== undefined && value !== null) {
      value = String(value).trim();
      if (value.length > MAX_VALUE_LENGTH) {
        errors.push(`${field.label} is too long`);
        return;
      }
    }

    if (isEmpty(value)) {
      if (field.required && !toggle) errors.push(`${field.label} is required`);
      if (toggle) record[field.name] = false;
      return;
    }

    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      errors.push(`${field.label} must be a valid email address`);
      return;
    }
    if (field.type === 'date' && !isIsoDate(value)) {
      errors.push(`${field.label} must be a valid date`);
      return;
    }
    if (field.type === 'datetime-local') {
      const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? Date.parse(value) : NaN;
      if (Number.isNaN(time)) {
        errors.push(`${field.label} must be a valid date and time`);
        return;
      }
      value = new Date(time).toISOString();
    }
    if ((field.type === 'select' || multi) && field.options.length) {
      const picked = multi ? value.split(';') : [value];
      if (!picked.every((v) => field.options.includes(v))) {
        errors.push(`${field.label} has an unsupported value`);
        return;
      }
    }
    record[field.name] = value;
  });

  return { record, errors, ignored };
}

module.exports = {
  DENIED_FIELDS,
  definitionUrl,
  originAllowed,
  pickDefinition,
  extractFormDefinitions,
  loadFormDefinitions,
  buildRecord,
  _clearCache: () => cache.clear(),
};
