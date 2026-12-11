/*
 * Map Salesforce describe fields to HTML form controls and build an
 * `sf-form` block that embeds a JSON definition for the page block to render.
 */

/** Salesforce soapType / type → HTML input type (or select/textarea/checkbox). */
export const FIELD_TYPES = {
  string: 'text',
  textarea: 'textarea',
  email: 'email',
  phone: 'tel',
  url: 'url',
  int: 'number',
  double: 'number',
  currency: 'number',
  percent: 'number',
  boolean: 'checkbox',
  date: 'date',
  datetime: 'datetime-local',
  time: 'time',
  picklist: 'select',
  multipicklist: 'select-multiple',
  reference: 'text',
  id: 'hidden',
  base64: 'file',
  address: 'text',
  location: 'text',
  combobox: 'text',
  anyType: 'text',
};

/** Control types whose choices the author can edit as value/label pairs. */
export const OPTION_TYPES = new Set(['checkbox', 'select', 'select-multiple']);

/** Suggested entry formats per date control. Tokens: YYYY MM DD HH mm. */
export const DATE_FORMATS = {
  date: ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD-MM-YYYY', 'DD.MM.YYYY'],
  'datetime-local': ['DD/MM/YYYY HH:mm', 'MM/DD/YYYY HH:mm', 'YYYY-MM-DD HH:mm'],
};

/** True when a format has every token its control type needs. */
export function isValidDateFormat(type, format) {
  const needed = type === 'datetime-local' ? ['YYYY', 'MM', 'DD', 'HH', 'mm'] : ['YYYY', 'MM', 'DD'];
  return needed.every((token) => String(format || '').includes(token));
}

const SKIP_TYPES = new Set(['base64', 'address', 'location', 'complexvalue']);

/**
 * Choose an HTML control type for a Salesforce field describe entry.
 * @param {object} field Salesforce DescribeSObjectResult.fields[] entry
 */
export function mapFieldType(field) {
  if (!field) return 'text';
  if (field.type === 'string' && field.length > 255) return 'textarea';
  if (field.htmlFormatted && field.type === 'textarea') return 'textarea';
  return FIELD_TYPES[field.type] || 'text';
}

/**
 * Fields suitable for a create form: createable, not auto-number / calculated.
 * @param {object[]} fields
 */
export function selectableFields(fields = []) {
  return fields
    .filter((f) => f && f.createable && !f.autoNumber && !f.calculated)
    .filter((f) => !SKIP_TYPES.has(f.type))
    .filter((f) => f.name !== 'OwnerId' && f.name !== 'RecordTypeId')
    .map((f) => ({
      name: f.name,
      label: f.label || f.name,
      type: mapFieldType(f),
      sfType: f.type,
      required: f.nillable === false && !f.defaultedOnCreate,
      nillable: !!f.nillable,
      length: f.length || null,
      picklistValues: (f.picklistValues || [])
        .filter((p) => p.active !== false)
        .map((p) => ({ value: p.value, label: p.label || p.value })),
    }))
    .sort((a, b) => {
      if (a.required !== b.required) return a.required ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Compact JSON definition consumed by `blocks/sf-form`.
 * @param {{ entity: string, title?: string, submitUrl: string, fields: object[],
 *   successMessage?: string, errorMessage?: string }} opts
 */
export function buildFormDefinition({
  entity, title, submitUrl, fields, turnstileSiteKey, successMessage, errorMessage,
}) {
  const success = String(successMessage || '').trim();
  const failure = String(errorMessage || '').trim();
  return {
    entity,
    title: title || `${entity} form`,
    submit: submitUrl,
    submitLabel: 'Submit',
    // Shown by the block after a submission; its own wording applies when unset.
    ...(success ? { successMessage: success } : {}),
    ...(failure ? { errorMessage: failure } : {}),
    ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
    fields: fields.map((f) => ({
      name: f.name,
      label: f.label || f.name,
      type: f.type || 'text',
      required: !!f.required,
      options: OPTION_TYPES.has(f.type)
        ? (f.picklistValues || [])
          .map((p) => (typeof p === 'string' ? { value: p, label: p } : p))
          .map((p) => ({ value: String(p.value ?? '').trim(), label: String(p.label ?? '').trim() }))
          .filter((p) => p.value)
          .map((p) => ({ value: p.value, label: p.label || p.value }))
        : [],
      ...(DATE_FORMATS[f.type] && String(f.format || '').trim()
        ? { format: String(f.format).trim() } : {}),
    })),
  };
}

/**
 * Build an Edge Delivery `sf-form` authoring table for Document Authoring /
 * `sendHTML`. DA recognises blocks as tables whose first row is the block
 * name; later that becomes `<div class="sf-form">` on the page. The body cell
 * holds JSON that `blocks/sf-form` parses into a form.
 *
 * @param {{ entity: string, title?: string, submitUrl: string, fields: object[] }} opts
 */
export function buildFormBlockHtml(opts) {
  const definition = buildFormDefinition(opts);
  const json = JSON.stringify(definition, null, 2);
  return [
    '<table>',
    '<tbody>',
    '<tr><th>sf-form</th></tr>',
    `<tr><td><pre><code>${escapeHtml(json)}</code></pre></td></tr>`,
    '</tbody>',
    '</table>',
  ].join('');
}

/** Section children the editor does not count as blocks. */
const NON_BLOCKS = new Set([
  'default-content-wrapper', 'metadata', 'section-metadata', 'library-metadata', 'block-marker',
]);

/**
 * Read the JSON definition out of an `sf-form` block's text.
 * @returns {{ entity, title, successMessage, errorMessage, fields: object[],
 *   signature: string } | null}
 */
export function parseFormDefinition(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const signature = raw.slice(start, end + 1);
  try {
    const data = JSON.parse(signature);
    if (!data || typeof data !== 'object' || !data.entity || !Array.isArray(data.fields)) return null;
    const seen = new Set();
    const fields = data.fields
      .filter((f) => f && f.name && !seen.has(f.name) && seen.add(f.name))
      .map((f) => ({
        name: String(f.name),
        label: String(f.label || f.name),
        type: String(f.type || 'text').toLowerCase(),
        required: !!f.required,
        format: String(f.format || ''),
        options: (Array.isArray(f.options) ? f.options : [])
          .map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
          .filter((o) => o && o.value != null && o.value !== '')
          .map((o) => ({ value: String(o.value), label: String(o.label || o.value) })),
      }));
    return {
      entity: String(data.entity),
      title: data.title ? String(data.title) : '',
      successMessage: data.successMessage ? String(data.successMessage) : '',
      errorMessage: data.errorMessage ? String(data.errorMessage) : '',
      fields,
      signature,
    };
  } catch {
    return null;
  }
}

/**
 * Definition of the `sf-form` block selected in the editor, from a live
 * document snapshot (`<main>` HTML plus the zero-based block ordinal).
 * Null when the selected block is not an sf-form.
 */
export function formDefinitionAt(html, blockIndex) {
  if (!Number.isInteger(blockIndex) || blockIndex < 0) return null;
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const container = doc.querySelector('main') ?? doc.body;
  const blocks = [...container.querySelectorAll(':scope > div > div')]
    .filter((node) => node.classList[0] && !NON_BLOCKS.has(node.classList[0]));
  const block = blocks[blockIndex];
  return block?.classList[0] === 'sf-form' ? parseFormDefinition(block.textContent) : null;
}

/**
 * Definition of an `sf-form` block inside selected HTML (`getSelection`),
 * as a block div or as the authoring table. Null when there is none.
 */
export function formDefinitionIn(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const block = doc.querySelector('div.sf-form')
    || [...doc.querySelectorAll('table')].find((table) => (
      /^sf-form\b/i.test((table.querySelector('th, td')?.textContent || '').trim())
    ));
  return block ? parseFormDefinition(block.textContent) : null;
}

/**
 * Short human summary for the plugin result preview.
 */
export function formSummary({ entity, fields }) {
  const required = fields.filter((f) => f.required).length;
  const count = `${fields.length} field${fields.length === 1 ? '' : 's'}`;
  const req = required ? ` (${required} required)` : '';
  return `${entity}: ${count}${req}`;
}
