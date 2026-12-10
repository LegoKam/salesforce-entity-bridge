import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { upsertSettings, readSettings, parseEntityList, isConfigured, KEYS } from '../tools/salesforce-entity-bridge/secrets.js';
import {
  buildFormDefinition, buildFormBlockHtml, parseFormDefinition, mapFieldType, selectableFields, isValidDateFormat,
} from '../tools/salesforce-entity-bridge/form-builder.js';
import { parseRuntimeUrl, isRuntimeUrl } from '../scripts/runtime-url.js';

describe('settings sheet', () => {
  it('creates a multi-sheet config and round-trips settings', () => {
    const json = upsertSettings(null, { appBuilderUrl: 'https://x.adobeioruntime.net/api/v1/web/p', imsOrgId: 'A@AdobeOrg' });
    assert.equal(json[':type'], 'multi-sheet');
    const settings = readSettings(json);
    assert.equal(settings.imsOrgId, 'A@AdobeOrg');
    assert.equal(isConfigured(settings), true);
  });

  it('keeps other rows and drops retired credential rows', () => {
    const json = {
      ':type': 'multi-sheet',
      ':names': ['secrets'],
      secrets: { data: [{ key: 'sf.client-secret', value: 'x' }, { key: 'other', value: '1' }] },
    };
    const next = upsertSettings(json, { entities: 'Lead' });
    const keys = next.secrets.data.map((r) => r.key);
    assert.ok(keys.includes('other'));
    assert.ok(!keys.includes('sf.client-secret'));
    assert.ok(keys.includes(KEYS.entities));
  });

  it('parses the entity list without blanks or duplicates', () => {
    assert.deepEqual(parseEntityList(' Lead, Account ,,Lead'), ['Lead', 'Account']);
  });
});

describe('form builder', () => {
  it('maps Salesforce types to controls and keeps only creatable fields', () => {
    assert.equal(mapFieldType({ type: 'string', length: 500 }), 'textarea');
    assert.equal(mapFieldType({ type: 'picklist' }), 'select');
    const fields = selectableFields([
      { name: 'LastName', label: 'Last', type: 'string', createable: true, nillable: false },
      { name: 'OwnerId', type: 'reference', createable: true },
      { name: 'Calc', type: 'string', createable: true, calculated: true },
    ]);
    assert.deepEqual(fields.map((f) => f.name), ['LastName']);
    assert.equal(fields[0].required, true);
  });

  it('round-trips a definition through the block HTML and escapes markup', () => {
    const html = buildFormBlockHtml({
      entity: 'Lead',
      title: '<b>x</b>',
      submitUrl: 'https://x.adobeioruntime.net/api/v1/web/p/submit',
      fields: [{ name: 'Email', label: 'E', type: 'email', required: true }],
    });
    assert.ok(!html.includes('<b>x</b>'));
    const text = html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const parsed = parseFormDefinition(text);
    assert.equal(parsed.entity, 'Lead');
    assert.equal(parsed.fields[0].name, 'Email');
  });

  it('only keeps a date format on date fields', () => {
    const def = buildFormDefinition({
      entity: 'Lead',
      submitUrl: 'u',
      fields: [{ name: 'D', type: 'date', format: 'DD/MM/YYYY' }, { name: 'T', type: 'text', format: 'DD/MM/YYYY' }],
    });
    assert.equal(def.fields[0].format, 'DD/MM/YYYY');
    assert.equal(def.fields[1].format, undefined);
    assert.equal(isValidDateFormat('date', 'DD/MM'), false);
  });
});

describe('Runtime URL check', () => {
  it('accepts web action URLs on Runtime hosts only', () => {
    assert.ok(isRuntimeUrl('https://ns.adobeioruntime.net/api/v1/web/salesforce-entity-bridge'));
    assert.ok(isRuntimeUrl('https://ns.adobeio-static.net/api/v1/web/salesforce-entity-bridge/submit'));
  });

  it('rejects look-alikes, http, credentials, ports and queries', () => {
    [
      'http://ns.adobeioruntime.net/api/v1/web/p',
      'https://adobeioruntime.net.evil.com/api/v1/web/p',
      'https://evil.com/api/v1/web/p',
      'https://u:p@ns.adobeioruntime.net/api/v1/web/p',
      'https://ns.adobeioruntime.net:8443/api/v1/web/p',
      'https://ns.adobeioruntime.net/api/v1/web/p?x=1',
      'https://ns.adobeioruntime.net/other',
      'not a url',
    ].forEach((u) => assert.equal(parseRuntimeUrl(u), null, u));
  });
});
