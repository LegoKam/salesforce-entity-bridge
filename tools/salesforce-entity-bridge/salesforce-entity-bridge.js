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
  formDefinitionAt,
  formDefinitionIn,
  formSummary,
  isValidDateFormat,
  selectableFields,
} from './form-builder.js';

const DA_ORIGINS = ['https://da.live', 'https://da.page'];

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
  const { context, actions, capabilities } = sdk;
  const { org } = context;
  let { token } = sdk;
  // Token refreshes come only from the da.live window that embeds this plugin.
  window.addEventListener('message', (e) => {
    const trusted = e.source === window.parent && DA_ORIGINS.includes(e.origin);
    if (trusted && typeof e.data?.token === 'string' && e.data.token) token = e.data.token;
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
    loadedForm: '', // JSON of the page's sf-form block last loaded into the picker
    dragging: null, // apiName of the field being dragged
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
  const successInput = el('input', {
    type: 'text',
    placeholder: 'Thank you. Your submission was received.',
    autocomplete: 'off',
  });
  const errorInput = el('input', {
    type: 'text',
    placeholder: 'The message from the server',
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
  /** Move a field to just before (or after) another field. */
  function moveFieldTo(name, targetName, after) {
    if (name === targetName) return false;
    const copy = [...state.fields];
    const from = copy.findIndex((f) => f.name === name);
    if (from < 0) return false;
    const [item] = copy.splice(from, 1);
    const to = copy.findIndex((f) => f.name === targetName);
    if (to < 0) return false;
    copy.splice(to + (after ? 1 : 0), 0, item);
    state.fields = copy;
    renderFields();
    return true;
  }

  /** Keyboard reorder: one step up or down among the fields currently listed. */
  function moveField(name, delta) {
    const order = visibleFields();
    const target = order[order.findIndex((f) => f.name === name) + delta];
    if (!target || !moveFieldTo(name, target.name, delta > 0)) return;
    fieldList.querySelector(`[data-field="${CSS.escape(name)}"] .field-handle`)?.focus();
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

    fieldList.replaceChildren(...visible.map((f) => {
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
      // A span, not a button: Firefox will not start a drag from a button.
      const handle = el('span', {
        class: 'field-handle',
        role: 'button',
        tabindex: '0',
        title: 'Drag to reorder',
        'aria-label': `Reorder ${f.label}. Drag, or press the up and down arrow keys.`,
        onkeydown: (e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          moveField(f.name, e.key === 'ArrowUp' ? -1 : 1);
        },
      });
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
        el('div', { class: 'field-controls' }, typeSelect, handle),
        selected ? fieldExtras(selected) : null,
      );
    }));
    renderConfigured();
  }

  /* ---------- Drag to reorder ---------- */

  function clearDropMarker() {
    fieldList.querySelectorAll('.drop-before, .drop-after')
      .forEach((li) => li.classList.remove('drop-before', 'drop-after'));
  }

  /** Row under the pointer and whether the drop lands after it. */
  function dropTarget(event) {
    const li = event.target.closest?.('li[data-field]');
    if (!li || li.dataset.field === state.dragging) return null;
    const box = li.getBoundingClientRect();
    return { li, after: event.clientY > box.top + box.height / 2 };
  }

  // Rows are draggable only while the handle is held, so text in a row's
  // inputs can still be selected with the mouse.
  fieldList.addEventListener('pointerdown', (event) => {
    const li = event.target.closest?.('.field-handle')?.closest('li[data-field]');
    if (li) li.draggable = true;
  });
  fieldList.addEventListener('pointerup', () => {
    fieldList.querySelectorAll('li[draggable="true"]').forEach((li) => { li.draggable = false; });
  });
  fieldList.addEventListener('dragstart', (event) => {
    const li = event.target.closest?.('li[data-field]');
    if (!li) return;
    state.dragging = li.dataset.field;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', state.dragging);
    // Style after the browser has taken its drag image of the row.
    requestAnimationFrame(() => li.classList.add('is-dragging'));
  });
  fieldList.addEventListener('dragover', (event) => {
    if (!state.dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const target = dropTarget(event);
    clearDropMarker();
    if (target) target.li.classList.add(target.after ? 'drop-after' : 'drop-before');
  });
  fieldList.addEventListener('dragleave', (event) => {
    if (!fieldList.contains(event.relatedTarget)) clearDropMarker();
  });
  fieldList.addEventListener('drop', (event) => {
    if (!state.dragging) return;
    event.preventDefault();
    const target = dropTarget(event);
    const name = state.dragging;
    state.dragging = null;
    if (target) moveFieldTo(name, target.li.dataset.field, target.after);
  });
  fieldList.addEventListener('dragend', () => {
    state.dragging = null;
    clearDropMarker();
    fieldList.querySelectorAll('li[data-field]').forEach((li) => {
      li.draggable = false;
      li.classList.remove('is-dragging');
    });
  });

  /**
   * Arrange the picker like a form already on the page: its fields first, in
   * their saved order and ticked with their saved type, options and format,
   * then every other field of the entity.
   */
  function restoreFields(saved) {
    const rest = new Map(state.fields.map((f) => [f.name, f]));
    state.selected = new Map();
    const ordered = saved.fields.map((s) => {
      // Keep a saved field even when Salesforce no longer lists it.
      const base = rest.get(s.name) || {
        name: s.name,
        label: s.label,
        type: s.type,
        sfType: 'unknown',
        required: s.required,
        picklistValues: [],
      };
      rest.delete(s.name);
      const copy = selectable(base);
      state.selected.set(s.name, {
        ...copy,
        label: s.label,
        type: s.type,
        required: s.required,
        picklistValues: OPTION_TYPES.has(s.type)
          ? s.options.map((o) => ({ ...o }))
          : copy.picklistValues,
        ...(s.format ? { format: s.format } : {}),
      });
      return base;
    });
    state.fields = [...ordered, ...rest.values()];
    state.showSelectedOnly = false;
    state.title = saved.title || state.title;
    titleInput.value = state.title;
    successInput.value = saved.successMessage || '';
    errorInput.value = saved.errorMessage || '';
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

  function loadedFormMessage(saved) {
    const count = saved.fields.length;
    return `Loaded the selected ${saved.entity} form: ${count} field${count === 1 ? '' : 's'} in page order.`;
  }

  /**
   * Pick an entity and list its fields. With `saved` (the definition of a form
   * already on the page) the fields are arranged and ticked as in that form.
   */
  async function onSelectEntity(entity, saved) {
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
      if (saved) {
        restoreFields(saved);
      } else {
        // Pre-select required fields
        state.fields.filter((f) => f.required).forEach((f) => {
          state.selected.set(f.name, selectable(f));
        });
      }
      renderFields();
      setStatus(
        status,
        saved ? loadedFormMessage(saved) : `${state.fields.length} createable fields on ${entity.name}.`,
        'success',
      );
    } catch (error) {
      if (error.name === 'AbortError') {
        setStatus(status, 'Stopped.');
      } else if (saved) {
        // Salesforce is unreachable: still show the form's own fields in order.
        restoreFields(saved);
        renderFields();
        setStatus(status, `Showing only the fields saved in the form. ${error.message}`, 'error');
      } else {
        setStatus(status, error.message, 'error');
      }
    } finally {
      state.controller = null;
    }
  }

  /**
   * Mirror the sf-form block selected in the editor (`saved` is null when the
   * selection is anything else). Each form is loaded once per selection, so
   * edits made in the picker survive unrelated document changes.
   *
   * The entity list is loaded first when it has not been yet, so the form's
   * entity is shown selected in step 1 as if the author had picked it.
   */
  async function syncSelectedForm(saved) {
    if (!saved) {
      state.loadedForm = '';
      return;
    }
    if (saved.signature === state.loadedForm) return;
    state.loadedForm = saved.signature;
    resultSection.hidden = true;
    if (!state.entities.length && isConfigured(state.settings)) {
      // eslint-disable-next-line no-use-before-define
      await onLoadEntities();
      // Another block was selected while the entities were loading.
      if (state.loadedForm !== saved.signature) return;
    }
    const listed = state.entities.find((e) => e.name === saved.entity);
    if (listed && !filteredEntities().includes(listed)) {
      // Do not let a leftover filter hide the form's entity.
      state.entityFilter = '';
      entitySearch.value = '';
    }
    const showSelected = () => entityList
      .querySelector(`[data-entity="${CSS.escape(saved.entity)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
    if (state.selectedEntity?.name === saved.entity && state.fields.length && !state.controller) {
      // Same entity, fields already described: rearrange without a round trip.
      if (listed) state.selectedEntity = listed;
      renderEntities();
      showSelected();
      restoreFields(saved);
      renderFields();
      setStatus(status, loadedFormMessage(saved), 'success');
      return;
    }
    const pending = onSelectEntity(listed || { name: saved.entity, label: saved.entity }, saved);
    showSelected();
    await pending;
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
    // Preserve the author-arranged field order from the list.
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
      successMessage: successInput.value,
      errorMessage: errorInput.value,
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

  // Hosts with live documents report the selected block themselves; elsewhere
  // the selected HTML is the only way to see an sf-form block.
  const liveSelection = capabilities?.liveDocument === 1
    && typeof actions.subscribeLiveDocument === 'function';
  let settingsReady = false;

  async function refreshSelection() {
    try {
      state.selection = await actions.getSelection();
    } catch {
      state.selection = '';
    }
    if (state.result) renderResultActions();
    if (!liveSelection && settingsReady) syncSelectedForm(formDefinitionIn(state.selection));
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
      el('p', { class: 'hint' }, 'Tick fields to include. Change the HTML type if needed. Drag ☰ to set form order. Selecting an sf-form block on the page loads its fields here.'),
      fieldList,
      field('Form title', titleInput),
      field('Success message', successInput, el('span', { class: 'hint' }, 'Shown to visitors after the form is submitted. Leave blank for the default.')),
      field('Failed message', errorInput, el('span', { class: 'hint' }, 'Shown when a submission fails. If the visitor can fix it (a rejected value, too many attempts), the reason is added after it. Leave blank to show only the reason.')),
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

  // Settings are needed to describe the entity, so follow the selection last.
  settingsReady = true;
  if (liveSelection) {
    actions.subscribeLiveDocument(({ html, selection }) => {
      syncSelectedForm(formDefinitionAt(html, selection?.blockIndex));
    });
  } else {
    refreshSelection();
  }
}());
