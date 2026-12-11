/**
 * Salesforce Entity Bridge form block.
 *
 * Preferred authoring (plugin Insert at cursor): one cell of JSON
 *   {
 *     "entity": "Lead",
 *     "title": "Lead form",
 *     "submit": "https://…/submit",
 *     "fields": [{ "name", "label", "type", "required", "options" }]
 *   }
 *
 * Submissions are checked server-side against the JSON definition published
 * on this page, so forms render and submit only from a published page.
 *
 * Legacy table rows still render, but cannot submit:
 *   entity | Lead
 *   title  | Lead form
 *   submit | https://…/submit
 *   First Name | FirstName | text | required |
 */

import { getMetadata, loadScript } from '../../scripts/aem.js';
import { isRuntimeUrl } from '../../scripts/runtime-url.js';

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function textOf(cell) {
  return (cell?.textContent || '').trim();
}

function extractJsonText(block) {
  const code = block.querySelector('code, pre');
  const raw = (code?.textContent || block.textContent || '').trim();
  if (!raw) return null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  return raw.slice(start, end + 1);
}

function parseJsonDefinition(block) {
  const jsonText = extractJsonText(block);
  if (!jsonText) return null;
  try {
    const data = JSON.parse(jsonText);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (!data.entity || !Array.isArray(data.fields)) return null;
    return {
      entity: String(data.entity),
      title: data.title ? String(data.title) : '',
      submitUrl: String(data.submit || data.submitUrl || data.action || ''),
      submitLabel: String(data.submitLabel || 'Submit'),
      successMessage: String(data.successMessage || '').trim(),
      errorMessage: String(data.errorMessage || '').trim(),
      turnstileSiteKey: String(data.turnstileSiteKey || ''),
      fields: data.fields.map((f) => ({
        label: f.label || f.name,
        name: f.name,
        type: String(f.type || 'text').toLowerCase(),
        required: !!f.required,
        format: String(f.format || ''),
        picklist: (f.options || f.picklist || []).map((o) => (
          typeof o === 'string'
            ? { value: o, label: o }
            : { value: o.value, label: o.label || o.value }
        )).filter((o) => o.value),
      })).filter((f) => f.name),
    };
  } catch {
    return null;
  }
}

function parseLegacyRows(block) {
  const rows = [...block.children].map((row) => [...row.children].map(textOf));
  const meta = {
    entity: '', title: '', submitUrl: '', submitLabel: 'Submit',
  };
  const fields = [];

  rows.forEach((cols) => {
    const [a, b, c, d, e] = cols;
    const key = (a || '').toLowerCase();
    if (key === 'entity' && b) {
      meta.entity = b;
      return;
    }
    if (key === 'title' && b) {
      meta.title = b;
      return;
    }
    if ((key === 'submit' || key === 'submit url' || key === 'action') && b) {
      meta.submitUrl = b;
      return;
    }
    if (!a || !b) return;
    fields.push({
      label: a,
      name: b,
      type: (c || 'text').toLowerCase(),
      required: (d || '').toLowerCase() === 'required',
      picklist: (e || '').split('|').map((v) => v.trim()).filter(Boolean)
        .map((value) => ({ value, label: value })),
    });
  });

  return { ...meta, fields };
}

function parseBlock(block) {
  return parseJsonDefinition(block) || parseLegacyRows(block);
}

const DATE_TOKENS = {
  YYYY: '(\\d{4})', MM: '(\\d{1,2})', DD: '(\\d{1,2})', HH: '(\\d{1,2})', mm: '(\\d{2})',
};

/**
 * Compile an entry format such as `DD/MM/YYYY` or `DD/MM/YYYY HH:mm`.
 * Returns null when the format lacks the parts the field type needs, in which
 * case the block falls back to the browser's native picker.
 */
function compileDateFormat(format, withTime) {
  const needed = withTime ? ['YYYY', 'MM', 'DD', 'HH', 'mm'] : ['YYYY', 'MM', 'DD'];
  if (!format || !needed.every((t) => format.includes(t))) return null;
  const order = [];
  const source = format
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/YYYY|MM|DD|HH|mm/g, (token) => {
      order.push(token);
      return DATE_TOKENS[token];
    });
  const regex = new RegExp(`^${source}$`);
  return (text) => {
    const match = String(text).trim().match(regex);
    if (!match) return null;
    const parts = {};
    order.forEach((token, i) => { parts[token] = Number(match[i + 1]); });
    const date = new Date(parts.YYYY, parts.MM - 1, parts.DD, parts.HH || 0, parts.mm || 0);
    const real = date.getFullYear() === parts.YYYY && date.getMonth() === parts.MM - 1
      && date.getDate() === parts.DD && date.getHours() === (parts.HH || 0);
    if (!real) return null;
    if (withTime) return date.toISOString();
    const pad = (n) => String(n).padStart(2, '0');
    return `${parts.YYYY}-${pad(parts.MM)}-${pad(parts.DD)}`;
  };
}

function isDateType(field) {
  return field.type === 'date' || field.type === 'datetime-local';
}

/**
 * Build the control for one field.
 * @returns {{ node: HTMLElement, read: () => (string|boolean), group: boolean }}
 */
function createControl(field) {
  const id = `sf-${field.name.replace(/[^A-Za-z0-9_-]/g, '_')}`;
  let control;
  let read;

  if (field.type === 'checkbox' && field.picklist.length) {
    // Checkbox group: one box per option, submitted as `a;b` like a multi-select.
    const group = document.createElement('div');
    group.className = 'sf-form-options';
    group.id = id;
    group.setAttribute('role', 'group');
    const boxes = field.picklist.map((opt, i) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = `${id}-${i}`;
      box.value = opt.value;
      const label = document.createElement('label');
      label.htmlFor = box.id;
      label.textContent = opt.label;
      const row = document.createElement('div');
      row.className = 'sf-form-option';
      row.append(box, label);
      group.append(row);
      return box;
    });
    const sync = () => {
      const missing = field.required && !boxes.some((b) => b.checked);
      boxes[0].setCustomValidity(missing ? 'Select at least one option.' : '');
    };
    group.addEventListener('change', sync);
    sync();
    return {
      node: group,
      group: true,
      read: () => boxes.filter((b) => b.checked).map((b) => b.value).join(';'),
      reset: sync,
    };
  }

  const parseDate = isDateType(field)
    ? compileDateFormat(field.format, field.type === 'datetime-local') : null;

  if (field.type === 'textarea') {
    control = document.createElement('textarea');
    control.rows = 4;
  } else if (field.type === 'select' || field.type === 'select-multiple') {
    control = document.createElement('select');
    if (field.type === 'select-multiple') control.multiple = true;
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = field.required ? 'Select…' : '—';
    control.append(blank);
    field.picklist.forEach((opt) => {
      const option = document.createElement('option');
      option.value = opt.value;
      option.textContent = opt.label;
      control.append(option);
    });
    if (control.multiple) {
      read = () => [...control.selectedOptions].map((o) => o.value).filter(Boolean).join(';');
    }
  } else if (field.type === 'checkbox') {
    control = document.createElement('input');
    control.type = 'checkbox';
    read = () => control.checked;
  } else if (parseDate) {
    // Author-chosen entry format; Salesforce still receives ISO 8601.
    control = document.createElement('input');
    control.type = 'text';
    control.inputMode = 'numeric';
    control.autocomplete = 'off';
    control.placeholder = field.format;
    control.addEventListener('input', () => {
      const bad = control.value.trim() && !parseDate(control.value);
      control.setCustomValidity(bad ? `Enter a valid date as ${field.format}.` : '');
    });
    read = () => (control.value.trim() ? parseDate(control.value) || '' : '');
  } else if (field.type === 'datetime-local') {
    control = document.createElement('input');
    control.type = 'datetime-local';
    // The picker has no time zone; send the visitor's local time as UTC ISO.
    read = () => {
      const date = control.value ? new Date(control.value) : null;
      return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
    };
  } else {
    control = document.createElement('input');
    control.type = field.type || 'text';
  }

  control.id = id;
  control.name = field.name;
  if (field.required && field.type !== 'checkbox') control.required = true;
  return { node: control, group: false, read: read || (() => control.value) };
}

function setStatus(el, type, message) {
  el.hidden = false;
  el.dataset.type = type;
  el.textContent = message;
}

const TURNSTILE_WAIT_MS = 20000;

let turnstileApi = null;

/**
 * Load the Turnstile script once per page. Several forms share one promise:
 * `loadScript` resolves at once for a script tag that exists but is still
 * loading, which would leave later forms without `window.turnstile`.
 */
function loadTurnstile() {
  if (!turnstileApi) {
    turnstileApi = loadScript(TURNSTILE_SRC, { async: '', defer: '' })
      .then(() => window.turnstile || null);
  }
  return turnstileApi;
}

/**
 * Render a Cloudflare Turnstile widget into `container`. The widget is shown
 * and starts its check as soon as it renders, before the visitor submits.
 *
 * `onChange(token, errorCode)` runs whenever the check passes (a token), or
 * is lost, pending again, or failed (an empty token).
 *
 * `token()` resolves with a fresh token, waiting for a challenge that is still
 * running, and resolves with '' if the challenge fails or takes too long.
 * @returns {Promise<{ token: () => Promise<string>, reset: () => void, error: () => string }>}
 */
async function renderTurnstile(container, siteKey, onChange = () => {}) {
  const turnstile = await loadTurnstile();
  if (!turnstile) throw new Error('Turnstile did not load');

  let current = '';
  let lastError = '';
  let waiters = [];
  const settle = (value) => {
    waiters.forEach((resolve) => resolve(value));
    waiters = [];
  };
  const lose = () => {
    current = '';
    onChange('');
  };

  const widgetId = turnstile.render(container, {
    sitekey: siteKey,
    action: 'sf-form',
    appearance: 'always',
    retry: 'auto',
    'refresh-expired': 'auto',
    callback: (token) => {
      current = token;
      lastError = '';
      settle(token);
      onChange(token);
    },
    'expired-callback': lose,
    'timeout-callback': lose,
    'error-callback': (code) => {
      current = '';
      lastError = String(code || 'unknown');
      settle('');
      onChange('', lastError);
      return true; // handled here; Turnstile keeps retrying on its own
    },
  });

  return {
    token: () => {
      if (current) return Promise.resolve(current);
      return new Promise((resolve) => {
        waiters.push(resolve);
        setTimeout(() => resolve(''), TURNSTILE_WAIT_MS);
      });
    },
    reset: () => {
      lose();
      turnstile.reset(widgetId);
    },
    error: () => lastError,
  };
}

/**
 * True when the page is rendered inside an editor (the da.live canvas, the
 * Universal Editor, a Sidekick preview frame) rather than visited directly.
 * Editors show the page in a frame on a host Turnstile is not registered for,
 * and a form cannot be submitted from there anyway.
 */
function isAuthoring() {
  let framed = true; // a cross-origin parent throws: also a frame
  try {
    framed = window.self !== window.top;
  } catch { /* keep true */ }
  return framed || /(^|\.)da\.(live|page)$/.test(window.location.hostname);
}

/** Resolves once `node` is displayed and scrolled into (or near) view. */
function whenVisible(node) {
  return new Promise((resolve) => {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      resolve();
    }, { rootMargin: '200px' });
    observer.observe(node);
  });
}

function honeypot() {
  const wrap = document.createElement('div');
  wrap.className = 'sf-form-hp';
  wrap.setAttribute('aria-hidden', 'true');
  const input = document.createElement('input');
  input.type = 'text';
  input.name = '_sf_hp';
  input.tabIndex = -1;
  input.autocomplete = 'off';
  wrap.append(input);
  return { wrap, input };
}

export default function decorate(block) {
  const formIndex = [...document.querySelectorAll('div.sf-form')].indexOf(block);
  const renderedAt = Date.now();
  const def = parseBlock(block);
  if (!def.entity || !def.fields.length) {
    block.innerHTML = '<p class="sf-form-error">This Salesforce form is missing an entity or fields.</p>';
    return;
  }

  const form = document.createElement('form');
  form.className = 'sf-form-el';
  form.noValidate = false;

  if (def.title) {
    const heading = document.createElement('h2');
    heading.className = 'sf-form-title';
    heading.textContent = def.title;
    form.append(heading);
  }

  const trap = honeypot();
  form.append(trap.wrap);

  const grid = document.createElement('div');
  grid.className = 'sf-form-grid';

  const controls = [];
  def.fields.forEach((field) => {
    const built = createControl(field);
    const control = built.node;
    controls.push({ field, built });
    if (field.type === 'hidden') {
      form.append(control);
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = `sf-form-field sf-form-field-${field.type}`;
    if (field.type === 'textarea') wrap.classList.add('sf-form-field-wide');

    const label = document.createElement(built.group ? 'span' : 'label');
    label.className = 'sf-form-label';
    if (built.group) {
      label.id = `${control.id}-label`;
      control.setAttribute('aria-labelledby', label.id);
      wrap.classList.add('sf-form-field-wide');
    } else {
      label.htmlFor = control.id;
    }
    label.textContent = field.label;
    if (field.required) {
      const req = document.createElement('abbr');
      req.title = 'required';
      req.textContent = ' *';
      label.append(req);
    }

    if (field.type === 'checkbox' && !built.group) {
      wrap.classList.add('sf-form-field-check');
      wrap.append(control, label);
    } else {
      wrap.append(label, control);
    }
    grid.append(wrap);
  });

  form.append(grid);

  const actions = document.createElement('div');
  actions.className = 'sf-form-actions';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button primary';
  submit.textContent = def.submitLabel || 'Submit';
  actions.append(submit);

  const status = document.createElement('p');
  status.className = 'sf-form-status';
  status.hidden = true;
  status.setAttribute('aria-live', 'polite');

  // With Turnstile, Submit stays disabled until the check has passed, and is
  // disabled again whenever the token is used, expires, or the check fails.
  const siteKey = def.turnstileSiteKey || getMetadata('turnstile-site-key');
  const VERIFY_FAILED = 'We could not verify your browser';
  const VERIFY_HELP = 'Complete the check above if one is shown, or turn off ad blockers and privacy extensions for this page and reload.';
  let busy = false;
  let verified = !siteKey;
  let verifyMessage = false; // the status line is showing a verification error
  const syncSubmit = () => { submit.disabled = busy || !verified; };
  let captchaReady = null;
  let widget = null;
  let spent = false; // submitted successfully: the widget is put away until the form is used again
  if (siteKey && isAuthoring()) {
    // Never load Turnstile while authoring: Submit stays disabled instead.
    setStatus(status, 'info', 'Verification and submitting are turned off while editing. Preview or publish the page to try the form.');
  } else if (siteKey) {
    widget = document.createElement('div');
    widget.className = 'sf-form-captcha';
    form.append(widget);
    // A token works once. After a successful submission the check is not run
    // again until the visitor starts filling in the form for another one.
    form.addEventListener('input', async () => {
      if (!spent) return;
      spent = false;
      widget.hidden = false;
      (await captchaReady)?.reset();
    });
    // Turnstile retries a failed check by itself and often passes on the next
    // try, so only a second failure in a row is reported to the visitor.
    let failures = 0;
    const onCheck = (token, code) => {
      verified = !!token;
      syncSubmit();
      if (code) {
        failures += 1;
        if (failures < 2) return;
        verifyMessage = true;
        setStatus(status, 'error', `${VERIFY_FAILED} (Cloudflare error ${code}). ${VERIFY_HELP}`);
      } else if (token) {
        failures = 0;
        if (!verifyMessage) return;
        verifyMessage = false;
        status.hidden = true;
      }
    };
    // Start the check when the form is on screen, not while the page is still
    // loading and the section is hidden: a check started then tends to fail.
    captchaReady = whenVisible(widget)
      .then(() => renderTurnstile(widget, siteKey, onCheck))
      .catch(() => {
        verifyMessage = true;
        setStatus(status, 'error', `The verification check did not load, so this form cannot be submitted. ${VERIFY_HELP}`);
        return null;
      });
  }
  syncSubmit();
  form.append(actions, status);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!def.submitUrl) {
      setStatus(status, 'error', 'No App Builder submit URL is configured on this form.');
      return;
    }
    // Never post visitor data anywhere but an App Builder web action.
    if (!isRuntimeUrl(def.submitUrl.replace(/\/submit\/?$/, ''))) {
      setStatus(status, 'error', 'This form\'s submit URL is not an App Builder address.');
      return;
    }
    if (!form.reportValidity()) return;

    busy = true;
    syncSubmit();
    let captcha = null;
    let turnstileToken = '';
    if (captchaReady) {
      // Submit is only enabled once verified, so the token is normally ready.
      captcha = await captchaReady;
      turnstileToken = captcha ? await captcha.token() : '';
      if (!turnstileToken) {
        const code = captcha?.error();
        verifyMessage = true;
        setStatus(status, 'error', `${VERIFY_FAILED}${code ? ` (Cloudflare error ${code})` : ''}. ${VERIFY_HELP}`);
        busy = false;
        syncSubmit();
        return;
      }
    }

    const values = {};
    controls.forEach(({ field, built }) => { values[field.name] = built.read(); });
    const payload = {
      form: { url: `${window.location.origin}${window.location.pathname}`, index: Math.max(formIndex, 0) },
      entity: def.entity,
      fields: values,
      _sf_hp: trap.input.value,
      _sf_ts: renderedAt,
      ...(turnstileToken ? { turnstileToken } : {}),
    };

    setStatus(status, 'info', 'Submitting to Salesforce…');

    try {
      const resp = await fetch(def.submitUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { message: text };
      }
      if (!resp.ok || data?.status === 'failure') {
        const reason = data?.error || data?.message || `Submit failed (${resp.status})`;
        // With an author's failed message, the server's reason is kept only
        // when it tells the visitor what to fix (a bad value, too many tries).
        const fixable = resp.status === 400 || resp.status === 429;
        const parts = def.errorMessage ? [def.errorMessage, fixable ? reason : ''] : [reason];
        throw new Error(parts.filter(Boolean).join(' '));
      }
      setStatus(status, 'success', def.successMessage || data?.message || 'Thank you. Your submission was received.');
      form.reset();
      controls.forEach(({ built }) => built.reset?.());
      if (captcha) {
        // Done: put the widget away rather than running the check again.
        spent = true;
        verified = false;
        widget.hidden = true;
      }
    } catch (error) {
      // A network failure (TypeError) has no message worth showing a visitor.
      setStatus(status, 'error', (error instanceof TypeError && def.errorMessage) || error.message);
      // The token is used up; check again so the visitor can retry.
      captcha?.reset();
    } finally {
      busy = false;
      syncSubmit();
    }
  });

  block.replaceChildren(form);
}
