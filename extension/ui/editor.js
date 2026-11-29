// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// The editor, used both as the toolbar popup and as the full-tab options
// page: the profiles on the left, the selected one on the right. A profile
// says where it applies first and which headers it changes second. The tab
// has two more views: "Backup and passphrase", and "About" (see about.js).
//
// Every edit goes straight to session storage, which is memory only (a popup
// can close at any moment); the service worker turns it into browser rules
// and writes it to disk encrypted. While the profiles are locked the page
// shows the passphrase prompt instead (see gate.js).

import { $, aria, errorText, flatten, h, icon, link, readTextFile, saveFile } from '../lib/dom.js';
import { LINKS } from '../lib/links.js';
import { concernsPage, parseAddress, siteOf } from '../lib/match.js';
import {
  COLORS,
  FILTER_KINDS,
  MAX_FILTER,
  MAX_HEADER_NAME,
  MAX_HEADER_VALUE,
  MAX_IMPORT_BYTES,
  MAX_NAME,
  NARROW_KINDS,
  OPS,
  collectIds,
  createFilter,
  createHeader,
  createProfile,
  isObject,
  narrows,
  normalizeProfiles,
  normalizeState,
  selectedProfile,
} from '../lib/model.js';
import {
  clashes,
  compileRules,
  looksLikeCredential,
  normalizeDomain,
  siteRows,
} from '../lib/rules.js';
import { askForAbout, loadView, lock, takeIntent, writeState } from '../lib/store.js';
import { VERSION, aboutView } from './about.js';
import { forgetErased, gate, passphraseCard } from './gate.js';
import {
  KIND_HINTS,
  KIND_LABELS,
  KIND_PLACEHOLDERS,
  NAME_SUGGESTIONS,
  OP_LABELS,
  ROW_WORDS,
  clashText,
  plural,
  secretWarning,
  statusText,
  tabLineText,
  tryAddress,
} from './words.js';

/**
 * @typedef {import('../lib/model.js').FilterKind} FilterKind
 * @typedef {import('../lib/model.js').FilterRow} FilterRow
 * @typedef {import('../lib/model.js').HeaderRow} HeaderRow
 * @typedef {import('../lib/model.js').HeaderSection} HeaderSection
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Scope} Scope
 * @typedef {import('../lib/model.js').Section} Section
 * @typedef {import('../lib/rules.js').Outcome} Outcome
 * @typedef {{ ok: boolean, error: string, saveError: string }} ApplyStatus
 * @typedef {'main' | 'settings' | 'about'} PageName
 */

/**
 * The parts of a profile's entry in the list that change while typing.
 *
 * @typedef {object} ProfileParts
 * @property {HTMLElement} item
 * @property {HTMLElement} name
 * @property {HTMLElement} dot
 * @property {HTMLElement} where
 * @property {HTMLElement} flag
 * @property {HTMLElement} here
 */

/**
 * The parts of a row that change while typing.
 *
 * @typedef {object} RowParts
 * @property {HTMLElement} row
 * @property {HTMLElement} problem  The line under it that explains a problem.
 * @property {HTMLElement} note  The line under it about another profile.
 * @property {HTMLInputElement[]} fields  Its text boxes.
 * @property {string} label  What a screen reader calls it: "Request header 2".
 */

const isPopup = document.body.classList.contains('popup');
const app = $('#app');
const tools = $('#tools');
const foot = $('#foot');
const toast = $('#toast');
const live = $('#live');

/** @type {'open' | 'locked' | 'setup'} */
let view = 'locked';
/**
 * Which view of the tab is shown. "main" is the profiles, or the passphrase
 * prompt while they are locked. The popup only has "main".
 *
 * @type {PageName}
 */
let page = 'main';
let started = false; // true once the page has drawn itself for the first time
let state = normalizeState(null); // replaced by refresh() before the editor is drawn
let writtenJson = ''; // canonical form of what we last read from or wrote to storage
let saveTimer = 0;
// True from an edit until the service worker reports that it wrote it to disk.
let unsaved = false;
let wroteAt = 0; // when the last edit was handed to the service worker
/**
 * What "Undo" puts back, oldest first. Kept in memory only, and dropped at
 * the next edit, on "Dismiss" and when the profiles are locked.
 *
 * @type {(() => void)[]}
 */
let removed = [];
let validateRun = 0;
let refreshRun = 0;
/** @type {ApplyStatus | null} */
let applyStatus = null;
let bannerText = '';
let message = '';
/**
 * The address of the tab the popup was opened over. It is used to offer that
 * site and to mark the profiles that cover it, and it stays in this page: it
 * reaches storage only as a site row someone chose to add.
 *
 * @type {URL | null}
 */
let tabUrl = null;
/** What is typed in "Test an address"; kept while the page is redrawn. */
let tryText = '';
/**
 * Row id -> its parts.
 *
 * @type {Map<string, RowParts>}
 */
const rowElements = new Map();
/** @type {Map<string, ProfileParts>} */
const profileElements = new Map();
/**
 * Row id -> the problem a screen reader was last told about, so that it is
 * told once and not on every key.
 *
 * @type {Map<string, string>}
 */
const spoken = new Map();

// Parts of the page that say what is going on. They are made once and kept
// while everything around them is redrawn, and their text is only touched
// when it changes: a screen reader reads a status aloud each time it does.
const summary = h('span', { id: 'summary', class: 'tag', role: 'status' });
const bannerBox = h('div', { id: 'banner', class: 'notice', role: 'alert', hidden: true });
const tabLine = h('p', { id: 'this-tab', class: 'this-tab', hidden: true });
const profileStatus = h('p', { id: 'profile-status', class: 'hint', role: 'status' });
const tryResult = h('span', { id: 'try-result', class: 'try-result', role: 'status' });
const secretText = h('p');
const secretNote = h(
  'div',
  { id: 'secret-warning', class: 'notice', role: 'status', hidden: true },
  icon('warning'),
  secretText,
);
const saved = h('span', { id: 'saved', class: 'saved' });
const layoutBox = h('div', { class: 'layout' });
const powerText = h('span', null, 'Active');
const powerInput = h('input', {
  type: 'checkbox',
  class: 'switch',
  id: 'enabled',
  title: 'Off pauses every profile',
  onchange: (event) => {
    state.paused = !event.currentTarget.checked;
    changed(true);
  },
});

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
  const { error, saveError, at } = value;
  // It is about what is on screen unless an edit was handed over after it.
  if (typeof at === 'number' && at >= wroteAt) unsaved = false;
  return {
    ok: value.ok === true,
    error: typeof error === 'string' ? error : '',
    saveError: typeof saveError === 'string' ? saveError : '',
  };
}

/**
 * What keeps every profile from being applied, if anything.
 *
 * @returns {import('./words.js').Stopped}
 */
function stopped() {
  if (state.paused) return 'paused';
  return applyStatus && !applyStatus.ok ? 'refused' : '';
}

/**
 * Changes the text of an element only when it is different.
 *
 * @param {Element} element
 * @param {string} text
 */
function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/**
 * Has a screen reader say something that is not otherwise read aloud.
 *
 * @param {string} text
 */
function announce(text) {
  live.textContent = text;
}

// ------------------------------------------------------------------- saving

/** Says that what is on screen is on disk, once it is and not before. */
function showSaved() {
  const done = !unsaved && !saveTimer && applyStatus && !applyStatus.saveError;
  setText(saved, done ? 'Saved, encrypted' : '');
}

function flush() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (view !== 'open') return;
  const json = canonical(state);
  if (json === writtenJson) {
    unsaved = false; // the edit was taken back before it was written
    showSaved();
    return;
  }
  writtenJson = json;
  wroteAt = Date.now();
  void writeState(state);
}

/** @param {string} value */
function setMessage(value) {
  message = value;
  const element = document.querySelector('#message');
  if (element) element.textContent = value;
}

/**
 * Call after every edit.
 *
 * @param {boolean} [redraw]  Rebuild the page (rows added, profile switched...).
 * @param {boolean} [removal]  The edit took something out, which "Undo" can
 *   put back. Any other edit ends that offer.
 */
function changed(redraw = false, removal = false) {
  setMessage('');
  if (!removal) hideToast();
  unsaved = true;
  setText(saved, '');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 150);
  if (redraw) render();
  else void validate();
}

// --------------------------------------------------------------------- undo

function hideToast() {
  removed = [];
  // Emptied, not hidden: it is a status, and what a screen reader reads is its text.
  toast.replaceChildren();
}

/**
 * Says what was just removed and offers to put it back. It stays until the
 * next edit or until it is dismissed; there is no clock to beat. Several
 * removals in a row are taken back together, the last one first.
 *
 * @param {string} text
 * @param {() => void} undo
 */
function offerUndo(text, undo) {
  removed.push(undo);
  const many = removed.length > 1;
  const button = h(
    'button',
    {
      type: 'button',
      id: 'undo',
      onclick: () => {
        const back = removed.reverse();
        hideToast();
        for (const put of back) put();
      },
    },
    many ? 'Undo all (Ctrl+Z)' : 'Undo (Ctrl+Z)',
  );
  const dismiss = h(
    'button',
    { type: 'button', class: 'icon', id: 'dismiss', title: 'Dismiss', 'aria-label': 'Dismiss' },
    icon('close'),
  );
  dismiss.addEventListener('click', hideToast);
  const said = many ? `${removed.length} things removed.` : text;
  toast.replaceChildren(h('span', null, said), button, dismiss);
}

/**
 * Whether a click should be left alone because it is the second half of a
 * double click: what was under the pointer a moment ago is gone, and
 * something else that can be removed has taken its place.
 *
 * @param {MouseEvent} event
 */
function isSecondClick(event) {
  return event.detail > 1;
}

// -------------------------------------------------------------- what to say

/**
 * Where a profile applies, in a few words, for the list: the first site, cut
 * short when the list is narrow, and how many more there are, which is not.
 *
 * @param {Profile} profile
 * @returns {HTMLElement[]}
 */
function whereParts(profile) {
  const sites = siteRows(profile);
  let first = 'No site yet';
  if (profile.scope === 'all') first = 'Every site';
  else if (sites.length) first = sites[0].value.trim();
  const more = profile.scope === 'sites' && sites.length > 1 ? `+${sites.length - 1}` : '';
  return [h('span', { class: 'first' }, first), h('span', { class: 'more' }, more)];
}

/**
 * The site of the tab the popup is over, when the profile does not list it
 * yet; null when there is nothing to offer.
 *
 * @param {Profile} profile
 * @returns {string | null}
 */
function siteToOffer(profile) {
  if (!tabUrl || profile.scope !== 'sites') return null;
  const site = siteOf(tabUrl);
  const listed = profile.filters.some(
    (row) => row.kind === 'domain' && normalizeDomain(row.value) === site,
  );
  return listed ? null : site;
}

/**
 * Marks the rows that will not be applied and refreshes every text that
 * follows from what is typed.
 */
async function validate() {
  const run = ++validateRun;
  const { problems, outcomes, applied } = await compileRules(state, isRegexSupported);
  if (run !== validateRun || view !== 'open') return; // a newer edit is already being checked

  const profile = selectedProfile(state);
  const byRow = new Map(problems.map((problem) => [problem.id, problem.message]));
  const leftOut = new Set(byRow.keys());
  const clash = clashes(state, profile, outcomes, leftOut);
  const halted = stopped();
  /** @type {string[]} */
  const fresh = [];
  for (const [id, parts] of rowElements) {
    const text = byRow.get(id) ?? '';
    parts.row.classList.toggle('has-problem', text !== '');
    setText(parts.problem, text);
    for (const field of parts.fields) aria(field, 'aria-invalid', text ? 'true' : null);
    if (text && spoken.get(id) !== text) fresh.push(`${parts.label}: ${text}`);
    if (text) spoken.set(id, text);
    else spoken.delete(id);
    setText(parts.note, clashText(clash.get(id)));
  }
  if (fresh.length) announce(fresh.join(' '));

  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const { profileId } of problems) counts.set(profileId, (counts.get(profileId) ?? 0) + 1);
  for (const item of state.profiles) {
    const parts = profileElements.get(item.id);
    if (!parts) continue;
    const count = counts.get(item.id) ?? 0;
    parts.where.replaceChildren(...whereParts(item));
    parts.item.classList.toggle('flagged', count > 0);
    setText(parts.flag, count ? plural(count, 'problem') : '');
    parts.here.hidden = !(tabUrl && concernsPage(item, tabUrl));
  }

  // When the browser refused the rules, none of them is in place.
  const inPlace = halted === 'refused' ? [] : outcomes;
  const running = inPlace.filter((outcome) => outcome.live).length;
  let pill = 'No headers are being changed';
  let tone = '';
  if (state.paused) {
    pill = 'Paused';
    tone = ' warn';
  } else if (applied && running) {
    pill = `Changing ${plural(applied, 'header')} · ${plural(running, 'profile')} on`;
    tone = ' accent';
  }
  setText(summary, pill);
  summary.className = `tag${tone}`;
  setText(tabLine, tabUrl ? tabLineText(state, inPlace, tabUrl) : '');
  tabLine.hidden = !tabUrl;

  const outcome = outcomes.find((item) => item.id === profile.id);
  const broken = problems.some(
    (problem) => problem.profileId === profile.id && problem.section === 'filters',
  );
  setText(profileStatus, statusText(profile, outcome, broken, halted));
  refreshApplies(profile, outcome, leftOut);
}

/**
 * The parts of "Applies to" that depend on what is typed.
 *
 * @param {Profile} profile
 * @param {Outcome | undefined} outcome
 * @param {ReadonlySet<string>} leftOut  Ids of the rows that are not applied.
 */
function refreshApplies(profile, outcome, leftOut) {
  const warning = secretWarning(profile);
  setText(secretText, warning);
  secretNote.hidden = !warning;
  const hasSite = profile.filters.some((row) => !narrows(row.kind) && row.value.trim() !== '');
  const hasFrom = profile.filters.some((row) => row.enabled && row.kind === 'from');
  const nowhere = /** @type {HTMLElement | null} */ (app.querySelector('#no-sites'));
  if (nowhere) nowhere.hidden = hasSite;
  const offer = /** @type {HTMLElement | null} */ (app.querySelector('#add-tab-site'));
  if (offer) offer.hidden = siteToOffer(profile) === null;
  const fromNote = /** @type {HTMLElement | null} */ (app.querySelector('#from-note'));
  if (fromNote) fromNote.hidden = !hasFrom;
  // The browser appends once for every rule that matches a request, and each
  // URL pattern and regular expression is a rule of its own.
  const appends = [...profile.requestHeaders, ...profile.responseHeaders].some(
    (row) => row.enabled && row.op === 'append' && row.name.trim() !== '',
  );
  const appendNote = /** @type {HTMLElement | null} */ (app.querySelector('#append-note'));
  if (appendNote) appendNote.hidden = !appends || siteRows(profile).length < 2;

  const answer = tryAddress(profile, outcome, tryText, stopped(), leftOut);
  setText(tryResult, answer.text);
  tryResult.className = `try-result ${answer.verdict}`;
  for (const [id, { row }] of rowElements) row.classList.toggle('matched', id === answer.row);
}

// ----------------------------------------------------------------- the rows

/**
 * Takes a row out and offers "Undo". The keyboard goes to the "Add" button
 * of the list, not to the next row's "Remove": a key held down, or a second
 * click, must not take the next row with it.
 *
 * @param {Section} key
 * @param {string} rowId
 * @param {string} named  What the row is called in the offer to undo; '' for
 *   its place in the list.
 * @param {() => (() => void)} take  Removes the row from its profile and
 *   returns what puts it back.
 */
function removeRow(key, rowId, named, take) {
  const parts = rowElements.get(rowId);
  if (!parts) return;
  const putBack = take();
  changed(true, true);
  const next = app.querySelector(`[data-section="${key}"] .add`);
  if (next instanceof HTMLElement) next.focus();
  offerUndo(`${named || parts.label} removed.`, putBack);
}

/**
 * Puts a row back where "Undo" found it, if its profile is still there.
 *
 * @param {string} profileId
 * @param {string} rowId
 * @param {(profile: Profile) => void} insert
 */
function restoreRow(profileId, rowId, insert) {
  const profile = state.profiles.find((item) => item.id === profileId);
  if (!profile || collectIds([profile]).includes(rowId)) return;
  insert(profile);
  state.selectedId = profile.id;
  changed(true);
  rowElements.get(rowId)?.fields[0]?.focus();
}

/**
 * @param {Profile} profile
 * @param {HeaderSection} key
 * @param {HeaderRow} row
 * @param {number} number  Its place in the list, from 1.
 * @returns {HTMLElement}
 */
function headerRow(profile, key, row, number) {
  const label = `${ROW_WORDS[key]} ${number}`;
  const problem = h('p', { class: 'problem', id: `problem-${row.id}` });
  const note = h('p', { class: 'note', id: `note-${row.id}` });
  const described = `problem-${row.id} note-${row.id}`;
  const value = h('input', {
    type: 'text',
    class: 'value code',
    value: row.value,
    maxLength: MAX_HEADER_VALUE,
    placeholder: 'Value',
    spellcheck: false,
    disabled: row.op === 'remove',
    'aria-label': 'Value',
    'aria-describedby': described,
    oninput: (event) => {
      row.value = event.currentTarget.value;
      changed();
    },
  });
  // A value that is probably a credential is drawn as dots while its box is not in use.
  const mask = () => {
    const secret = looksLikeCredential(row.name);
    value.classList.toggle('secret', secret);
    value.title = secret ? 'Shown while you type in it' : '';
  };
  mask();
  const name = h('input', {
    type: 'text',
    class: 'name code',
    value: row.name,
    maxLength: MAX_HEADER_NAME,
    placeholder: 'Header name',
    spellcheck: false,
    list: `names-${key}`,
    'aria-label': 'Header name',
    'aria-describedby': described,
    oninput: (event) => {
      row.name = event.currentTarget.value;
      mask();
      changed();
    },
  });
  const element = h(
    'div',
    {
      class: 'row' + (row.enabled ? '' : ' off'),
      role: 'group',
      'aria-label': label,
      dataset: { id: row.id },
    },
    h('input', {
      type: 'checkbox',
      checked: row.enabled,
      title: 'On',
      'aria-label': 'On',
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
        'aria-label': 'What to do with the header',
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          row.op = OPS.find((op) => op === chosen) ?? 'set';
          value.disabled = row.op === 'remove';
          changed();
        },
      },
      OPS.map((op) => h('option', { value: op }, OP_LABELS[op])),
    ),
    name,
    value,
    h(
      'button',
      {
        type: 'button',
        class: 'icon quiet remove',
        title: 'Remove',
        'aria-label': `${label}: remove`,
        onclick: (event) => {
          if (isSecondClick(event)) return;
          // The name of a header is not a secret; its value never goes in here.
          const name = row.name.trim();
          removeRow(key, row.id, name && `Header "${name}"`, () => {
            const at = profile[key].indexOf(row);
            profile[key] = profile[key].filter((item) => item !== row);
            return () => restoreRow(profile.id, row.id, (owner) => owner[key].splice(at, 0, row));
          });
        },
      },
      icon('close'),
    ),
    problem,
    note,
  );
  rowElements.set(row.id, { row: element, problem, note, fields: [name, value], label });
  return element;
}

/**
 * One row of "Applies to": a site the profile is for, or a row that narrows
 * it. A profile for every site has only the second sort.
 *
 * @param {Profile} profile
 * @param {FilterRow} row
 * @param {number} number  Its place in the list, from 1.
 * @param {HTMLElement} hint  Where the line about the row's kind goes.
 * @returns {HTMLElement}
 */
function siteRow(profile, row, number, hint) {
  /** @type {readonly FilterKind[]} */
  const kinds = profile.scope === 'all' ? NARROW_KINDS : FILTER_KINDS;
  const label = `${ROW_WORDS.filters} ${number}`;
  const problem = h('p', { class: 'problem', id: `problem-${row.id}` });
  const note = h('p', { class: 'note', hidden: true });
  const value = h('input', {
    type: 'text',
    class: 'value code',
    value: row.value,
    maxLength: MAX_FILTER,
    placeholder: KIND_PLACEHOLDERS[row.kind],
    spellcheck: false,
    'aria-label': 'Site, pattern or expression',
    'aria-describedby': `problem-${row.id} kind-hint`,
    oninput: (event) => {
      row.value = event.currentTarget.value;
      changed();
    },
  });
  const element = h(
    'div',
    {
      class: 'row site' + (row.enabled ? '' : ' off'),
      role: 'group',
      'aria-label': label,
      dataset: { id: row.id },
    },
    h('input', {
      type: 'checkbox',
      checked: row.enabled,
      title: 'On',
      'aria-label': 'On',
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
        'aria-label': 'What this row is',
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          row.kind = kinds.find((kind) => kind === chosen) ?? kinds[0];
          value.placeholder = KIND_PLACEHOLDERS[row.kind];
          setText(hint, KIND_HINTS[row.kind]);
          changed();
        },
      },
      kinds.map((kind) => h('option', { value: kind }, KIND_LABELS[kind])),
    ),
    value,
    h(
      'button',
      {
        type: 'button',
        class: 'icon quiet remove',
        title: 'Remove',
        'aria-label': `${label}: remove`,
        onclick: (event) => {
          if (isSecondClick(event)) return;
          const site = row.value.trim();
          removeRow('filters', row.id, site && `"${site}"`, () => {
            const at = profile.filters.indexOf(row);
            profile.filters = profile.filters.filter((item) => item !== row);
            return () => {
              restoreRow(profile.id, row.id, (owner) => owner.filters.splice(at, 0, row));
            };
          });
        },
      },
      icon('close'),
    ),
    problem,
  );
  // The line under the rows is about the row someone is working on.
  element.addEventListener('focusin', () => setText(hint, KIND_HINTS[row.kind]));
  rowElements.set(row.id, { row: element, problem, note, fields: [value], label });
  return element;
}

/**
 * Adds a row to a section, redraws, and puts the cursor in the new row.
 *
 * @param {string} rowId  The id of the row that `add` adds.
 * @param {() => void} add
 */
function addRow(rowId, add) {
  add();
  changed(true);
  rowElements.get(rowId)?.fields[0]?.focus();
}

/**
 * @param {string} text
 * @param {() => void} onclick
 */
function addButton(text, onclick) {
  return h('button', { type: 'button', class: 'add', onclick }, icon('plus'), text);
}

/**
 * One titled list of header rows with its "Add" button.
 *
 * @param {Profile} profile
 * @param {HeaderSection} key
 * @param {string} title
 * @param {string} hint
 */
function headerBlock(profile, key, title, hint) {
  return h(
    'section',
    { class: 'block card', dataset: { section: key } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'label' }, title),
      h('span', { class: 'hint' }, hint),
    ),
    h(
      'div',
      { class: 'rows' },
      profile[key].map((row, index) => headerRow(profile, key, row, index + 1)),
    ),
    h(
      'div',
      { class: 'row-actions' },
      addButton('Add header', () => {
        const row = createHeader();
        addRow(row.id, () => profile[key].push(row));
      }),
    ),
    h(
      'datalist',
      { id: `names-${key}` },
      NAME_SUGGESTIONS[key].map((name) => h('option', { value: name })),
    ),
  );
}

// --------------------------------------------------------------- applies to

/**
 * One half of the choice between "Only these sites" and "Every site".
 *
 * @param {Profile} profile
 * @param {Scope} scope
 * @param {string} label
 */
function scopeButton(profile, scope, label) {
  const chosen = profile.scope === scope;
  return h(
    'button',
    {
      type: 'button',
      id: `scope-${scope}`,
      class: chosen ? 'on' : '',
      'aria-pressed': String(chosen),
      onclick: () => {
        if (chosen) return;
        profile.scope = scope;
        changed(true);
      },
    },
    label,
  );
}

/**
 * Where the profile applies. It comes before the headers on purpose: a
 * profile sends nothing until this has an answer.
 *
 * @param {Profile} profile
 */
function appliesBlock(profile) {
  const everywhere = profile.scope === 'all';
  const site = tabUrl ? siteOf(tabUrl) : '';
  const rows = profile.filters.filter((row) => !everywhere || narrows(row.kind));
  const hint = h('p', { id: 'kind-hint', class: 'hint' }, rows[0] ? KIND_HINTS[rows[0].kind] : '');
  return h(
    'section',
    { class: 'block card', dataset: { section: 'filters' } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'label' }, 'Applies to'),
      h(
        'div',
        {
          class: 'segmented',
          role: 'group',
          'aria-label': 'Where this profile applies',
          dataset: { part: 'scope' },
        },
        scopeButton(profile, 'sites', 'Only these sites'),
        scopeButton(profile, 'all', 'Every site'),
      ),
    ),
    everywhere
      ? [
          h('p', { class: 'callout' }, 'Every request, to any site, gets the changes below.'),
          secretNote,
        ]
      : h(
          'p',
          { id: 'no-sites', class: 'callout', hidden: true },
          'Nothing is sent anywhere yet. Add the sites these headers are for, ',
          'or choose "Every site".',
        ),
    h(
      'div',
      { class: 'rows' },
      rows.map((row, index) => siteRow(profile, row, index + 1, hint)),
    ),
    h(
      'div',
      { class: 'row-actions' },
      addButton(everywhere ? 'Add exception' : 'Add site', () => {
        const row = createFilter(everywhere ? 'except' : 'domain');
        addRow(row.id, () => profile.filters.push(row));
      }),
      !everywhere &&
        h(
          'button',
          {
            type: 'button',
            id: 'add-tab-site',
            hidden: true,
            onclick: () => {
              const row = { ...createFilter(), value: site };
              addRow(row.id, () => profile.filters.push(row));
            },
          },
          `Add this tab's site (${site})`,
        ),
    ),
    hint,
    h(
      'p',
      { id: 'from-note', class: 'hint', hidden: true },
      'With "Only from pages of", an address you type or open from a bookmark is not ',
      'changed: no page asked for it.',
    ),
    h(
      'p',
      { id: 'append-note', class: 'hint', hidden: true },
      'Append is applied once for every row above that matches a request, so keep the sites ',
      'from overlapping when a header is appended.',
    ),
    h(
      'div',
      { class: 'try' },
      h(
        'label',
        null,
        h('span', { class: 'try-label' }, 'Test an address'),
        h('input', {
          type: 'text',
          id: 'try-url',
          value: tryText,
          maxLength: MAX_FILTER,
          placeholder: 'https://api.example.com/v2/users',
          spellcheck: false,
          oninput: (event) => {
            tryText = event.currentTarget.value;
            void validate();
          },
        }),
      ),
      tryResult,
    ),
  );
}

// --------------------------------------------------------- the profile list

/**
 * @param {string} base
 * @param {boolean} numbered  "Profile 1" rather than "Profile".
 * @returns {string}  A name no profile has yet.
 */
function freeName(base, numbered) {
  const taken = new Set(state.profiles.map((profile) => profile.name.trim().toLowerCase()));
  if (!numbered && !taken.has(base.toLowerCase())) return base;
  for (let n = numbered ? 1 : 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Moves the keyboard to the selected profile's entry in the list. */
function focusSelected() {
  const pick = app.querySelector('.profile-item.selected .profile-pick');
  if (pick instanceof HTMLElement) pick.focus();
}

/**
 * Adds a profile and shows it, with the cursor on its name.
 *
 * @param {string} [site]  A site the new profile is for from the start.
 */
function addProfile(site) {
  const color = COLORS[state.profiles.length % COLORS.length];
  const name = site ? freeName(site.slice(0, MAX_NAME - 4), false) : freeName('Profile', true);
  const created = createProfile(name, color);
  if (site) created.filters.push({ ...createFilter(), value: site });
  state.profiles.push(created);
  state.selectedId = created.id;
  changed(true);
  /** @type {HTMLInputElement} */ ($('#profile-name')).select();
}

/** @param {Profile} profile */
function profileItem(profile) {
  const selected = profile.id === state.selectedId;
  const name = h('span', { class: 'name' }, profile.name || 'Unnamed');
  const dot = h('span', { class: 'dot', style: { background: profile.color } });
  const where = h('span', { class: 'where' }, whereParts(profile));
  const flag = h('span', { class: 'flag' });
  const here = h(
    'span',
    { class: 'tag accent here', hidden: true, title: 'Has to do with the tab this popup is over' },
    'this tab',
  );
  const item = h(
    'div',
    {
      class: 'profile-item' + (selected ? ' selected' : '') + (profile.enabled ? '' : ' off'),
      role: 'listitem',
      dataset: { id: profile.id },
    },
    h('input', {
      type: 'checkbox',
      class: 'switch',
      checked: profile.enabled,
      title: 'On',
      'aria-label': `${profile.name || 'Unnamed'}: on`,
      onchange: (event) => {
        profile.enabled = event.currentTarget.checked;
        changed(true);
      },
    }),
    h(
      'button',
      {
        type: 'button',
        class: 'profile-pick',
        'aria-current': String(selected),
        onclick: () => {
          if (selected) return;
          state.selectedId = profile.id;
          changed(true);
        },
      },
      dot,
      name,
      h('span', { class: 'under' }, where, flag),
      here,
    ),
  );
  profileElements.set(profile.id, { item, name, dot, where, flag, here });
  return item;
}

function sidebar() {
  const site = tabUrl ? siteOf(tabUrl) : '';
  return h(
    'aside',
    { class: 'sidebar', 'aria-label': 'Profiles' },
    h(
      'div',
      { id: 'profiles', class: state.paused ? 'paused' : '', role: 'list' },
      state.profiles.map(profileItem),
    ),
    state.profiles.length > 1 &&
      h('p', { class: 'hint order' }, 'When two change the same header, the higher one wins.'),
    h(
      'button',
      { type: 'button', id: 'new-profile', onclick: () => addProfile() },
      icon('plus'),
      'New profile',
    ),
    site !== '' &&
      h(
        'button',
        {
          type: 'button',
          id: 'new-for-tab',
          title: `A new profile for ${site}`,
          onclick: () => addProfile(site),
        },
        icon('plus'),
        h('span', { class: 'clip' }, `New profile for ${site}`),
      ),
  );
}

// -------------------------------------------------------- the selected one

/**
 * Deletes a profile at once and offers to put it back.
 *
 * @param {Profile} profile
 */
function deleteProfile(profile) {
  const at = state.profiles.indexOf(profile);
  state.profiles = state.profiles.filter((item) => item !== profile);
  state.selectedId = state.profiles[Math.max(0, at - 1)].id;
  changed(true, true);
  focusSelected();
  offerUndo(`Profile "${profile.name || 'Unnamed'}" deleted.`, () => {
    if (view !== 'open' || state.profiles.some((item) => item.id === profile.id)) return;
    state.profiles.splice(at, 0, profile);
    state.selectedId = profile.id;
    changed(true);
    focusSelected();
  });
}

/**
 * @param {Profile} profile
 * @param {-1 | 1} by  -1 moves the profile up the list, 1 down.
 */
function moveButton(profile, by) {
  const from = state.profiles.indexOf(profile);
  const to = from + by;
  const direction = by < 0 ? 'up' : 'down';
  return h(
    'button',
    {
      type: 'button',
      class: 'icon',
      id: `move-${direction}`,
      disabled: to < 0 || to >= state.profiles.length,
      title: `Move ${direction}. When two profiles change the same header, the higher one wins.`,
      'aria-label': `Move ${direction} the list`,
      onclick: () => {
        state.profiles.splice(from, 1);
        state.profiles.splice(to, 0, profile);
        changed(true);
        // At the end of the list this button is switched off: the other one takes over.
        const still = app.querySelector(`#move-${direction}:enabled, [id^="move-"]:enabled`);
        if (still instanceof HTMLElement) still.focus();
      },
    },
    icon(direction),
  );
}

/** @param {Profile} profile */
function duplicateButton(profile) {
  return h(
    'button',
    {
      type: 'button',
      id: 'duplicate-profile',
      title: 'Makes a copy that starts off',
      onclick: () => {
        // Normalising a copy that reuses the ids hands out fresh ones.
        const taken = new Set(collectIds(state.profiles));
        const [copy] = normalizeProfiles([structuredClone(profile)], taken);
        copy.name = `${profile.name} copy`.slice(0, MAX_NAME);
        // Two live copies would make every change twice.
        copy.enabled = false;
        state.profiles.splice(state.profiles.indexOf(profile) + 1, 0, copy);
        state.selectedId = copy.id;
        changed(true);
      },
    },
    icon('copy'),
    'Duplicate',
  );
}

/** @param {Profile} profile */
function detailHead(profile) {
  const last = state.profiles.length < 2;
  return h(
    'div',
    { class: 'detail-head', dataset: { part: 'head' } },
    h('input', {
      type: 'color',
      class: 'color',
      value: profile.color,
      title: 'Colour',
      'aria-label': 'Colour of this profile in the list',
      oninput: (event) => {
        profile.color = event.currentTarget.value;
        const dot = profileElements.get(profile.id)?.dot;
        if (dot) dot.style.background = profile.color;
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
        const name = profileElements.get(profile.id)?.name;
        if (name) name.textContent = profile.name || 'Unnamed';
        changed();
      },
    }),
    h(
      'label',
      { class: 'power' },
      h('input', {
        type: 'checkbox',
        class: 'switch',
        id: 'profile-enabled',
        checked: profile.enabled,
        onchange: (event) => {
          profile.enabled = event.currentTarget.checked;
          changed(true);
        },
      }),
      'On',
    ),
    // The rest needs room, and a slip is costlier in a popup that closes at a click.
    !isPopup && [
      duplicateButton(profile),
      moveButton(profile, -1),
      moveButton(profile, 1),
      h(
        'button',
        {
          type: 'button',
          class: 'danger',
          id: 'delete-profile',
          disabled: last,
          title: last ? 'The last profile cannot be deleted' : '',
          onclick: (event) => {
            if (!isSecondClick(event)) deleteProfile(profile);
          },
        },
        icon('trash'),
        'Delete',
      ),
    ],
  );
}

// ------------------------------------------------------ backup and passphrase

/** Import and export: only in the full tab. */
function fileBlock() {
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
    'section',
    { class: 'card', dataset: { section: 'files' } },
    h('h2', null, 'Import and export'),
    h('p', { class: 'hint' }, 'Profiles as a JSON file. Importing adds to what is here.'),
    h(
      'div',
      { class: 'buttons' },
      h(
        'button',
        { type: 'button', id: 'import', onclick: () => fileInput.click() },
        icon('import'),
        'Import',
      ),
      fileInput,
      h(
        'button',
        {
          type: 'button',
          id: 'export-one',
          onclick: () => exportProfiles([selectedProfile(state)]),
        },
        icon('export'),
        h('span', { id: 'export-one-name', class: 'clip' }),
      ),
      h(
        'button',
        { type: 'button', id: 'export-all', onclick: () => exportProfiles(state.profiles) },
        icon('export'),
        'Export all profiles',
      ),
    ),
    h('p', { id: 'message', class: 'hint', role: 'status' }, message),
    h(
      'div',
      { class: 'notice' },
      icon('warning'),
      h(
        'p',
        null,
        'Exported files are not encrypted: they hold your header values as plain text, ',
        'including any tokens or cookies. Imported profiles start off.',
      ),
    ),
  );
}

// ------------------------------------------------- the bars around the views

/** What is wrong right now, above the editor; nothing while all is well. */
function syncBanner() {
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
  const text = lines.join('\n');
  if (text === bannerText) return;
  bannerText = text;
  bannerBox.hidden = lines.length === 0;
  if (lines.length === 0) {
    bannerBox.replaceChildren();
    return;
  }
  const body = h(
    'div',
    null,
    lines.map((line) => h('p', null, line)),
  );
  bannerBox.replaceChildren(icon('warning'), body);
}

/** Brings the switch at the top in line with the profiles. */
function syncTools() {
  powerInput.checked = !state.paused;
}

/**
 * Shows another view of the tab.
 *
 * @param {PageName} name
 */
function show(name) {
  flush();
  page = name;
  draw();
  const current = tools.querySelector(`#view-${name}`);
  if (current instanceof HTMLElement) current.focus();
}

/** The views of the tab, as a row of buttons in the bar at the top. */
function viewNav() {
  /** @type {[PageName, string][]} */
  let items = [
    ['main', 'Profiles'],
    ['settings', 'Backup and passphrase'],
    ['about', 'About'],
  ];
  if (view !== 'open') {
    items = [
      ['main', view === 'setup' ? 'Get started' : 'Unlock'],
      ['about', 'About'],
    ];
  }
  return h(
    'nav',
    { class: 'views', 'aria-label': 'Views', dataset: { part: 'views' } },
    items.map(([name, label]) =>
      h(
        'button',
        {
          type: 'button',
          id: `view-${name}`,
          class: page === name ? 'on' : '',
          'aria-current': page === name ? 'page' : 'false',
          onclick: () => show(name),
        },
        label,
      ),
    ),
  );
}

function lockButton() {
  return h(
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
    icon('lock'),
    'Lock',
  );
}

function openTabButton() {
  return h(
    'button',
    {
      type: 'button',
      id: 'open-tab',
      title: 'More room, import and export, the passphrase, and about this extension',
      onclick: () => void chrome.runtime.openOptionsPage(),
    },
    icon('external'),
    'Open in a tab',
  );
}

/** The bar at the top, next to the name: the views, and what is on. */
function drawTools() {
  const pause = h(
    'label',
    { class: 'power', title: 'Pauses every profile at once, and starts them again' },
    powerInput,
    powerText,
  );
  tools.replaceChildren(
    ...flatten([
      !isPopup && viewNav(),
      h('span', { class: 'spacer' }),
      view === 'open' && [summary, pause, lockButton(), isPopup && openTabButton()],
    ]),
  );
}

/** The line at the bottom: what this is, and where its source is. */
function drawFoot() {
  const about = isPopup
    ? [
        'Free software · ',
        h(
          'button',
          {
            type: 'button',
            class: 'link',
            id: 'about-link',
            onclick: async () => {
              await askForAbout();
              void chrome.runtime.openOptionsPage();
            },
          },
          'About',
        ),
      ]
    : [
        'Free software, GPL-3.0-or-later · ',
        link(LINKS.source, 'Source code'),
        ' · ',
        link(LINKS.problems, 'Report a problem'),
      ];
  foot.replaceChildren(h('p', { id: 'foot-about' }, `LibreHeaders ${VERSION} · `, about), saved);
}

/**
 * Says which control has the keyboard, so that it can have it again after
 * the page is rebuilt: the row or list entry it is in, and its place there.
 *
 * @returns {{ path: string, index: number } | null}
 */
function focusedControl() {
  const active = document.activeElement;
  const holder = active?.closest('[data-id], [data-part]');
  if (!active || !(holder instanceof HTMLElement)) return null;
  // A profile or a row is found by its id, a part of the page by its name:
  // an id that came in with an imported file can then never be taken for one.
  const { id, part } = holder.dataset;
  const path = id ? `[data-id="${CSS.escape(id)}"]` : `[data-part="${part}"]`;
  return { path, index: [...holder.querySelectorAll('input, select, button')].indexOf(active) };
}

/** Redraws what depends on the profiles, in the view that is shown. */
function render() {
  if (view !== 'open') return;
  syncTools();
  syncBanner();
  showSaved();
  const profile = selectedProfile(state);
  state.selectedId = profile.id;
  if (page !== 'main') {
    const name = document.querySelector('#export-one-name');
    if (name) setText(name, `Export "${profile.name || 'Unnamed'}"`);
    void validate();
    return;
  }

  const focused = focusedControl();
  const scrolled = [...layoutBox.children].map((pane) => pane.scrollTop);
  rowElements.clear();
  profileElements.clear();
  layoutBox.replaceChildren(
    sidebar(),
    h(
      'section',
      { class: 'detail', 'aria-label': 'The selected profile' },
      detailHead(profile),
      profileStatus,
      appliesBlock(profile),
      headerBlock(profile, 'requestHeaders', 'Request headers', 'Sent to the server.'),
      headerBlock(profile, 'responseHeaders', 'Response headers', 'Seen by the page.'),
    ),
  );
  for (const [index, pane] of [...layoutBox.children].entries()) {
    pane.scrollTop = scrolled[index] ?? 0;
  }

  if (focused) {
    const holder = document.querySelector(focused.path);
    const again = holder?.querySelectorAll('input, select, button')[focused.index];
    /** @type {HTMLElement | undefined} */ (again)?.focus();
  }
  void validate();
}

/**
 * The popup asks for a height, and a small screen or a zoomed browser gives
 * it less. It then takes the height it was given, so that its two panes
 * scroll and the page around them does not.
 */
function fitPopup() {
  if (!isPopup) return;
  document.body.classList.remove('short');
  requestAnimationFrame(() => {
    document.body.classList.toggle('short', innerHeight < document.body.offsetHeight);
  });
}

/** Draws the whole page: the bars, and the view that the stored data calls for. */
function draw() {
  if (view !== 'open' && page === 'settings') page = 'main';
  document.body.classList.toggle('gated', view !== 'open' && page === 'main');
  drawTools();
  drawFoot();
  if (page === 'about') {
    app.replaceChildren(aboutView());
  } else if (view !== 'open') {
    app.replaceChildren(gate(view));
  } else if (page === 'settings') {
    app.replaceChildren(
      bannerBox,
      h('h1', null, 'Backup and passphrase'),
      h('div', { class: 'extras' }, fileBlock(), passphraseCard()),
    );
  } else {
    const heading = h('h1', { class: 'sr-only' }, 'Profiles');
    app.replaceChildren(...flatten([heading, bannerBox, isPopup && tabLine, layoutBox]));
  }
  render();
  fitPopup();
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
  // The file picker only suggests .json files; this is what refuses the others.
  if (!/\.json$/i.test(file.name)) {
    setMessage('Nothing was imported: choose a file whose name ends in .json.');
    return;
  }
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
  // Imported profiles arrive off: headers from a file should not start
  // flowing until the user has looked at them.
  for (const profile of incoming) profile.enabled = false;
  state.profiles.push(...incoming);
  changed(true);
  const names = incoming.map((profile) => profile.name).join(', ');
  const count = plural(incoming.length, 'profile');
  setMessage(`Imported ${count}, off: ${names}. Look at them, then switch them on.`);
}

// --------------------------------------------------------------------- wiring

/**
 * The address of the tab under the popup, when it is a web page. A full-tab
 * editor has no such tab: the tab in front is the editor itself.
 *
 * @returns {Promise<URL | null>}
 */
async function readTabUrl() {
  if (!isPopup) return null;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = parseAddress(tab?.url ?? '');
  return url && /^https?:$/.test(url.protocol) ? url : null;
}

/**
 * Shows what the stored data calls for: the editor, the passphrase prompt or
 * the first-use form.
 */
async function refresh() {
  const run = ++refreshRun;
  const [loaded, stored, tab] = await Promise.all([
    loadView(),
    chrome.storage.session.get('applyStatus'),
    readTabUrl(),
  ]);
  if (run !== refreshRun) return; // a newer change is already being shown
  clearTimeout(saveTimer);
  saveTimer = 0;
  const unlockedNow = started && view !== 'open' && loaded.view === 'open';
  view = loaded.view;
  if (loaded.view === 'open') {
    state = loaded.state;
    writtenJson = canonical(state);
    applyStatus = readStatus(stored.applyStatus);
    tabUrl = tab;
    forgetErased();
    draw();
    if (unlockedNow && page === 'main') focusSelected();
    started = true;
    return;
  }
  // Locked: this page forgets the profiles too, and anything it kept for "Undo".
  state = normalizeState(null);
  writtenJson = '';
  applyStatus = null;
  tabUrl = null;
  tryText = '';
  bannerText = '';
  message = '';
  unsaved = false;
  rowElements.clear();
  profileElements.clear();
  spoken.clear();
  hideToast();
  layoutBox.replaceChildren();
  bannerBox.replaceChildren();
  bannerBox.hidden = true;
  for (const kept of [summary, tabLine, profileStatus, tryResult, secretText, saved, live]) {
    kept.textContent = '';
  }
  draw();
  if (page === 'main') app.querySelector('input')?.focus();
  started = true;
}

/**
 * Shows "About" when the popup asked for it. Only the tab has that view, and
 * only the tab the browser brought to the front follows: one left open in
 * the background keeps what it shows, and anything half typed in it.
 */
async function followIntent() {
  if (isPopup || document.hidden) return;
  if (await takeIntent()) show('about');
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.intent?.newValue !== undefined) void followIntent();
  if (area === 'session' && changes.applyStatus && view === 'open') {
    applyStatus = readStatus(changes.applyStatus.newValue);
    syncBanner();
    if (!saveTimer) showSaved();
    // What is live depends on whether the browser took the rules.
    void validate();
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
  else void followIntent();
});
document.addEventListener('keydown', (event) => {
  const { target } = event;
  // A key held down on "Remove" or "Delete" acts once, not once per repeat.
  if (event.repeat && target instanceof Element && target.closest('.remove, #delete-profile')) {
    event.preventDefault();
    return;
  }
  // Ctrl+Z takes back a removal while "Undo" is on offer, unless a box that
  // is typed in has the keyboard: there the keys undo typing, as they always do.
  const typing =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && target.type !== 'checkbox');
  const asked = event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey);
  if (!asked || typing) return;
  const undo = toast.querySelector('#undo');
  if (!(undo instanceof HTMLElement)) return;
  event.preventDefault();
  undo.click();
});

void refresh().then(followIntent);
