// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// The editor, used both as the toolbar popup and as the full-tab options
// page. Every edit goes straight to session storage, which is memory only (a
// popup can close at any moment); the service worker turns it into browser
// rules and writes it to disk encrypted. While the profiles are locked the
// page shows the passphrase prompt instead (see gate.js).

import { $, errorText, h, readTextFile, saveFile } from '../lib/dom.js';
import {
  COLORS,
  FILTER_KINDS,
  MAX_FILTER,
  MAX_HEADER_NAME,
  MAX_HEADER_VALUE,
  MAX_IMPORT_BYTES,
  MAX_NAME,
  OPS,
  activeProfile,
  collectIds,
  createFilter,
  createHeader,
  createProfile,
  isObject,
  normalizeProfiles,
  normalizeState,
} from '../lib/model.js';
import { compileRules, unfilteredSecrets } from '../lib/rules.js';
import { loadView, lock, writeState } from '../lib/store.js';
import { gate, passphraseSection } from './gate.js';

/**
 * @typedef {import('../lib/dom.js').Children} Children
 * @typedef {import('../lib/model.js').FilterKind} FilterKind
 * @typedef {import('../lib/model.js').FilterRow} FilterRow
 * @typedef {import('../lib/model.js').HeaderRow} HeaderRow
 * @typedef {import('../lib/model.js').HeaderSection} HeaderSection
 * @typedef {import('../lib/model.js').Op} Op
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Section} Section
 * @typedef {{ ok: boolean, error: string, saveError: string }} ApplyStatus
 */

const isPopup = document.body.classList.contains('popup');
const app = $('#app');

/** @type {Readonly<Record<Op, string>>} */
const OP_LABELS = { set: 'Set', append: 'Append', remove: 'Remove' };
/** @type {Readonly<Record<FilterKind, string>>} */
const KIND_LABELS = { domain: 'Domain', url: 'URL pattern', regex: 'URL regex' };
/** @type {Readonly<Record<FilterKind, string>>} */
const KIND_PLACEHOLDERS = {
  domain: 'example.com (includes subdomains)',
  url: '||api.example.com/v2/*',
  regex: '^https://[a-z]+\\.example\\.com/api/',
};

/** @type {'open' | 'locked' | 'setup'} */
let view = 'locked';
let state = normalizeState(null); // replaced by refresh() before the editor is drawn
let writtenJson = ''; // canonical form of what we last read from or wrote to storage
let saveTimer = 0;
let refreshRun = 0;
let validateRun = 0;
/** @type {ApplyStatus | null} */
let applyStatus = null;
let message = '';
/**
 * Row id -> its element and the line under it that explains a problem.
 *
 * @type {Map<string, { row: HTMLElement, problem: HTMLElement }>}
 */
const rowElements = new Map();

/** @param {unknown} value */
const canonical = (value) => JSON.stringify(normalizeState(value));

/** @param {{ regex: string }} options */
const isRegexSupported = (options) => chrome.declarativeNetRequest.isRegexSupported(options);

/**
 * @param {unknown} value  The stored `applyStatus`.
 * @returns {ApplyStatus | null}
 */
function readStatus(value) {
  if (!isObject(value)) return null;
  const { error, saveError } = value;
  return {
    ok: value.ok === true,
    error: typeof error === 'string' ? error : '',
    saveError: typeof saveError === 'string' ? saveError : '',
  };
}

// ------------------------------------------------------------------- saving

function flush() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (view !== 'open') return;
  const json = canonical(state);
  if (json === writtenJson) return;
  writtenJson = json;
  void writeState(state);
}

/** @param {string} value */
function setMessage(value) {
  message = value;
  const element = document.querySelector('#message');
  if (element) element.textContent = value;
}

/** @param {Profile} profile */
function filterHint(profile) {
  return profile.filters.some((row) => row.enabled && row.value.trim())
    ? 'Only requests that match one of these are changed.'
    : 'None set: every request is changed.';
}

/**
 * A warning for credentials that go to every site, or '' when there is
 * nothing to warn about.
 *
 * @param {Profile} profile
 */
function secretWarning(profile) {
  const names = unfilteredSecrets(profile);
  if (!names.length) return '';
  const list = names.map((name) => `"${name}"`).join(', ');
  const verb = names.length === 1 ? 'is' : 'are';
  return `${list} ${verb} sent to every site you visit. Add a URL filter to limit where it goes.`;
}

/**
 * Call after every edit.
 *
 * @param {boolean} [redraw]  Rebuild the page (rows added, profile switched...).
 */
function changed(redraw = false) {
  setMessage('');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 150);
  if (redraw) render();
  else void validate();
}

/** Marks the rows that will not be applied, with the reason underneath. */
async function validate() {
  const run = ++validateRun;
  const { problems } = await compileRules(state, isRegexSupported);
  if (run !== validateRun) return; // a newer edit is already being checked

  const profile = activeProfile(state);
  const hint = app.querySelector('[data-section="filters"] .block-head .hint');
  if (hint) hint.textContent = filterHint(profile);
  const warning = /** @type {HTMLElement | null} */ (app.querySelector('#secret-warning'));
  if (warning) {
    warning.textContent = secretWarning(profile);
    warning.hidden = !warning.textContent;
  }

  const byId = new Map(problems.map((problem) => [problem.id, problem.message]));
  for (const [id, { row, problem }] of rowElements) {
    row.classList.toggle('has-problem', byId.has(id));
    problem.textContent = byId.get(id) ?? '';
  }
}

// ---------------------------------------------------------------- rendering

/**
 * @param {Profile} profile
 * @param {HeaderSection} key
 * @param {HeaderRow} row
 * @returns {HTMLElement}
 */
function headerRow(profile, key, row) {
  const problem = h('div', { class: 'problem' });
  const value = h('input', {
    type: 'text',
    class: 'value',
    value: row.value,
    maxLength: MAX_HEADER_VALUE,
    placeholder: 'Value',
    spellcheck: false,
    disabled: row.op === 'remove',
    'aria-label': 'Header value',
    oninput: (event) => {
      row.value = event.currentTarget.value;
      changed();
    },
  });
  const element = h(
    'div',
    { class: 'row' + (row.enabled ? '' : ' off'), dataset: { id: row.id } },
    h('input', {
      type: 'checkbox',
      checked: row.enabled,
      title: 'Enabled',
      'aria-label': 'Enabled',
      onchange: (event) => {
        row.enabled = event.currentTarget.checked;
        element.classList.toggle('off', !row.enabled);
        changed();
      },
    }),
    h(
      'select',
      {
        class: 'op',
        value: row.op,
        'aria-label': 'Action',
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          row.op = OPS.find((op) => op === chosen) ?? 'set';
          value.disabled = row.op === 'remove';
          changed();
        },
      },
      OPS.map((op) => h('option', { value: op }, OP_LABELS[op])),
    ),
    h('input', {
      type: 'text',
      class: 'name',
      value: row.name,
      maxLength: MAX_HEADER_NAME,
      placeholder: 'Header name',
      spellcheck: false,
      'aria-label': 'Header name',
      oninput: (event) => {
        row.name = event.currentTarget.value;
        changed();
      },
    }),
    value,
    h(
      'button',
      {
        type: 'button',
        class: 'icon remove',
        title: 'Remove',
        onclick: () => {
          profile[key] = profile[key].filter((item) => item !== row);
          changed(true);
        },
      },
      '✕',
    ),
    problem,
  );
  rowElements.set(row.id, { row: element, problem });
  return element;
}

/**
 * @param {Profile} profile
 * @param {FilterRow} row
 * @returns {HTMLElement}
 */
function filterRow(profile, row) {
  const problem = h('div', { class: 'problem' });
  const value = h('input', {
    type: 'text',
    class: 'value',
    value: row.value,
    maxLength: MAX_FILTER,
    placeholder: KIND_PLACEHOLDERS[row.kind],
    spellcheck: false,
    'aria-label': 'Filter',
    oninput: (event) => {
      row.value = event.currentTarget.value;
      changed();
    },
  });
  const element = h(
    'div',
    { class: 'row filter' + (row.enabled ? '' : ' off'), dataset: { id: row.id } },
    h('input', {
      type: 'checkbox',
      checked: row.enabled,
      title: 'Enabled',
      'aria-label': 'Enabled',
      onchange: (event) => {
        row.enabled = event.currentTarget.checked;
        element.classList.toggle('off', !row.enabled);
        changed();
      },
    }),
    h(
      'select',
      {
        class: 'kind',
        value: row.kind,
        'aria-label': 'Filter type',
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          row.kind = FILTER_KINDS.find((kind) => kind === chosen) ?? 'domain';
          value.placeholder = KIND_PLACEHOLDERS[row.kind];
          changed();
        },
      },
      FILTER_KINDS.map((kind) => h('option', { value: kind }, KIND_LABELS[kind])),
    ),
    value,
    h(
      'button',
      {
        type: 'button',
        class: 'icon remove',
        title: 'Remove',
        onclick: () => {
          profile.filters = profile.filters.filter((item) => item !== row);
          changed(true);
        },
      },
      '✕',
    ),
    problem,
  );
  rowElements.set(row.id, { row: element, problem });
  return element;
}

/**
 * One titled list of rows with its "Add" button.
 *
 * @param {Section} key
 * @param {string} title
 * @param {string} hint
 * @param {Children} rows
 * @param {() => void} onAdd
 */
function block(key, title, hint, rows, onAdd) {
  return h(
    'section',
    { class: 'block', dataset: { section: key } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', null, title),
      h('span', { class: 'hint' }, hint),
      h(
        'button',
        {
          type: 'button',
          class: 'add',
          onclick: () => {
            onAdd();
            changed(true);
            // Put the cursor in the row that was just added.
            const inputs = app.querySelectorAll(`[data-section="${key}"] .row input[type="text"]`);
            const perRow = key === 'filters' ? 1 : 2;
            /** @type {HTMLElement | undefined} */ (inputs[inputs.length - perRow])?.focus();
          },
        },
        'Add',
      ),
    ),
    rows,
  );
}

/**
 * @param {string} base
 * @returns {string}
 */
function uniqueName(base) {
  const taken = new Set(state.profiles.map((profile) => profile.name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * A delete button that needs a second click, so the popup needs no dialog.
 *
 * @param {Profile} profile
 */
function deleteButton(profile) {
  let armed = false;
  const button = h(
    'button',
    {
      type: 'button',
      class: 'danger',
      id: 'delete-profile',
      disabled: state.profiles.length < 2,
      title: state.profiles.length < 2 ? 'The last profile cannot be deleted' : '',
      onclick: () => {
        if (!armed) {
          armed = true;
          button.textContent = 'Click again to delete';
          setTimeout(() => {
            armed = false;
            button.textContent = 'Delete';
          }, 3000);
          return;
        }
        state.profiles = state.profiles.filter((item) => item !== profile);
        state.activeId = state.profiles[0].id;
        changed(true);
      },
    },
    'Delete',
  );
  return button;
}

/** @param {Profile} profile */
function profileBar(profile) {
  const picker = h(
    'select',
    {
      id: 'profile',
      value: profile.id,
      'aria-label': 'Active profile',
      onchange: (event) => {
        state.activeId = event.currentTarget.value;
        changed(true);
      },
    },
    state.profiles.map((item) => h('option', { value: item.id }, item.name || 'Unnamed')),
  );
  return h(
    'div',
    { class: 'profile-bar' },
    picker,
    h('input', {
      type: 'color',
      class: 'color',
      value: profile.color,
      title: 'Badge colour',
      oninput: (event) => {
        profile.color = event.currentTarget.value;
        changed();
      },
    }),
    h('input', {
      type: 'text',
      class: 'name',
      id: 'profile-name',
      value: profile.name,
      maxLength: MAX_NAME,
      placeholder: 'Profile name',
      'aria-label': 'Profile name',
      oninput: (event) => {
        profile.name = event.currentTarget.value;
        picker.selectedOptions[0].textContent = profile.name || 'Unnamed';
        changed();
      },
    }),
    h(
      'button',
      {
        type: 'button',
        id: 'new-profile',
        onclick: () => {
          const color = COLORS[state.profiles.length % COLORS.length];
          const created = createProfile(uniqueName('Profile'), color);
          state.profiles.push(created);
          state.activeId = created.id;
          changed(true);
        },
      },
      'New',
    ),
    h(
      'button',
      {
        type: 'button',
        id: 'duplicate-profile',
        onclick: () => {
          // Normalising a copy that reuses the ids hands out fresh ones.
          const taken = new Set(collectIds(state.profiles));
          const [copy] = normalizeProfiles([structuredClone(profile)], taken);
          copy.name = `${profile.name} copy`.slice(0, MAX_NAME);
          state.profiles.push(copy);
          state.activeId = copy.id;
          changed(true);
        },
      },
      'Duplicate',
    ),
    deleteButton(profile),
  );
}

function banner() {
  const lines = [];
  if (state.paused) lines.push('Paused: no headers are being changed.');
  if (applyStatus && !applyStatus.ok) {
    lines.push(`The browser rejected these rules, so none are active: ${applyStatus.error}`);
  }
  if (applyStatus?.saveError) {
    const reason = applyStatus.saveError;
    lines.push(
      `Your changes could not be saved and will be gone when the browser closes: ${reason}`,
    );
  }
  return h(
    'div',
    { id: 'banner', class: 'notice', hidden: lines.length === 0 },
    lines.map((line) => h('p', null, line)),
  );
}

function footer() {
  if (isPopup) {
    return h(
      'div',
      { class: 'foot' },
      h(
        'button',
        {
          type: 'button',
          id: 'open-tab',
          onclick: () => void chrome.runtime.openOptionsPage(),
        },
        'Open in a tab (import, export, passphrase)',
      ),
    );
  }
  const fileInput = h('input', {
    type: 'file',
    id: 'import-file',
    accept: 'application/json,.json',
    hidden: true,
    onchange: async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (file) await importProfiles(file);
    },
  });
  return h(
    'div',
    { class: 'foot' },
    h(
      'button',
      { type: 'button', id: 'import', onclick: () => fileInput.click() },
      'Import profiles',
    ),
    fileInput,
    h(
      'button',
      {
        type: 'button',
        id: 'export-one',
        onclick: () => exportProfiles([activeProfile(state)]),
      },
      'Export this profile',
    ),
    h(
      'button',
      { type: 'button', id: 'export-all', onclick: () => exportProfiles(state.profiles) },
      'Export all profiles',
    ),
    h('p', { id: 'message', class: 'hint', role: 'status' }, message),
    h(
      'p',
      { class: 'hint' },
      'Exported files are not encrypted: they hold your header values as plain text, including any tokens or cookies.',
    ),
  );
}

function render() {
  const focusedRow = /** @type {HTMLElement | null | undefined} */ (
    document.activeElement?.closest('[data-id]')
  );
  const focused = focusedRow?.dataset.id;
  rowElements.clear();
  const profile = activeProfile(state);
  state.activeId = profile.id;
  const warning = secretWarning(profile);

  app.replaceChildren(
    h(
      'div',
      { class: 'top' },
      h('h1', null, 'LibreHeaders'),
      h(
        'label',
        { class: 'power' },
        h('input', {
          type: 'checkbox',
          id: 'enabled',
          checked: !state.paused,
          onchange: (event) => {
            state.paused = !event.currentTarget.checked;
            changed(true);
          },
        }),
        'Enabled',
      ),
      h(
        'button',
        {
          type: 'button',
          id: 'lock',
          title: 'Stops every header change until the passphrase is entered again',
          onclick: () => {
            flush();
            void lock();
          },
        },
        'Lock',
      ),
    ),
    profileBar(profile),
    banner(),
    block(
      'requestHeaders',
      'Request headers',
      'Sent to the server.',
      profile.requestHeaders.map((row) => headerRow(profile, 'requestHeaders', row)),
      () => profile.requestHeaders.push(createHeader()),
    ),
    block(
      'responseHeaders',
      'Response headers',
      'Seen by the page.',
      profile.responseHeaders.map((row) => headerRow(profile, 'responseHeaders', row)),
      () => profile.responseHeaders.push(createHeader()),
    ),
    block(
      'filters',
      'URL filters',
      filterHint(profile),
      [
        h('div', { id: 'secret-warning', class: 'notice', hidden: !warning }, warning),
        profile.filters.map((row) => filterRow(profile, row)),
      ],
      () => profile.filters.push(createFilter()),
    ),
    footer(),
    ...(isPopup ? [] : [passphraseSection()]),
  );

  if (focused) {
    const again = rowElements.get(focused)?.row.querySelector('input[type="text"]');
    /** @type {HTMLElement | null | undefined} */ (again)?.focus();
  }
  void validate();
}

// ------------------------------------------------------------ import / export

/** @param {Profile[]} profiles */
function exportProfiles(profiles) {
  flush();
  const payload = {
    app: 'libreheaders',
    version: state.version,
    exportedAt: new Date().toISOString(),
    profiles,
  };
  const slug =
    profiles.length === 1
      ? profiles[0].name.replace(/[^\w.-]+/g, '-').slice(0, 40) || 'profile'
      : 'profiles';
  saveFile(`libreheaders-${slug}.json`, JSON.stringify(payload, null, 2));
}

/**
 * Adds the profiles in a file next to the existing ones; nothing is replaced.
 * The file is untrusted input: everything in it goes through
 * normalizeProfiles() before it is used.
 *
 * @param {File} file
 */
async function importProfiles(file) {
  /** @type {unknown} */
  let data = null;
  try {
    data = JSON.parse(await readTextFile(file, MAX_IMPORT_BYTES));
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      setMessage(`Nothing was imported. ${errorText(error)}`);
      return;
    }
  }
  const incoming =
    isObject(data) && data.app === 'libreheaders'
      ? normalizeProfiles(data.profiles, new Set(collectIds(state.profiles)))
      : [];
  if (!incoming.length) {
    setMessage('Nothing was imported: that file is not a LibreHeaders export.');
    return;
  }
  // Imported profiles are added but not activated: headers from a file
  // should not start flowing until the user has looked at them.
  state.profiles.push(...incoming);
  changed(true);
  const names = incoming.map((profile) => profile.name).join(', ');
  setMessage(`Imported ${incoming.length} profile(s): ${names}. Pick one from the list to use it.`);
}

// --------------------------------------------------------------------- wiring

/**
 * Shows what the stored data calls for: the editor, the passphrase prompt or
 * the first-use form.
 */
async function refresh() {
  const run = ++refreshRun;
  const [loaded, stored] = await Promise.all([
    loadView(),
    chrome.storage.session.get('applyStatus'),
  ]);
  if (run !== refreshRun) return; // a newer change is already being shown
  clearTimeout(saveTimer);
  saveTimer = 0;
  view = loaded.view;
  if (loaded.view === 'open') {
    state = loaded.state;
    writtenJson = canonical(state);
    applyStatus = readStatus(stored.applyStatus);
    render();
    return;
  }
  // Locked: this page forgets the profiles too.
  state = normalizeState(null);
  writtenJson = '';
  applyStatus = null;
  rowElements.clear();
  app.replaceChildren(gate(loaded.view, isPopup));
  app.querySelector('input')?.focus();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.applyStatus && view === 'open') {
    applyStatus = readStatus(changes.applyStatus.newValue);
    document.querySelector('#banner')?.replaceWith(banner());
  }
  if (area === 'session' && changes.unlocked) {
    // Locked or unlocked, from here or from another window. A change of
    // passphrase swaps one key for another and needs no redraw.
    const { oldValue, newValue } = changes.unlocked;
    if (oldValue === undefined || newValue === undefined) void refresh();
    return;
  }
  if (area === 'local' && changes.vault && view !== 'open') {
    void refresh(); // a passphrase was chosen, or everything was erased
    return;
  }
  if (area === 'session' && changes.state && view === 'open') {
    const json = canonical(changes.state.newValue);
    if (json === writtenJson) return; // our own write
    if (saveTimer) return; // we hold newer edits; our next save wins
    state = normalizeState(changes.state.newValue);
    writtenJson = json;
    render();
  }
});

addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flush();
});

void refresh();
