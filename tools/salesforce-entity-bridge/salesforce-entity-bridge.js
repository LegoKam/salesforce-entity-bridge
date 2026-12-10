// eslint-disable-next-line import/no-unresolved
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import {
  isConfigured,
  loadSettings,
  parseEntityList,
  saveSettings,
} from './secrets.js';
import {
  describeEntity,
  listEntities,
  submitActionUrl,
  testConnection,
} from './salesforce.js';
import {
  DATE_FORMATS,
  FIELD_TYPES,
  OPTION_TYPES,
  buildFormBlockHtml,
  formSummary,
  isValidDateFormat,
  selectableFields,
} from './form-builder.js';

const TYPE_OPTIONS = [...new Set(Object.values(FIELD_TYPES))];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([name, value]) => {
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (value === true) node.setAttribute(name, '');
    else if (value !== false && value != null) node.setAttribute(name, value);
  });
  node.append(...children.filter((child) => child != null));
  return node;
}

function field(label, control, hint) {
  return el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), control, hint);
}

function setStatus(node, message = '', type = 'info') {
  node.textContent = message;
  node.dataset.type = type;
  node.hidden = !message;
}

(async function init() {
  const sdk = await DA_SDK;
  const { context, actions } = sdk;
  const { org } = context;
  let { token } = sdk;
  window.addEventListener('message', (e) => {
    if (e.data?.token) token = e.data.token;
  });

  const withAuth = (settings) => ({ ...settings, token });

  const state = {
    settings: {
      appBuilderUrl: '',
      imsOrgId: '',
      turnstileSiteKey: '',
      entities: '',
    },
    entities: [],
    entityFilter: '',
    selectedEntity: null,
    fields: [],
    selected: new Map(), // apiName → { ...field, type, required }
    showSelectedOnly: false,
    title: '',
    selection: '',
    result: '',
    resultMeta: null,
    loadFailed: false,
    controller: null,
  };

  /* ---------- Shared UI bits ---------- */

  const notice = el('p', { class: 'notice', hidden: true });
  const status = el('p', { class: 'status', role: 'status', hidden: true });
  const entitySearch = el('input', {
    type: 'search',
    placeholder: 'Filter entities…',
    autocomplete: 'off',
  });
  const entityList = el('ul', { class: 'entity-list' });
  const loadEntitiesBtn = el('button', { type: 'button' }, 'Load entities');
  const fieldList = el('ul', { class: 'field-list' });
  const titleInput = el('input', {
    type: 'text',
    placeholder: 'Form title (optional)',
    autocomplete: 'off',
  });
  const selectRequiredBtn = el('button', { type: 'button', class: 'quiet' }, 'Select required');
  const selectAllBtn = el('button', { type: 'button', class: 'quiet' }, 'Select all');
  const clearFieldsBtn = el('button', { type: 'button', class: 'quiet' }, 'Clear');
  const showSelectedBtn = el('button', {
    type: 'button',
    class: 'quiet',
    title: 'Only list checked fields so you can reorder them',
  }, 'Show selected');
  const buildBtn = el('button', { type: 'button', class: 'primary', disabled: true }, 'Build form');
  const resultPreview = el('div', { class: 'result-preview' });
  const resultActions = el('div', { class: 'actions' });
  const resultSection = el(
    'section',
    { class: 'result', hidden: true },
    el('h2', {}, 'Ready to insert'),
    resultPreview,
    resultActions,
  );

  const settingsView = el('main', { class: 'view', hidden: true });
  const mainView = el('main', { class: 'view' });

  function renderConfigured() {
    const configured = isConfigured(state.settings);
    notice.hidden = configured || state.loadFailed;
    notice.textContent = configured
      ? ''
      : 'Salesforce is not configured yet. Open Settings to add the App Builder URL and IMS org ID.';
    loadEntitiesBtn.disabled = !configured;
    buildBtn.disabled = !configured || !state.selectedEntity || state.selected.size === 0;
  }

  function filteredEntities() {
    const q = state.entityFilter.trim().toLowerCase();
    if (!q) return state.entities;
    return state.entities.filter((e) => e.label.toLowerCase().includes(q)
      || e.name.toLowerCase().includes(q));
  }

  function visibleFields() {
    if (!state.showSelectedOnly) return state.fields;
    return state.fields.filter((f) => state.selected.has(f.name));
  }

  // The editors re-render the list they are rendered by, so these functions
  // reference each other; function declarations are hoisted.
  /* eslint-disable no-use-before-define */
  function moveField(name, delta) {
    const order = visibleFields();
    const viewIndex = order.findIndex((f) => f.name === name);
    if (viewIndex < 0) return;
    const target = order[viewIndex + delta];
    if (!target) return;
    const from = state.fields.findIndex((f) => f.name === name);
    const to = state.fields.findIndex((f) => f.name === target.name);
    if (from < 0 || to < 0) return;
    const copy = [...state.fields];
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item);
    state.fields = copy;
    renderFields();
  }

  /** Copy a described field so edits to its options do not touch the source list. */
  function selectable(f) {
    return { ...f, picklistValues: (f.picklistValues || []).map((p) => ({ ...p })) };
  }

  /** Value/label editor for checkbox, select and select-multiple fields. */
  function optionsEditor(selected) {
    if (!Array.isArray(selected.picklistValues)) selected.picklistValues = [];
    const options = selected.picklistValues;
    const rows = options.map((option, i) => el(
      'div',
      { class: 'option-row' },
      el('input', {
        type: 'text',
        value: option.value,
        placeholder: 'Value (sent to Salesforce)',
        'aria-label': `${selected.label} option ${i + 1} value`,
        oninput: (e) => { option.value = e.target.value; },
      }),
      el('input', {
        type: 'text',
        value: option.label,
        placeholder: 'Label (shown to visitors)',
        'aria-label': `${selected.label} option ${i + 1} label`,
        oninput: (e) => { option.label = e.target.value; },
      }),
      el('button', {
        type: 'button',
        class: 'quiet',
        title: 'Remove option',
        'aria-label': `Remove option ${i + 1}`,
        onclick: () => {
          options.splice(i, 1);
          renderFields();
        },
      }, '✕'),
    ));
    const hint = selected.type === 'checkbox'
      ? 'With options this renders a checkbox group. With none it is a single on/off box.'
      : 'Value is sent to Salesforce; label is shown to visitors.';
    return el(
      'div',
      { class: 'field-extras' },
      el('span', { class: 'field-label' }, 'Options'),
      ...rows,
      el('button', {
        type: 'button',
        class: 'quiet',
        onclick: () => {
          options.push({ value: '', label: '' });
          renderFields();
          fieldList.querySelector(`[data-field="${selected.name}"] .option-row:last-of-type input`)?.focus();
        },
      }, '+ Add option'),
      el('span', { class: 'hint' }, hint),
    );
  }

  /** Entry format for date and datetime-local fields. */
  function formatEditor(selected) {
    const listId = `formats-${selected.type}`;
    const warning = el('span', { class: 'hint', hidden: true }, `Needs ${selected.type === 'date' ? 'YYYY, MM and DD' : 'YYYY, MM, DD, HH and mm'}; the browser picker will be used instead.`);
    const check = () => {
      warning.hidden = !selected.format || isValidDateFormat(selected.type, selected.format);
    };
    check();
    return el(
      'div',
      { class: 'field-extras' },
      el('span', { class: 'field-label' }, 'Format'),
      el('input', {
        type: 'text',
        list: listId,
        value: selected.format || '',
        placeholder: 'Browser date picker (default)',
        spellcheck: 'false',
        'aria-label': `${selected.label} format`,
        oninput: (e) => {
          selected.format = e.target.value.trim();
          check();
        },
      }),
      el('datalist', { id: listId }, ...DATE_FORMATS[selected.type].map((v) => el('option', { value: v }))),
      warning,
      el('span', { class: 'hint' }, 'How visitors type the value. Tokens: YYYY MM DD HH mm. Salesforce always receives ISO 8601.'),
    );
  }

  function fieldExtras(selected) {
    if (OPTION_TYPES.has(selected.type)) return optionsEditor(selected);
    if (DATE_FORMATS[selected.type]) return formatEditor(selected);
    return null;
  }

  /* eslint-enable no-use-before-define */

  function renderFields() {
    const visible = visibleFields();
    showSelectedBtn.classList.toggle('is-active', state.showSelectedOnly);
    showSelectedBtn.textContent = state.showSelectedOnly ? 'Show all' : 'Show selected';
    showSelectedBtn.setAttribute('aria-pressed', state.showSelectedOnly ? 'true' : 'false');

    fieldList.replaceChildren(...visible.map((f, index) => {
      const selected = state.selected.get(f.name);
      const typeSelect = el(
        'select',
        {
          class: 'field-type-select',
          disabled: !selected,
          onchange: (e) => {
            const current = state.selected.get(f.name);
            if (!current) return;
            current.type = e.target.value;
            state.selected.set(f.name, current);
            renderFields();
          },
        },
        ...TYPE_OPTIONS.map((t) => el(
          'option',
          { value: t, selected: (selected?.type || f.type) === t },
          t,
        )),
      );
      const moveUp = el('button', {
        type: 'button',
        class: 'quiet field-move',
        title: 'Move up',
        'aria-label': `Move ${f.label} up`,
        disabled: index === 0,
        onclick: () => moveField(f.name, -1),
      }, '↑');
      const moveDown = el('button', {
        type: 'button',
        class: 'quiet field-move',
        title: 'Move down',
        'aria-label': `Move ${f.label} down`,
        disabled: index === visible.length - 1,
        onclick: () => moveField(f.name, 1),
      }, '↓');
      return el(
        'li',
        { 'data-field': f.name },
        el(
          'label',
          {},
          el('input', {
            type: 'checkbox',
            checked: !!selected,
            onchange: (e) => {
              if (e.target.checked) {
                state.selected.set(f.name, {
                  ...selectable(f),
                  type: selected?.type || f.type,
                  required: f.required,
                });
              } else {
                state.selected.delete(f.name);
              }
              renderFields();
              renderConfigured();
            },
          }),
          el(
            'span',
            { class: 'field-meta' },
            el('span', { class: 'field-name' }, f.label),
            el(
              'span',
              { class: 'field-api' },
              `${f.name} · SF ${f.sfType}${f.required ? ' · required' : ''}`,
            ),
          ),
        ),
        el('div', { class: 'field-controls' }, typeSelect, moveUp, moveDown),
        selected ? fieldExtras(selected) : null,
      );
    }));
    renderConfigured();
  }

  function renderEntities() {
    const items = filteredEntities();
    entityList.replaceChildren(...items.map((entity) => {
      const active = state.selectedEntity?.name === entity.name;
      return el(
        'li',
        {},
        el(
          'button',
          {
            type: 'button',
            class: active ? 'is-active' : '',
            'data-entity': entity.name,
          },
          el(
            'span',
            { class: 'entity-meta' },
            el('span', { class: 'entity-name' }, entity.label),
            el('span', { class: 'entity-api' }, entity.name),
          ),
        ),
      );
    }));
  }

  async function onSelectEntity(entity) {
    if (state.controller) state.controller.abort();
    state.selectedEntity = entity;
    state.fields = [];
    state.selected = new Map();
    state.showSelectedOnly = false;
    state.title = `${entity.label} form`;
    titleInput.value = state.title;
    renderEntities();
    renderFields();
    resultSection.hidden = true;
    state.controller = new AbortController();
    setStatus(status, `Loading ${entity.label} fields…`);
    try {
      const described = await describeEntity(
        withAuth(state.settings),
        entity.name,
        { signal: state.controller.signal },
      );
      state.fields = selectableFields(described.fields);
      // Pre-select required fields
      state.fields.filter((f) => f.required).forEach((f) => {
        state.selected.set(f.name, selectable(f));
      });
      renderFields();
      setStatus(
        status,
        `${state.fields.length} createable fields on ${entity.name}.`,
        'success',
      );
    } catch (error) {
      if (error.name === 'AbortError') setStatus(status, 'Stopped.');
      else setStatus(status, error.message, 'error');
    } finally {
      state.controller = null;
    }
  }

  entityList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-entity]');
    if (!button) return;
    const entity = state.entities.find((e) => e.name === button.dataset.entity);
    if (entity) onSelectEntity(entity);
  });

  async function onLoadEntities() {
    if (!isConfigured(state.settings)) {
      setStatus(status, 'Configure Salesforce in Settings first.', 'error');
      return;
    }
    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    loadEntitiesBtn.disabled = true;
    loadEntitiesBtn.textContent = 'Loading…';
    setStatus(status, 'Fetching Salesforce entities…');
    try {
      state.entities = await listEntities(
        withAuth(state.settings),
        { signal: state.controller.signal },
      );
      renderEntities();
      const loaded = state.entities.flatMap((e) => [e.name.toLowerCase(), e.label.toLowerCase()]);
      const missing = parseEntityList(state.settings.entities)
        .filter((name) => !loaded.includes(name.toLowerCase()));
      setStatus(
        status,
        missing.length
          ? `Loaded ${state.entities.length} of the entities in Settings. Not found or not createable: ${missing.join(', ')}.`
          : `Loaded ${state.entities.length} createable entities.`,
        missing.length ? 'error' : 'success',
      );
    } catch (error) {
      if (error.name === 'AbortError') setStatus(status, 'Stopped.');
      else setStatus(status, error.message, 'error');
    } finally {
      state.controller = null;
      loadEntitiesBtn.textContent = 'Load entities';
      renderConfigured();
    }
  }

  function selectedFieldsList() {
    // Preserve the author-arranged field order from the list (↑↓).
    return state.fields
      .map((f) => state.selected.get(f.name))
      .filter(Boolean);
  }

  function applyResult(mode) {
    const { result, resultMeta } = state;
    if (!result) return;
    if (mode === 'replace') {
      actions.sendHTML(result);
      setStatus(status, 'Replaced the current selection.', 'success');
      return;
    }
    if (mode === 'insert-after') {
      actions.sendHTML(`${resultMeta?.selectionHtml || ''}${result}`);
      setStatus(status, 'Inserted after the selection.', 'success');
      return;
    }
    actions.sendHTML(result);
    setStatus(status, 'Inserted the Salesforce form at the cursor.', 'success');
  }

  function renderResultActions() {
    const hasSelection = !!state.selection;
    const buttons = [
      el('button', {
        type: 'button',
        class: 'primary',
        onclick: () => applyResult(hasSelection ? 'replace' : 'insert'),
      }, hasSelection ? 'Replace selection' : 'Insert at cursor'),
    ];
    if (hasSelection) {
      buttons.push(el('button', {
        type: 'button',
        onclick: () => applyResult('insert-after'),
      }, 'Insert after selection'));
    }
    resultActions.replaceChildren(...buttons);
  }

  function buildForm() {
    if (!state.selectedEntity || state.selected.size === 0) {
      setStatus(status, 'Select an entity and at least one field.', 'error');
      return;
    }
    const fields = selectedFieldsList();
    const submitUrl = submitActionUrl(state.settings);
    const html = buildFormBlockHtml({
      entity: state.selectedEntity.name,
      title: titleInput.value.trim() || `${state.selectedEntity.label} form`,
      submitUrl,
      fields,
      turnstileSiteKey: state.settings.turnstileSiteKey,
    });
    state.result = html;
    state.resultMeta = {
      entity: state.selectedEntity.name,
      fields,
      selectionHtml: state.selection,
    };
    resultPreview.textContent = `${formSummary({
      entity: state.selectedEntity.name,
      fields,
    })} — inserts an Edge Delivery \`sf-form\` block (JSON → rendered form).`;
    renderResultActions();
    resultSection.hidden = false;
    setStatus(status, 'sf-form block ready. Insert it onto the page.', 'success');
  }

  async function refreshSelection() {
    try {
      state.selection = await actions.getSelection();
    } catch {
      state.selection = '';
    }
    if (state.result) renderResultActions();
  }

  entitySearch.addEventListener('input', () => {
    state.entityFilter = entitySearch.value;
    renderEntities();
  });
  loadEntitiesBtn.addEventListener('click', onLoadEntities);
  buildBtn.addEventListener('click', buildForm);
  selectRequiredBtn.addEventListener('click', () => {
    state.fields.filter((f) => f.required).forEach((f) => {
      state.selected.set(f.name, state.selected.get(f.name) || selectable(f));
    });
    renderFields();
  });
  selectAllBtn.addEventListener('click', () => {
    state.fields.forEach((f) => {
      state.selected.set(f.name, state.selected.get(f.name) || selectable(f));
    });
    renderFields();
  });
  clearFieldsBtn.addEventListener('click', () => {
    state.selected = new Map();
    renderFields();
  });
  showSelectedBtn.addEventListener('click', () => {
    state.showSelectedOnly = !state.showSelectedOnly;
    renderFields();
  });

  mainView.append(
    el(
      'header',
      {},
      el('h1', {}, 'Salesforce Entity Bridge'),
      el('button', {
        type: 'button',
        class: 'quiet',
        onclick: () => {
          mainView.hidden = true;
          settingsView.hidden = false;
        },
      }, 'Settings'),
    ),
    notice,
    el(
      'section',
      {},
      el(
        'div',
        { class: 'section-head' },
        el('h2', {}, '1. Entity'),
        el('div', { class: 'toolbar' }, loadEntitiesBtn),
      ),
      el('div', { class: 'search-row' }, entitySearch),
      el('p', { class: 'hint' }, 'Pull createable Salesforce objects (Lead, Contact, …), then pick one.'),
      entityList,
    ),
    el(
      'section',
      {},
      el(
        'div',
        { class: 'section-head' },
        el('h2', {}, '2. Fields'),
        el(
          'div',
          { class: 'toolbar' },
          selectRequiredBtn,
          selectAllBtn,
          clearFieldsBtn,
          showSelectedBtn,
        ),
      ),
      el('p', { class: 'hint' }, 'Tick fields to include. Change the HTML type if needed. Use ↑↓ to set form order.'),
      fieldList,
      field('Form title', titleInput),
    ),
    buildBtn,
    status,
    resultSection,
  );

  /* ---------- Settings view ---------- */

  const imsOrgInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'XXXXXXXXXXXXXXXXXXXXXXXX@AdobeOrg',
  });
  const turnstileInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: '0x4AAAAAAA…',
  });
  const entitiesInput = el('input', {
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'Lead, Account',
  });
  const appBuilderInput = el('input', {
    type: 'url',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'https://….adobeioruntime.net/api/v1/web/…/salesforce-entity-bridge',
  });
  const saveBtn = el('button', { type: 'submit', class: 'primary' }, 'Save');
  const testBtn = el('button', { type: 'button' }, 'Test connection');
  const settingsStatus = el('p', { class: 'status', role: 'status', hidden: true });

  function fillForm() {
    const { settings } = state;
    appBuilderInput.value = settings.appBuilderUrl;
    imsOrgInput.value = settings.imsOrgId;
    turnstileInput.value = settings.turnstileSiteKey || '';
    entitiesInput.value = settings.entities || '';
    if (settings.legacySecrets) {
      setStatus(
        settingsStatus,
        'This config still contains Salesforce credentials from an earlier version. Save to remove them, then rotate the client secret and refresh token in Salesforce.',
        'error',
      );
    }
  }

  function readForm() {
    return {
      appBuilderUrl: appBuilderInput.value.trim().replace(/\/+$/, ''),
      imsOrgId: imsOrgInput.value.trim(),
      turnstileSiteKey: turnstileInput.value.trim(),
      entities: parseEntityList(entitiesInput.value).join(', '),
    };
  }

  async function withBusy(button, label, task) {
    const original = button.textContent;
    saveBtn.disabled = true;
    testBtn.disabled = true;
    button.textContent = label;
    try {
      await task();
    } catch (error) {
      setStatus(settingsStatus, error.message, 'error');
    } finally {
      saveBtn.disabled = false;
      testBtn.disabled = false;
      button.textContent = original;
    }
  }

  function onSave(e) {
    e.preventDefault();
    const settings = readForm();
    if (!isConfigured(settings)) {
      setStatus(
        settingsStatus,
        'App Builder URL and IMS org ID are required.',
        'error',
      );
      return;
    }
    withBusy(saveBtn, 'Saving…', async () => {
      state.settings = await saveSettings({ org, token, settings });
      state.loadFailed = false;
      fillForm();
      renderConfigured();
      setStatus(
        settingsStatus,
        `Saved for everyone in ${org}.`,
        'success',
      );
    });
  }

  function onTest() {
    const settings = readForm();
    if (!isConfigured(settings)) {
      setStatus(settingsStatus, 'Fill in the App Builder URL and IMS org ID first.', 'error');
      return;
    }
    withBusy(testBtn, 'Testing…', async () => {
      setStatus(settingsStatus, 'Calling App Builder → Salesforce…');
      const result = await testConnection(withAuth(settings));
      setStatus(
        settingsStatus,
        `Connected. ${result.count} createable entities (e.g. ${result.sample.join(', ') || 'none'}).`,
        'success',
      );
    });
  }

  testBtn.addEventListener('click', onTest);

  settingsView.append(
    el(
      'header',
      {},
      el('h1', {}, 'Settings'),
      el('button', {
        type: 'button',
        class: 'quiet',
        onclick: () => {
          settingsView.hidden = true;
          mainView.hidden = false;
        },
      }, 'Back'),
    ),
    el(
      'p',
      { class: 'hint' },
      `Stored in ${org}'s da.live config. Salesforce credentials are not stored here: `
      + 'they are set as App Builder action inputs, and the plugin calls those actions with your Adobe sign-in.',
    ),
    el(
      'form',
      { onsubmit: onSave },
      field('App Builder base URL', appBuilderInput, el('span', { class: 'hint' }, 'Package URL that exposes /entities, /describe, and /submit')),
      field('IMS org ID', imsOrgInput, el('span', { class: 'hint' }, 'The Adobe org that owns the App Builder project. Authors must belong to it.')),
      field('Turnstile site key', turnstileInput, el('span', { class: 'hint' }, 'Public Cloudflare Turnstile key added to new forms. The secret key goes in the App Builder .env.')),
      field('Entities', entitiesInput, el('span', { class: 'hint' }, 'Comma-separated API names or labels to offer, e.g. Lead, Account. Leave blank to load every createable entity.')),
      el('div', { class: 'actions' }, saveBtn, testBtn),
      settingsStatus,
    ),
  );

  document.body.append(mainView, settingsView);
  document.documentElement.addEventListener('pointerenter', refreshSelection);

  refreshSelection();
  try {
    state.settings = await loadSettings({ org, token });
  } catch (error) {
    state.loadFailed = true;
    setStatus(status, error.message, 'error');
  }
  fillForm();
  renderConfigured();
}());
