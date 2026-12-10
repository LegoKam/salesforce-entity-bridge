/*
 * Salesforce access from the plugin goes through App Builder web actions
 * (browser → Runtime → Salesforce). Runtime holds the Connected App secrets.
 * Authoring calls carry the author's IMS token; Runtime rejects them unless
 * the author belongs to `settings.imsOrgId` and that org is allowlisted.
 */

import { parseEntityList } from './secrets.js';

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

/** The author's IMS token is sent to this URL, so only Adobe I/O Runtime hosts are allowed. */
function assertRuntimeUrl(root) {
  let url;
  try {
    url = new URL(root);
  } catch {
    throw new Error('The App Builder URL in Settings is not a valid URL.');
  }
  if (url.protocol !== 'https:' || !/\.(adobeioruntime\.net|adobeio-static\.net)$/.test(url.hostname)) {
    throw new Error('The App Builder URL must be an https://….adobeioruntime.net or ….adobeio-static.net address.');
  }
}

function actionUrl(base, name) {
  const root = trimSlash(base);
  if (!root) throw new Error('Set the App Builder URL in Settings.');
  assertRuntimeUrl(root);
  // Accept either the package base or a full action URL.
  if (/\/(entities|describe|submit)\/?$/.test(root)) {
    return root.replace(/\/(entities|describe|submit)\/?$/, `/${name}`);
  }
  return `${root}/${name}`;
}

async function callAction(settings, name, body = {}, { signal } = {}) {
  const url = actionUrl(settings.appBuilderUrl, name);
  if (!settings.token) throw new Error('Sign in to da.live again: no IMS token is available.');
  if (!settings.imsOrgId) throw new Error('Set the IMS org ID in Settings.');
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.token}`,
      'x-gw-ims-org-id': settings.imsOrgId,
    },
    body: JSON.stringify(body),
    signal,
  });
  let payload = null;
  const text = await resp.text();
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { error: text };
  }
  if (resp.status === 401 || resp.status === 403) {
    throw new Error(`App Builder refused your sign-in (${resp.status}). Check the IMS org ID in Settings and that your Adobe ID belongs to it.`);
  }
  if (!resp.ok || payload?.status === 'failure') {
    const message = payload?.error
      || payload?.message
      || `App Builder ${name} failed (${resp.status}).`;
    throw new Error(message);
  }
  return payload;
}

/**
 * List createable Salesforce sObjects (entities) via App Builder.
 * @returns {Promise<{ name: string, label: string }[]>}
 */
export async function listEntities(settings, options) {
  const only = parseEntityList(settings.entities);
  const data = await callAction(settings, 'entities', only.length ? { only } : {}, options);
  const wanted = only.map((name) => name.toLowerCase());
  const entities = (data?.entities || data?.sobjects || []).filter((e) => !wanted.length
    || wanted.includes(String(e.name || e.apiName).toLowerCase())
    || wanted.includes(String(e.label || '').toLowerCase()));
  return entities
    .map((e) => ({
      name: e.name || e.apiName,
      label: e.label || e.name || e.apiName,
      createable: e.createable !== false,
    }))
    .filter((e) => e.name && e.createable)
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Describe one sObject and return its fields.
 * @returns {Promise<{ name: string, label: string, fields: object[] }>}
 */
export async function describeEntity(settings, entityName, options) {
  if (!entityName) throw new Error('Choose a Salesforce entity.');
  const data = await callAction(settings, 'describe', { entity: entityName }, options);
  return {
    name: data?.name || entityName,
    label: data?.label || entityName,
    fields: data?.fields || [],
  };
}

/**
 * Smoke-test App Builder + Salesforce token exchange.
 */
export async function testConnection(settings, options) {
  const entities = await listEntities(settings, options);
  return {
    ok: true,
    count: entities.length,
    sample: entities.slice(0, 5).map((e) => e.name),
  };
}

export function submitActionUrl(settings) {
  return actionUrl(settings.appBuilderUrl, 'submit');
}
