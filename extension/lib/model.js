// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Data model and normalisation of untrusted input (storage, imported files).
// No chrome.* APIs in here.
//
// normalizeState() deliberately leaves header names, values and filter text
// exactly as typed: the editor saves while the user is still typing, and a
// round trip through storage must not change what is in the input boxes.
// Trimming and validation happen when rules are compiled (see rules.js).

/**
 * @typedef {'set' | 'append' | 'remove'} Op
 * @typedef {'domain' | 'url' | 'regex'} SiteKind
 * @typedef {'except' | 'from'} NarrowKind
 * @typedef {SiteKind | NarrowKind} FilterKind
 * @typedef {'requestHeaders' | 'responseHeaders'} HeaderSection
 * @typedef {HeaderSection | 'filters'} Section
 */

/**
 * One header change.
 *
 * @typedef {object} HeaderRow
 * @property {string} id
 * @property {boolean} enabled
 * @property {Op} op
 * @property {string} name
 * @property {string} value  Ignored when `op` is "remove".
 */

/**
 * One row of "Applies to". Three kinds name a site the profile is for: a
 * domain, a URL pattern or a regular expression. Two kinds narrow the
 * profile down: "except" takes a domain out, and "from" limits it to requests
 * that pages of a domain make.
 *
 * @typedef {object} FilterRow
 * @property {string} id
 * @property {boolean} enabled
 * @property {FilterKind} kind
 * @property {string} value
 */

/**
 * Where a profile applies: to the sites in its list, or to every request.
 *
 * @typedef {'sites' | 'all'} Scope
 */

/**
 * A set of header changes and the sites they are for. Profiles are
 * independent switches: any number of them can be on.
 *
 * @typedef {object} Profile
 * @property {string} id
 * @property {string} name
 * @property {string} color  "#rrggbb"
 * @property {boolean} enabled
 * @property {Scope} scope  "all" is a choice someone made, never a fallback.
 * @property {FilterRow[]} filters  The sites are alternatives and are used
 *   while `scope` is "sites"; with none that works, the profile applies
 *   nowhere. The rows that narrow are used with either scope.
 * @property {HeaderRow[]} requestHeaders
 * @property {HeaderRow[]} responseHeaders
 */

/**
 * What is kept under the `state` storage key.
 *
 * @typedef {object} State
 * @property {number} version
 * @property {boolean} paused  True switches every header change off.
 * @property {string} selectedId  The profile the editor shows. Says nothing
 *   about which profiles are on.
 * @property {Profile[]} profiles  Never empty. When two profiles change the
 *   same header of the same request, the one earlier in the list wins.
 */

export const STATE_VERSION = 2;
/** @type {readonly Op[]} */
export const OPS = ['set', 'append', 'remove'];
/** @type {readonly SiteKind[]} */
export const SITE_KINDS = ['domain', 'url', 'regex'];
/** @type {readonly NarrowKind[]} */
export const NARROW_KINDS = ['except', 'from'];
/** @type {readonly FilterKind[]} */
export const FILTER_KINDS = [...SITE_KINDS, ...NARROW_KINDS];
// Colours to tell profiles apart. None of them is the teal of the interface,
// which means "on", nor a red, which means a problem.
export const COLORS = ['#2f80ed', '#d97319', '#9b51e0', '#d6336c', '#b7850b', '#5b6c8a', '#8d6e63'];

export const MAX_NAME = 60;
export const MAX_HEADER_NAME = 256;
export const MAX_HEADER_VALUE = 16_000;
export const MAX_FILTER = 2000;
/** Largest file the editor will read when importing profiles. */
export const MAX_IMPORT_BYTES = 5_000_000;

// Ids become map keys and data attributes; they start with a letter or digit.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @template {string} T
 * @param {readonly T[]} list
 * @param {unknown} value
 * @returns {value is T}
 */
function oneOf(list, value) {
  return list.includes(/** @type {T} */ (value));
}

/**
 * A string of at most `max` characters; anything that is not text becomes ''.
 *
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function text(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * @param {unknown} value
 * @returns {unknown[]}
 */
function list(value) {
  return Array.isArray(value) ? value : [];
}

/** @returns {string} */
export function newId() {
  return 'h' + crypto.randomUUID().replaceAll('-', '').slice(0, 12);
}

/** @returns {HeaderRow} */
export function createHeader() {
  return { id: newId(), enabled: true, op: 'set', name: '', value: '' };
}

/**
 * @param {FilterKind} [kind]
 * @returns {FilterRow}
 */
export function createFilter(kind = 'domain') {
  return { id: newId(), enabled: true, kind, value: '' };
}

/**
 * @param {FilterKind} kind
 * @returns {kind is NarrowKind}
 */
export function narrows(kind) {
  return kind === 'except' || kind === 'from';
}

/**
 * A new profile is on but has no site, so it changes nothing until someone
 * says where it applies.
 *
 * @param {string} name
 * @param {string} color
 * @returns {Profile}
 */
export function createProfile(name, color) {
  return {
    id: newId(),
    name,
    color,
    enabled: true,
    scope: 'sites',
    filters: [],
    requestHeaders: [createHeader()],
    responseHeaders: [],
  };
}

/**
 * Keeps `candidate` when it is a well-formed id nobody uses yet; otherwise
 * hands out a fresh one. Either way the result is added to `taken`.
 *
 * @param {unknown} candidate
 * @param {Set<string>} taken
 * @returns {string}
 */
function uniqueId(candidate, taken) {
  let id = text(candidate, 40);
  if (!ID_PATTERN.test(id) || taken.has(id)) id = newId();
  taken.add(id);
  return id;
}

/**
 * @param {unknown} rows
 * @param {Set<string>} taken
 * @returns {HeaderRow[]}
 */
function normalizeHeaders(rows, taken) {
  /** @type {HeaderRow[]} */
  const out = [];
  for (const row of list(rows).slice(0, 500)) {
    if (!isObject(row)) continue;
    out.push({
      id: uniqueId(row.id, taken),
      enabled: row.enabled !== false,
      op: oneOf(OPS, row.op) ? row.op : 'set',
      name: text(row.name, MAX_HEADER_NAME),
      value: text(row.value, MAX_HEADER_VALUE),
    });
  }
  return out;
}

/**
 * @param {unknown} rows
 * @param {Set<string>} taken
 * @returns {FilterRow[]}
 */
function normalizeFilters(rows, taken) {
  /** @type {FilterRow[]} */
  const out = [];
  for (const row of list(rows).slice(0, 500)) {
    if (!isObject(row)) continue;
    out.push({
      id: uniqueId(row.id, taken),
      enabled: row.enabled !== false,
      kind: oneOf(FILTER_KINDS, row.kind) ? row.kind : 'domain',
      value: text(row.value, MAX_FILTER),
    });
  }
  return out;
}

/**
 * Cleans a list of profiles from an untrusted source.
 *
 * @param {unknown} profiles
 * @param {Set<string>} [taken]  Collects every id in use, so profiles imported
 *   into an existing state never clash with what is already there.
 * @returns {Profile[]}
 */
export function normalizeProfiles(profiles, taken = new Set()) {
  /** @type {Profile[]} */
  const out = [];
  for (const item of list(profiles).slice(0, 200)) {
    if (!isObject(item)) continue;
    const color = item.color;
    out.push({
      id: uniqueId(item.id, taken),
      name: text(item.name, MAX_NAME) || 'Unnamed',
      color:
        typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)
          ? color.toLowerCase()
          : COLORS[0],
      enabled: item.enabled !== false,
      // Only the exact word widens a profile to every site.
      scope: item.scope === 'all' ? 'all' : 'sites',
      filters: normalizeFilters(item.filters, taken),
      requestHeaders: normalizeHeaders(item.requestHeaders, taken),
      responseHeaders: normalizeHeaders(item.responseHeaders, taken),
    });
  }
  return out;
}

/**
 * Always returns a usable state: at least one profile and a valid selected one.
 *
 * @param {unknown} raw
 * @returns {State}
 */
export function normalizeState(raw) {
  const source = isObject(raw) ? raw : {};
  const profiles = normalizeProfiles(source.profiles);
  if (!profiles.length) profiles.push(createProfile('Profile 1', COLORS[0]));
  const wanted = source.selectedId;
  const selected = profiles.find((profile) => profile.id === wanted) ?? profiles[0];
  return {
    version: STATE_VERSION,
    paused: source.paused === true,
    selectedId: selected.id,
    profiles,
  };
}

/**
 * The profile the editor shows.
 *
 * @param {State} state
 * @returns {Profile}
 */
export function selectedProfile(state) {
  return state.profiles.find((profile) => profile.id === state.selectedId) ?? state.profiles[0];
}

/**
 * Every id used by a list of profiles and their rows.
 *
 * @param {readonly Profile[]} profiles
 * @returns {string[]}
 */
export function collectIds(profiles) {
  const ids = [];
  for (const profile of profiles) {
    ids.push(profile.id);
    for (const row of profile.requestHeaders) ids.push(row.id);
    for (const row of profile.responseHeaders) ids.push(row.id);
    for (const row of profile.filters) ids.push(row.id);
  }
  return ids;
}
