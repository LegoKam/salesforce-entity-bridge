/* eslint-disable no-underscore-dangle, global-require, import/extensions */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { main } = require('../actions/submit/index.js');
const {
  buildRecord,
  definitionUrl,
  extractFormDefinitions,
  _clearCache,
} = require('../actions/shared/form-definition');
const rateLimit = require('../actions/shared/rate-limit');
const { imsOrgAllowed, parseJsonBody } = require('../actions/shared/utils');
const { allowedEntities, matchEntity } = require('../actions/shared/salesforce');

const ORIGINS = 'https://*--site--org.aem.page,https://*--site--org.aem.live';

const DEFINITION = {
  entity: 'Lead',
  fields: [
    {
      name: 'LastName', label: 'Last Name', type: 'text', required: true,
    },
    {
      name: 'Company', label: 'Company', type: 'text', required: true,
    },
    { name: 'Email', label: 'Email', type: 'email' },
    {
      name: 'LeadSource', label: 'Source', type: 'select', options: ['Web', 'Phone'],
    },
    { name: 'HasOptedOutOfEmail', label: 'Opt out', type: 'checkbox' },
    { name: 'OwnerId', label: 'Owner', type: 'text' },
  ],
};

function pageHtml(...defs) {
  return defs.map((d) => `<div class="sf-form"><div><div><pre><code>${
    JSON.stringify(d).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  }</code></pre></div></div></div>`).join('\n');
}

function fakeFetch(html, calls = []) {
  return async (url) => {
    calls.push(url);
    return { ok: true, status: 200, text: async () => html };
  };
}

function memoryStore() {
  const data = new Map();
  return async () => ({
    get: async (k) => (data.has(k) ? { value: data.get(k) } : undefined),
    put: async (k, v) => data.set(k, v),
  });
}

const CONFIG = {
  SALESFORCE_CONSUMER_KEY: 'k',
  SALESFORCE_CONSUMER_SECRET: 's',
  SALESFORCE_REFRESH_TOKEN: 'r',
  SALESFORCE_TOKEN_URL: 'https://example.my.salesforce.com/services/oauth2/token',
  SALESFORCE_INSTANCE_URL: 'https://example.my.salesforce.com',
  ALLOWED_FORM_ORIGINS: ORIGINS,
  ALLOWED_ENTITIES: 'Lead',
  ALLOW_INSECURE_SUBMIT: 'true',
  LOG_LEVEL: 'error',
};

function request(body, ip = '203.0.113.7') {
  return {
    ...CONFIG,
    __ow_method: 'post',
    __ow_headers: { 'x-forwarded-for': ip },
    __ow_body: JSON.stringify(body),
  };
}

function validBody(overrides = {}) {
  return {
    form: { url: 'https://main--site--org.aem.live/contact', index: 0 },
    entity: 'Lead',
    fields: { LastName: 'Citizen', Company: 'Acme', Email: 'alex@example.com' },
    _sf_hp: '',
    _sf_ts: Date.now() - 10000,
    ...overrides,
  };
}

describe('form definition allowlist', () => {
  it('accepts only allowlisted https origins, with * as one branch name', () => {
    assert.equal(
      definitionUrl('https://main--site--org.aem.live/contact', ORIGINS),
      'https://main--site--org.aem.live/contact.plain.html',
    );
    assert.equal(
      definitionUrl('https://feat-x--site--org.aem.page/en/', ORIGINS),
      'https://feat-x--site--org.aem.page/en/index.plain.html',
    );
    assert.equal(definitionUrl('https://evil.com/contact', ORIGINS), null);
    assert.equal(definitionUrl('https://a--b--site--org.aem.live/x', ORIGINS), null);
    assert.equal(definitionUrl('http://main--site--org.aem.live/x', ORIGINS), null);
    assert.equal(definitionUrl('https://main--site--org.aem.live/a/../b', ORIGINS), 'https://main--site--org.aem.live/b.plain.html');
    assert.equal(definitionUrl('https://main--site--org.aem.live/x', ''), null);
  });

  it('extracts every sf-form definition in order and strips denied fields', () => {
    const defs = extractFormDefinitions(pageHtml(DEFINITION, { entity: 'Case', fields: [{ name: 'Subject' }] }));
    assert.equal(defs.length, 2);
    assert.equal(defs[0].entity, 'Lead');
    assert.ok(!defs[0].fields.some((f) => f.name === 'OwnerId'));
    assert.equal(defs[1].entity, 'Case');
  });

  it('builds the record from definition fields only and validates values', () => {
    const [def] = extractFormDefinitions(pageHtml(DEFINITION));
    const ok = buildRecord(def, {
      LastName: ' Citizen ', Company: 'Acme', LeadSource: 'Web', OwnerId: '005x', Extra: 'x',
    });
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.record, {
      LastName: 'Citizen', Company: 'Acme', LeadSource: 'Web', HasOptedOutOfEmail: false,
    });
    assert.deepEqual(ok.ignored.sort(), ['Extra', 'OwnerId']);

    const bad = buildRecord(def, { Email: 'nope', LeadSource: 'Fax', Company: { $ne: 1 } });
    assert.deepEqual(bad.errors, [
      'Last Name is required',
      'Company has an invalid value',
      'Email must be a valid email address',
      'Source has an unsupported value',
    ]);
  });
});

describe('option groups and dates', () => {
  const [def] = extractFormDefinitions(pageHtml({
    entity: 'Idea',
    fields: [
      {
        name: 'Categories', type: 'checkbox', required: true, options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }],
      },
      { name: 'Status', type: 'select', options: [{ value: 'new', label: 'New' }] },
      { name: 'Due', type: 'date', format: 'DD/MM/YYYY' },
      { name: 'When', type: 'datetime-local' },
    ],
  }));

  it('treats a checkbox with options as a validated multi-value group', () => {
    const ok = buildRecord(def, { Categories: 'a;b', Status: 'new' });
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.record, { Categories: 'a;b', Status: 'new' });
    assert.deepEqual(buildRecord(def, { Categories: 'a;zzz' }).errors, ['Categories has an unsupported value']);
    assert.deepEqual(buildRecord(def, { Categories: '' }).errors, ['Categories is required']);
    assert.deepEqual(buildRecord(def, { Categories: true }).errors, ['Categories has an unsupported value']);
  });

  it('accepts only ISO dates and normalises date-times to UTC', () => {
    const ok = buildRecord(def, { Categories: 'a', Due: '2026-12-31', When: '2026-12-10T12:30:00+05:30' });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.record.Due, '2026-12-31');
    assert.equal(ok.record.When, '2026-12-10T07:00:00.000Z');
    assert.deepEqual(
      buildRecord(def, { Categories: 'a', Due: '31/12/2026', When: 'tomorrow' }).errors,
      ['Due must be a valid date', 'When must be a valid date and time'],
    );
    assert.deepEqual(buildRecord(def, { Categories: 'a', Due: '2026-02-30' }).errors, ['Due must be a valid date']);
  });
});

describe('POST /submit', () => {
  beforeEach(() => {
    _clearCache();
    rateLimit._resetMemory();
  });

  it('creates the definition entity with allowlisted fields only', async () => {
    const created = [];
    const res = await main(request(validBody({
      fields: {
        LastName: 'Citizen', Company: 'Acme', OwnerId: '005evil', IsDeleted: true,
      },
    })), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async (_p, entity, record) => {
        created.push({ entity, record });
        return { id: '00Q1' };
      },
    });
    assert.equal(res.statusCode, 201);
    assert.deepEqual(created, [{
      entity: 'Lead',
      record: { LastName: 'Citizen', Company: 'Acme', HasOptedOutOfEmail: false },
    }]);
  });

  it('rejects a forged entity', async () => {
    const res = await main(request(validBody({ entity: 'User' })), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async () => assert.fail('should not create'),
    });
    assert.equal(res.statusCode, 400);
  });

  it('rejects forms hosted on other origins without fetching them', async () => {
    const calls = [];
    const res = await main(request(validBody({ form: { url: 'https://evil.com/x', index: 0 } })), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION), calls),
      store: memoryStore(),
    });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(calls, []);
  });

  it('silently drops honeypot and too-fast submissions', async () => {
    const deps = {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async () => assert.fail('should not create'),
    };
    const hp = await main(request(validBody({ _sf_hp: 'http://spam' })), deps);
    assert.equal(hp.statusCode, 200);
    const fast = await main(request(validBody({ _sf_ts: Date.now() })), deps);
    assert.equal(fast.statusCode, 200);
    const missing = await main(request(validBody({ _sf_ts: undefined })), deps);
    assert.equal(missing.statusCode, 200);
  });

  it('rate limits per client IP with Retry-After', async () => {
    const deps = {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async () => ({ id: '00Q1' }),
    };
    const params = (ip) => ({ ...request(validBody(), ip), SUBMIT_RATE_LIMIT: '2' });
    assert.equal((await main(params('198.51.100.1'), deps)).statusCode, 201);
    assert.equal((await main(params('198.51.100.1'), deps)).statusCode, 201);
    const limited = await main(params('198.51.100.1'), deps);
    assert.equal(limited.statusCode, 429);
    assert.ok(Number(limited.headers['Retry-After']) > 0);
    assert.equal((await main(params('198.51.100.2'), deps)).statusCode, 201);
  });

  it('falls back to in-memory limits when State is unavailable', async () => {
    const deps = {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: async () => { throw new Error('no state'); },
      createRecord: async () => ({ id: '00Q1' }),
    };
    const params = { ...request(validBody()), SUBMIT_RATE_LIMIT: '1' };
    assert.equal((await main(params, deps)).statusCode, 201);
    assert.equal((await main(params, deps)).statusCode, 429);
  });

  it('hides Salesforce error details from the caller', async () => {
    const res = await main(request(validBody()), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async () => {
        const e = new Error('FIELD_INTEGRITY_EXCEPTION: secret internals');
        e.status = 400;
        throw e;
      },
    });
    assert.equal(res.statusCode, 502);
    assert.doesNotMatch(JSON.stringify(res.body), /secret internals/);
  });

  it('names the form fields Salesforce rejected, without its messages', async () => {
    const res = await main(request(validBody()), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      createRecord: async () => {
        const e = new Error('Invalid id: 12');
        e.status = 400;
        e.details = [
          { message: 'Invalid id: 12', errorCode: 'MALFORMED_ID', fields: ['Company'] },
          { message: 'internal', errorCode: 'X', fields: ['Secret__c'] },
        ];
        throw e;
      },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.message, 'Salesforce did not accept: Company. Check this value and try again.');
    assert.doesNotMatch(JSON.stringify(res.body), /MALFORMED_ID|Invalid id|Secret__c/);
  });

  it('fails closed when ALLOWED_FORM_ORIGINS is not set', async () => {
    const res = await main({ ...request(validBody()), ALLOWED_FORM_ORIGINS: '' }, {});
    assert.equal(res.statusCode, 500);
  });
});

describe('submit hardening', () => {
  beforeEach(() => {
    _clearCache();
    rateLimit._resetMemory();
  });

  const deps = (extra = {}) => ({
    fetchImpl: fakeFetch(pageHtml(DEFINITION)),
    store: memoryStore(),
    createRecord: async () => ({ id: '00Q1' }),
    ...extra,
  });

  it('refuses entities outside ALLOWED_ENTITIES even when the page defines them', async () => {
    const lead = { ...DEFINITION, entity: 'Contact' };
    const res = await main(request(validBody({ entity: 'Contact' })), deps({
      fetchImpl: fakeFetch(pageHtml(lead)),
      createRecord: async () => assert.fail('should not create'),
    }));
    assert.equal(res.statusCode, 403);
  });

  it('creates the published entity when ALLOWED_ENTITIES is not set', async () => {
    const contact = { ...DEFINITION, entity: 'Contact' };
    let created = '';
    const res = await main({ ...request(validBody({ entity: 'Contact' })), ALLOWED_ENTITIES: '' }, deps({
      fetchImpl: fakeFetch(pageHtml(contact)),
      createRecord: async (_params, entity) => {
        created = entity;
        return { id: '0031' };
      },
    }));
    assert.equal(res.statusCode, 201);
    assert.equal(created, 'Contact');
  });

  it('does not return the Salesforce record id to visitors', async () => {
    const res = await main(request(validBody()), deps());
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.id, undefined);
  });

  it('refuses to run without Turnstile unless ALLOW_INSECURE_SUBMIT is true', async () => {
    const res = await main({ ...request(validBody()), ALLOW_INSECURE_SUBMIT: '' }, deps());
    assert.equal(res.statusCode, 500);
  });

  it('rejects a browser Origin outside the allowlist or not matching the form', async () => {
    const withOrigin = (origin) => {
      const r = request(validBody());
      r.__ow_headers.origin = origin;
      return r;
    };
    assert.equal((await main(withOrigin('https://evil.example'), deps())).statusCode, 403);
    assert.equal((await main(withOrigin('https://other--site--org.aem.live'), deps())).statusCode, 403);
    assert.equal((await main(withOrigin('https://main--site--org.aem.live'), deps())).statusCode, 201);
  });

  it('finds the right form when the ordinal points at another entity', async () => {
    const contact = { ...DEFINITION, entity: 'Contact' };
    const res = await main(request(validBody({ form: { url: 'https://main--site--org.aem.live/contact', index: 0 } })), deps({
      fetchImpl: fakeFetch(pageHtml(contact, DEFINITION)),
    }));
    assert.equal(res.statusCode, 201);
  });

  it('bounds the definition cache and remembers misses briefly', async () => {
    const calls = [];
    const missing = async (url) => { calls.push(url); return { ok: false, status: 404 }; };
    const { loadFormDefinitions } = require('../actions/shared/form-definition');
    await assert.rejects(loadFormDefinitions('https://a--site--org.aem.live/x.plain.html', { fetchImpl: missing }));
    await assert.rejects(loadFormDefinitions('https://a--site--org.aem.live/x.plain.html', { fetchImpl: missing }));
    assert.equal(calls.length, 1);
  });
});

describe('Salesforce helpers', () => {
  it('limits entities to ALLOWED_ENTITIES only when it is set', () => {
    assert.deepEqual(allowedEntities({ ALLOWED_ENTITIES: 'Lead, Contact' }), ['Lead', 'Contact']);
    assert.deepEqual(allowedEntities({ SALESFORCE_OBJECT_NAME: 'Lead' }), []);
    assert.deepEqual(allowedEntities({}), []);
    assert.equal(matchEntity({ ALLOWED_ENTITIES: 'Lead' }, 'lead'), 'Lead');
    assert.equal(matchEntity({ ALLOWED_ENTITIES: 'Lead' }, 'User'), '');
    assert.equal(matchEntity({}, 'Account'), 'Account');
    assert.equal(matchEntity({}, 'Lead/../x'), 'Leadx');
  });

  it('never lets the request body override deployed inputs', () => {
    const merged = parseJsonBody({
      SALESFORCE_TOKEN_URL: 'https://good.example',
      __ow_body: JSON.stringify({ SALESFORCE_TOKEN_URL: 'https://evil.example', entity: 'Lead' }),
    });
    assert.equal(merged.SALESFORCE_TOKEN_URL, 'https://good.example');
    assert.equal(merged.entity, 'Lead');
  });

  it('reuses the access token and refreshes once on 401', async () => {
    const sf = require('../actions/shared/salesforce');
    sf._clearTokenCache();
    const config = {
      SALESFORCE_CONSUMER_KEY: 'k',
      SALESFORCE_CONSUMER_SECRET: 's',
      SALESFORCE_REFRESH_TOKEN: 'r',
      SALESFORCE_TOKEN_URL: 'https://example.my.salesforce.com/services/oauth2/token',
      SALESFORCE_INSTANCE_URL: 'https://example.my.salesforce.com',
    };
    const original = global.fetch;
    const calls = [];
    let expired = true;
    global.fetch = async (url) => {
      calls.push(url);
      if (url.endsWith('/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: `t${calls.length}` }) };
      }
      if (expired) {
        expired = false;
        return { ok: false, status: 401, text: async () => '[]' };
      }
      return { ok: true, status: 200, text: async () => '{"ok":true}' };
    };
    try {
      assert.deepEqual(await sf.sfFetch(config, '/sobjects'), { ok: true });
      await sf.sfFetch(config, '/sobjects');
      // token, 401, token again, retry, then a cached-token call
      assert.equal(calls.filter((u) => u.endsWith('/token')).length, 2);
      assert.equal(calls.length, 5);
    } finally {
      global.fetch = original;
      sf._clearTokenCache();
    }
  });
});

describe('Cloudflare Turnstile', () => {
  beforeEach(() => {
    _clearCache();
    rateLimit._resetMemory();
  });

  const { verifyTurnstile } = require('../actions/shared/turnstile');

  function siteverify(result, calls = []) {
    return async (url, init) => {
      calls.push({ url, body: new URLSearchParams(init.body) });
      return { ok: true, json: async () => result };
    };
  }

  it('verifies the token with Cloudflare and checks the hostname', async () => {
    const calls = [];
    const ok = await verifyTurnstile({
      secret: 'sec',
      token: 'tok',
      remoteIp: '203.0.113.7',
      expectedAction: 'sf-form',
      expectedHostname: 'main--site--org.aem.live',
      fetchImpl: siteverify({ success: true, action: 'sf-form', hostname: 'main--site--org.aem.live' }, calls),
    });
    assert.deepEqual(ok, { success: true });
    assert.equal(calls[0].body.get('secret'), 'sec');
    assert.equal(calls[0].body.get('response'), 'tok');
    assert.equal(calls[0].body.get('remoteip'), '203.0.113.7');

    const expect = {
      secret: 'sec', token: 'tok', expectedAction: 'sf-form', expectedHostname: 'main--site--org.aem.live',
    };
    const wrongHost = await verifyTurnstile({
      ...expect, fetchImpl: siteverify({ success: true, action: 'sf-form', hostname: 'evil.com' }),
    });
    assert.equal(wrongHost.success, false);
    const wrongAction = await verifyTurnstile({
      ...expect, fetchImpl: siteverify({ success: true, action: 'login', hostname: 'main--site--org.aem.live' }),
    });
    assert.equal(wrongAction.success, false);
    const httpError = await verifyTurnstile({
      ...expect, fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ success: true }) }),
    });
    assert.equal(httpError.success, false);

    const rejected = await verifyTurnstile({
      ...expect, fetchImpl: siteverify({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    });
    assert.deepEqual(rejected, { success: false, reason: 'timeout-or-duplicate' });

    const missing = await verifyTurnstile({ ...expect, token: '', fetchImpl: assert.fail });
    assert.equal(missing.success, false);
  });

  it('requires a valid token when TURNSTILE_SECRET_KEY is set', async () => {
    const seen = [];
    const deps = (success) => ({
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      verifyTurnstile: async (args) => {
        seen.push(args);
        return { success, reason: 'test' };
      },
      createRecord: async () => ({ id: '00Q1' }),
    });
    const params = (token) => ({
      ...request(validBody({ turnstileToken: token })),
      TURNSTILE_SECRET_KEY: 'sec',
    });

    assert.equal((await main(params('bad'), deps(false))).statusCode, 403);
    assert.equal((await main(params('good'), deps(true))).statusCode, 201);
    assert.equal(seen[1].token, 'good');
    assert.equal(seen[1].expectedHostname, 'main--site--org.aem.live');
  });

  it('skips verification when no secret is configured', async () => {
    const res = await main(request(validBody()), {
      fetchImpl: fakeFetch(pageHtml(DEFINITION)),
      store: memoryStore(),
      verifyTurnstile: async () => assert.fail('should not verify'),
      createRecord: async () => ({ id: '00Q1' }),
    });
    assert.equal(res.statusCode, 201);
  });
});

describe('client IP for rate limiting', () => {
  it('ignores spoofed X-Forwarded-For entries prepended by the client', () => {
    const ip = (xff, extra = {}) => rateLimit.clientIp({ __ow_headers: { 'x-forwarded-for': xff }, ...extra });
    assert.equal(ip('49.47.219.1,130.176.184.114,10.156.68.32'), '49.47.219.1');
    assert.equal(ip('1.2.3.4,9.9.9.9,49.47.219.1,130.176.184.114,10.156.68.32'), '49.47.219.1');
    assert.equal(ip('49.47.219.1'), '49.47.219.1');
    assert.equal(ip('a,b,c', { TRUSTED_PROXY_HOPS: '0' }), 'c');
    assert.equal(rateLimit.clientIp({ __ow_headers: {} }), 'unknown');
  });
});

describe('IMS org allowlist for authoring actions', () => {
  it('requires x-gw-ims-org-id to be allowlisted and fails closed', () => {
    const headers = { 'x-gw-ims-org-id': 'ABC@AdobeOrg' };
    assert.equal(imsOrgAllowed({ ALLOWED_IMS_ORG_IDS: 'ABC@AdobeOrg', __ow_headers: headers }), true);
    assert.equal(imsOrgAllowed({ ALLOWED_IMS_ORG_IDS: 'XYZ@AdobeOrg', __ow_headers: headers }), false);
    assert.equal(imsOrgAllowed({ ALLOWED_IMS_ORG_IDS: '', __ow_headers: headers }), false);
  });
});
