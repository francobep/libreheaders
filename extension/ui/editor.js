// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// The editor, used both as the toolbar popup and as the full-tab options
// page: the profiles on the left, the selected one on the right. A profile
// says where it applies first and which headers it changes second.
//
// Every edit goes straight to session storage, which is memory only (a popup
// can close at any moment); the service worker turns it into browser rules
// and writes it to disk encrypted. While the profiles are locked the page
// shows the passphrase prompt instead (see gate.js).

import { $, errorText, h, readTextFile, saveFile } from '../lib/dom.js';
import { concernsPage, parseAddress, profileApplies, siteOf } from '../lib/match.js';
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
import { compileRules, normalizeDomain, siteRows, unfilteredSecrets } from '../lib/rules.js';
import { loadView, lock, writeState } from '../lib/store.js';
import { gate, passphraseSection } from './gate.js';

/**
 * @typedef {import('../lib/model.js').FilterKind} FilterKind
 * @typedef {import('../lib/model.js').FilterRow} FilterRow
 * @typedef {import('../lib/model.js').HeaderRow} HeaderRow
 * @typedef {import('../lib/model.js').HeaderSection} HeaderSection
 * @typedef {import('../lib/model.js').Op} Op
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Scope} Scope
 * @typedef {import('../lib/model.js').Section} Section
 * @typedef {import('../lib/rules.js').Outcome} Outcome
 * @typedef {{ ok: boolean, error: string, saveError: string }} ApplyStatus
 */

/**
 * The parts of a profile's entry in the list that change while typing.
 *
 * @typedef {object} ProfileParts
 * @property {HTMLElement} item
 * @property {HTMLElement} name
 * @property {HTMLElement} dot
 * @property {HTMLElement} where
 * @property {HTMLElement} here
 */

const isPopup = document.body.classList.contains('popup');
const app = $('#app');

/** @type {Readonly<Record<Op, string>>} */
const OP_LABELS = { set: 'Set', append: 'Append', remove: 'Remove' };
/** @type {Readonly<Record<FilterKind, string>>} */
const KIND_LABELS = {
  domain: 'Domain',
  url: 'URL pattern',
  regex: 'Regex',
  except: 'Except domain',
  from: 'From pages of',
};
/** @type {Readonly<Record<FilterKind, string>>} */
const KIND_PLACEHOLDERS = {
  domain: 'example.com (subdomains included)',
  url: '||api.example.com/v2/*',
  regex: '^https://(api|auth)\\.example\\.com/',
  except: 'static.example.com (left out, with its subdomains)',
  from: 'app.example.com (only requests its pages make)',
};
/**
 * Suggestions for the header name boxes: the names people change most often.
 *
 * @type {Readonly<Record<HeaderSection, readonly string[]>>}
 */
const NAME_SUGGESTIONS = {
  requestHeaders: [
    'Accept',
    'Accept-Language',
    'Authorization',
    'Cache-Control',
    'Cookie',
    'Origin',
    'Pragma',
    'Referer',
    'User-Agent',
    'X-Api-Key',
    'X-Forwarded-For',
    'X-Forwarded-Host',
    'X-Forwarded-Proto',
    'X-Request-Id',
    'X-Requested-With',
  ],
  responseHeaders: [
    'Access-Control-Allow-Credentials',
    'Access-Control-Allow-Headers',
    'Access-Control-Allow-Methods',
    'Access-Control-Allow-Origin',
    'Cache-Control',
    'Content-Security-Policy',
    'Content-Type',
    'Set-Cookie',
    'Strict-Transport-Security',
    'X-Frame-Options',
  ],
};

/** @type {'open' | 'locked' | 'setup'} */
let view = 'locked';
let state = normalizeState(null); // replaced by refresh() before the editor is drawn
let writtenJson = ''; // canonical form of what we last read from or wrote to storage
let saveTimer = 0;
let validateRun = 0;
let refreshRun = 0;
/** @type {ApplyStatus | null} */
let applyStatus = null;
let message = '';
/**
 * The address of the tab the popup was opened over. It is used to offer that
 * site and to mark the profiles that cover it, and it stays in this page: it
 * reaches storage only as a site row someone chose to add.
 *
 * @type {URL | null}
 */
let tabUrl = null;
/** What is typed in "Try an address"; kept while the page is redrawn. */
let tryText = '';
/**
 * Row id -> its element and the line under it that explains a problem.
 *
 * @type {Map<string, { row: HTMLElement, problem: HTMLElement }>}
 */
const rowElements = new Map();
/** @type {Map<string, ProfileParts>} */
const profileElements = new Map();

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

/**
 * @param {number} count
 * @param {string} noun
 * @returns {string}  "1 site", "3 sites".
 */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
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
 * One line under the profile's name that says what it is doing right now.
 *
 * @param {Profile} profile
 * @param {Outcome | undefined} outcome
 * @param {boolean} flagged  One of its "Applies to" rows has a problem.
 */
function statusText(profile, outcome, flagged) {
  if (!outcome) return '';
  if (!profile.enabled) return 'Off: this profile changes nothing.';
  if (!outcome.places) {
    return flagged
      ? 'Not applied anywhere: fix the rows marked in red first.'
      : 'Not applied anywhere yet: it has no site.';
  }
  if (!outcome.changes) return 'On, but it has no header to change yet.';
  const where = profile.scope === 'all' ? 'every site' : plural(outcome.places, 'site rule');
  const what = plural(outcome.changes, 'header change');
  return state.paused ? `Paused: ${what} on ${where}.` : `On: ${what} on ${where}.`;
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
  return `${list} ${verb} sent to every site you visit. Choose "Only these sites" to limit it.`;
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
 * The answer of "Try an address" for the selected profile.
 *
 * @param {Profile} profile
 * @returns {{ text: string, row: string | null, verdict: 'yes' | 'no' | '' }}
 */
function tryAddress(profile) {
  if (!tryText.trim()) return { text: '', row: null, verdict: '' };
  const url = parseAddress(tryText);
  if (!url) {
    return { text: 'Enter an address such as https://example.com/page.', row: null, verdict: '' };
  }
  const result = profileApplies(profile, url);
  const row = profile.filters.find((item) => item.id === result.row);
  const named = row ? `"${row.value.trim()}"` : '';
  // An address cannot tell which page asks for it.
  const from = result.from.length ? ` Only when a page of ${result.from.join(' or ')} asks.` : '';
  switch (result.why) {
    case 'site': {
      const kind = row ? KIND_LABELS[row.kind].toLowerCase() : 'site';
      return { text: `Yes: the ${kind} ${named} matches.${from}`, row: result.row, verdict: 'yes' };
    }
    case 'everywhere':
      return { text: `Yes: this profile is for every site.${from}`, row: null, verdict: 'yes' };
    case 'excepted':
      return { text: `No: ${named} is left out.`, row: result.row, verdict: 'no' };
    case 'broken':
      return { text: 'No: fix the row marked in red first.', row: null, verdict: 'no' };
    case 'unsure': {
      const text = 'Cannot tell here: a regular expression uses syntax only the browser can check.';
      return { text, row: null, verdict: '' };
    }
    default:
      return { text: 'No: none of these sites match that address.', row: null, verdict: 'no' };
  }
}

/**
 * Marks the rows that will not be applied and refreshes every text that
 * follows from what is typed.
 */
async function validate() {
  const run = ++validateRun;
  const { problems, outcomes, applied } = await compileRules(state, isRegexSupported);
  if (run !== validateRun || view !== 'open') return; // a newer edit is already being checked

  const byRow = new Map(problems.map((problem) => [problem.id, problem.message]));
  for (const [id, { row, problem }] of rowElements) {
    row.classList.toggle('has-problem', byRow.has(id));
    problem.textContent = byRow.get(id) ?? '';
  }

  const flagged = new Set(problems.map((problem) => problem.profileId));
  for (const profile of state.profiles) {
    const parts = profileElements.get(profile.id);
    if (!parts) continue;
    parts.where.replaceChildren(...whereParts(profile));
    parts.item.classList.toggle('flagged', flagged.has(profile.id));
    parts.here.hidden = !(tabUrl && concernsPage(profile, tabUrl));
  }

  const live = outcomes.filter((outcome) => outcome.live).length;
  const summary = $('#summary');
  summary.classList.toggle('live', applied > 0);
  if (state.paused) summary.textContent = 'Paused';
  else if (!applied) summary.textContent = 'Nothing is changed';
  else summary.textContent = `${plural(applied, 'change')} from ${plural(live, 'profile')}`;

  const profile = selectedProfile(state);
  const outcome = outcomes.find((item) => item.id === profile.id);
  const broken = problems.some(
    (problem) => problem.profileId === profile.id && problem.section === 'filters',
  );
  $('#profile-status').textContent = statusText(profile, outcome, broken);
  refreshApplies(profile);
}

/**
 * The parts of "Applies to" that depend on what is typed.
 *
 * @param {Profile} profile
 */
function refreshApplies(profile) {
  const warning = /** @type {HTMLElement | null} */ (app.querySelector('#secret-warning'));
  if (warning) {
    warning.textContent = secretWarning(profile);
    warning.hidden = !warning.textContent;
  }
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

  const result = app.querySelector('#try-result');
  if (!result) return;
  const answer = tryAddress(profile);
  result.textContent = answer.text;
  result.className = `try-result ${answer.verdict}`;
  for (const [id, { row }] of rowElements) row.classList.toggle('matched', id === answer.row);
}

// ----------------------------------------------------------------- the rows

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
      list: `names-${key}`,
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
 * One row of "Applies to": a site the profile is for, or a row that narrows
 * it. A profile for every site has only the second sort.
 *
 * @param {Profile} profile
 * @param {FilterRow} row
 * @returns {HTMLElement}
 */
function siteRow(profile, row) {
  /** @type {readonly FilterKind[]} */
  const kinds = profile.scope === 'all' ? NARROW_KINDS : FILTER_KINDS;
  const problem = h('div', { class: 'problem' });
  const value = h('input', {
    type: 'text',
    class: 'value',
    value: row.value,
    maxLength: MAX_FILTER,
    placeholder: KIND_PLACEHOLDERS[row.kind],
    spellcheck: false,
    'aria-label': 'Site or domain',
    oninput: (event) => {
      row.value = event.currentTarget.value;
      changed();
    },
  });
  const element = h(
    'div',
    { class: 'row site' + (row.enabled ? '' : ' off'), dataset: { id: row.id } },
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
        'aria-label': 'What this row is',
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          row.kind = kinds.find((kind) => kind === chosen) ?? kinds[0];
          value.placeholder = KIND_PLACEHOLDERS[row.kind];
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
 * Adds a row to a section, redraws, and puts the cursor in the new row.
 *
 * @param {Section} key
 * @param {() => void} add
 */
function addRow(key, add) {
  add();
  changed(true);
  const inputs = app.querySelectorAll(`[data-section="${key}"] .row input[type="text"]`);
  const perRow = key === 'filters' ? 1 : 2;
  /** @type {HTMLElement | undefined} */ (inputs[inputs.length - perRow])?.focus();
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
    { class: 'block', dataset: { section: key } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'label' }, title),
      h('span', { class: 'hint' }, hint),
      h(
        'button',
        {
          type: 'button',
          class: 'add',
          onclick: () => addRow(key, () => profile[key].push(createHeader())),
        },
        'Add header',
      ),
    ),
    profile[key].map((row) => headerRow(profile, key, row)),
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
  return h(
    'section',
    { class: 'block', dataset: { section: 'filters' } },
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
          dataset: { id: 'scope' },
        },
        scopeButton(profile, 'sites', 'Only these sites'),
        scopeButton(profile, 'all', 'Every site'),
      ),
      h('span', { class: 'hint' }),
      h(
        'button',
        {
          type: 'button',
          class: 'add',
          onclick: () => {
            const row = createFilter(everywhere ? 'except' : 'domain');
            addRow('filters', () => profile.filters.push(row));
          },
        },
        everywhere ? 'Add exception' : 'Add site',
      ),
    ),
    everywhere
      ? [
          h('p', { class: 'callout' }, 'Every request, to any site, gets the changes below.'),
          h('div', { id: 'secret-warning', class: 'notice', hidden: true }),
        ]
      : h(
          'p',
          { id: 'no-sites', class: 'callout', hidden: true },
          'Nothing is sent anywhere yet. Add the sites these headers are for, ',
          'or choose "Every site".',
        ),
    rows.map((row) => siteRow(profile, row)),
    !everywhere &&
      h(
        'button',
        {
          type: 'button',
          id: 'add-tab-site',
          class: 'primary',
          hidden: true,
          title: 'The site of the tab this popup is over',
          onclick: () => {
            profile.filters.push({ ...createFilter(), value: site });
            changed(true);
          },
        },
        `Add ${site}`,
      ),
    !everywhere &&
      h(
        'p',
        { class: 'hint' },
        'Domain covers its subdomains. URL pattern: * is anything, || starts a domain. ',
        'Regex is tried on the whole address.',
      ),
    everywhere &&
      h(
        'p',
        { class: 'hint' },
        '"Except domain" leaves a site out. ',
        '"From pages of" keeps only what pages of a site ask for.',
      ),
    h(
      'p',
      { id: 'from-note', class: 'hint', hidden: true },
      'With "From pages of", an address you type or open from a bookmark is not changed: ',
      'no page asked for it.',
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
      h('input', {
        type: 'text',
        id: 'try-url',
        value: tryText,
        maxLength: MAX_FILTER,
        placeholder: 'Try an address: https://api.example.com/v2/users',
        spellcheck: false,
        'aria-label': 'Try an address',
        oninput: (event) => {
          tryText = event.currentTarget.value;
          void validate();
        },
      }),
      h('span', { id: 'try-result', class: 'try-result', role: 'status' }),
    ),
  );
}

// --------------------------------------------------------- the profile list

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

/** @param {Profile} profile */
function profileItem(profile) {
  const selected = profile.id === state.selectedId;
  const name = h('span', { class: 'name' }, profile.name || 'Unnamed');
  const dot = h('span', { class: 'dot', style: { background: profile.color } });
  const where = h('span', { class: 'where' }, whereParts(profile));
  const here = h(
    'span',
    { class: 'tag here', hidden: true, title: 'Has to do with the tab this popup is over' },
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
      here,
      where,
    ),
  );
  profileElements.set(profile.id, { item, name, dot, where, here });
  return item;
}

function sidebar() {
  return h(
    'aside',
    { class: 'sidebar' },
    h(
      'div',
      { id: 'profiles', role: 'list', 'aria-label': 'Profiles' },
      state.profiles.map(profileItem),
    ),
    h(
      'button',
      {
        type: 'button',
        id: 'new-profile',
        onclick: () => {
          const color = COLORS[state.profiles.length % COLORS.length];
          const created = createProfile(uniqueName('Profile'), color);
          state.profiles.push(created);
          state.selectedId = created.id;
          changed(true);
          /** @type {HTMLInputElement} */ ($('#profile-name')).select();
        },
      },
      'New profile',
    ),
  );
}

// -------------------------------------------------------- the selected one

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
        const index = state.profiles.indexOf(profile);
        state.profiles = state.profiles.filter((item) => item !== profile);
        state.selectedId = state.profiles[Math.max(0, index - 1)].id;
        changed(true);
      },
    },
    'Delete',
  );
  return button;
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
      title: `Move ${direction}. When two profiles change the same header, the upper one wins.`,
      'aria-label': `Move ${direction}`,
      onclick: () => {
        state.profiles.splice(from, 1);
        state.profiles.splice(to, 0, profile);
        changed(true);
      },
    },
    by < 0 ? '▲' : '▼',
  );
}

/** @param {Profile} profile */
function detailHead(profile) {
  return h(
    'div',
    { class: 'detail-head', dataset: { id: 'head' } },
    h('input', {
      type: 'color',
      class: 'color',
      value: profile.color,
      title: 'Colour',
      'aria-label': 'Colour',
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
    h(
      'button',
      {
        type: 'button',
        id: 'duplicate-profile',
        title: 'Makes a copy that starts switched off',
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
      'Duplicate',
    ),
    moveButton(profile, -1),
    moveButton(profile, 1),
    deleteButton(profile),
  );
}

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
    { class: 'block', dataset: { section: 'files' } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'label' }, 'Import and export'),
      h('span', { class: 'hint' }, 'Profiles as a JSON file.'),
    ),
    h(
      'div',
      { class: 'buttons' },
      h('button', { type: 'button', id: 'import', onclick: () => fileInput.click() }, 'Import'),
      fileInput,
      h(
        'button',
        {
          type: 'button',
          id: 'export-one',
          onclick: () => exportProfiles([selectedProfile(state)]),
        },
        'Export this profile',
      ),
      h(
        'button',
        { type: 'button', id: 'export-all', onclick: () => exportProfiles(state.profiles) },
        'Export all profiles',
      ),
    ),
    h('p', { id: 'message', class: 'hint', role: 'status' }, message),
    h(
      'p',
      { class: 'hint' },
      'Exported files are not encrypted: they hold your header values as plain text, ',
      'including any tokens or cookies. Imported profiles start switched off.',
    ),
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

function topBar() {
  return h(
    'header',
    { class: 'topbar', dataset: { id: 'top' } },
    h('h1', null, 'LibreHeaders'),
    h('span', { id: 'summary', class: 'tag', role: 'status' }),
    h(
      'label',
      { class: 'power', title: 'Switches every profile off at once, and back on' },
      h('input', {
        type: 'checkbox',
        class: 'switch',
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
    isPopup &&
      h(
        'button',
        {
          type: 'button',
          id: 'open-tab',
          title: 'More room, import and export, and the passphrase',
          onclick: () => void chrome.runtime.openOptionsPage(),
        },
        'Open in a tab',
      ),
  );
}

/**
 * Says which control has the keyboard, so that it can have it again after
 * the page is rebuilt: the row or list entry it is in, and its place there.
 *
 * @returns {{ id: string, index: number } | null}
 */
function focusedControl() {
  const active = document.activeElement;
  const holder = /** @type {HTMLElement | null | undefined} */ (active?.closest('[data-id]'));
  const id = holder?.dataset.id;
  if (!active || !holder || !id) return null;
  return { id, index: [...holder.querySelectorAll('input, select, button')].indexOf(active) };
}

function render() {
  const focused = focusedControl();
  rowElements.clear();
  profileElements.clear();
  const profile = selectedProfile(state);
  state.selectedId = profile.id;

  app.replaceChildren(
    topBar(),
    banner(),
    h(
      'div',
      { class: 'layout' },
      sidebar(),
      h(
        'main',
        { class: 'detail' },
        detailHead(profile),
        h('p', { id: 'profile-status', class: 'hint', role: 'status' }),
        appliesBlock(profile),
        headerBlock(profile, 'requestHeaders', 'Request headers', 'Sent to the server.'),
        headerBlock(profile, 'responseHeaders', 'Response headers', 'Seen by the page.'),
      ),
    ),
    // What belongs to the whole extension rather than to one profile.
    ...(isPopup ? [] : [h('div', { class: 'extras' }, fileBlock(), passphraseSection())]),
  );

  if (focused) {
    const holder = app.querySelector(`[data-id="${focused.id}"]`);
    const again = holder?.querySelectorAll('input, select, button')[focused.index];
    /** @type {HTMLElement | undefined} */ (again)?.focus();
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
  // Imported profiles arrive switched off: headers from a file should not
  // start flowing until the user has looked at them.
  for (const profile of incoming) profile.enabled = false;
  state.profiles.push(...incoming);
  changed(true);
  const names = incoming.map((profile) => profile.name).join(', ');
  const count = plural(incoming.length, 'profile');
  setMessage(`Imported ${count}, switched off: ${names}. Look at them, then switch them on.`);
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
  view = loaded.view;
  if (loaded.view === 'open') {
    state = loaded.state;
    writtenJson = canonical(state);
    applyStatus = readStatus(stored.applyStatus);
    tabUrl = tab;
    render();
    return;
  }
  // Locked: this page forgets the profiles too.
  state = normalizeState(null);
  writtenJson = '';
  applyStatus = null;
  tabUrl = null;
  tryText = '';
  rowElements.clear();
  profileElements.clear();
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
