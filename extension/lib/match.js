// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Answers "would this profile apply to a request for this address?" for the
// editor: the "Test an address" box, and the mark on profiles that concern the
// tab the popup was opened over.
//
// The browser is what decides for real requests. This file follows the
// matching rules its declarativeNetRequest documentation gives for each kind
// of row, and says so when it cannot follow them (a regular expression in
// RE2 syntax that this page's own engine does not accept).
// No chrome.* APIs in here.

import { narrows } from './model.js';
import { normalizeDomain, usableFilters } from './rules.js';

/**
 * @typedef {import('./model.js').FilterRow} FilterRow
 * @typedef {import('./model.js').Profile} Profile
 */

/**
 * @typedef {object} Verdict
 * @property {boolean} applies
 * @property {'site' | 'everywhere' | 'excepted' | 'broken' | 'none' | 'unsure'} why
 *   "broken": a row that narrows the profile cannot be used, so it applies
 *   nowhere. "unsure": a regular expression could not be checked here, and
 *   nothing else matched.
 * @property {string | null} row  Id of the row behind the answer, if there is one.
 * @property {string[]} from  When not empty: the profile only applies to
 *   requests made by pages of these sites, which an address alone cannot tell.
 */

/**
 * Reads what someone typed as an address. "example.com/page" is taken as
 * https://example.com/page.
 *
 * @param {string} text
 * @returns {URL | null}  Null unless it is an http, https, ws or wss address.
 */
export function parseAddress(text) {
  const typed = text.trim();
  if (!typed || /\s/.test(typed)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
    return /^(https?|wss?):$/.test(url.protocol) && url.hostname ? url : null;
  } catch {
    return null;
  }
}

/**
 * The site to offer for an address: its host name without a leading "www.".
 * A domain row covers subdomains, so "example.com" also covers
 * "www.example.com".
 *
 * @param {URL} url
 * @returns {string}
 */
export function siteOf(url) {
  return url.hostname.replace(/^www\./, '');
}

/**
 * @param {URL} url
 * @param {string | null} domain  As normalizeDomain() gives it.
 * @returns {boolean}  True for the domain itself and for its subdomains.
 */
function within(url, domain) {
  return domain !== null && (url.hostname === domain || url.hostname.endsWith(`.${domain}`));
}

/**
 * Turns a URL pattern into a regular expression, following the browser's
 * documented syntax: "*" is any run of characters, "||" at the start is the
 * start of a domain or subdomain, "|" at either end is the start or end of
 * the address, and "^" is a separator: any character other than a letter, a
 * digit, "_", "-", "." or "%", or the end of the address.
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
export function patternToRegExp(pattern) {
  let rest = pattern;
  let source = '';
  if (rest.startsWith('||')) {
    source = '^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?';
    rest = rest.slice(2);
  } else if (rest.startsWith('|')) {
    source = '^';
    rest = rest.slice(1);
  }
  const anchoredEnd = rest.endsWith('|');
  if (anchoredEnd) rest = rest.slice(0, -1);
  for (const character of rest) {
    if (character === '*') source += '.*';
    else if (character === '^') source += '(?:[^A-Za-z0-9_.%-]|$)';
    else source += character.replace(/[\\$.|?+()[\]{}]/g, '\\$&');
  }
  return new RegExp(anchoredEnd ? `${source}$` : source, 'i');
}

/**
 * @param {FilterRow} row  A row that names a site, switched on and filled in.
 * @param {URL} url
 * @returns {boolean | null}  Null when this page cannot run the row's
 *   regular expression, so only the browser can tell.
 */
function siteMatches(row, url) {
  const value = row.value.trim();
  if (row.kind === 'domain') return within(url, normalizeDomain(value));
  // Requests carry no fragment.
  const address = url.href.split('#')[0];
  if (row.kind === 'url') return patternToRegExp(value).test(address);
  try {
    return new RegExp(value, 'i').test(address);
  } catch {
    return null;
  }
}

/**
 * Whether a profile covers a request for an address. It says nothing about
 * the profile being switched on or having any header to change.
 *
 * @param {Profile} profile
 * @param {URL} url
 * @param {ReadonlySet<string>} [broken]  Ids of rows the browser was not
 *   given because something is wrong with them. A site that only such a row
 *   names is not covered.
 * @returns {Verdict}
 */
export function profileApplies(profile, url, broken = new Set()) {
  const rows = usableFilters(profile);
  /** @type {string[]} */
  const from = [];
  /** @type {FilterRow | null} */
  let excepted = null;
  for (const row of rows.filter((item) => narrows(item.kind))) {
    const domain = normalizeDomain(row.value);
    if (!domain) return { applies: false, why: 'broken', row: row.id, from: [] };
    if (row.kind === 'from') from.push(domain);
    else if (within(url, domain)) excepted ??= row;
  }
  if (excepted) return { applies: false, why: 'excepted', row: excepted.id, from };
  if (profile.scope === 'all') return { applies: true, why: 'everywhere', row: null, from };

  let unsure = false;
  /** @type {FilterRow | null} */
  let leftOut = null;
  for (const row of rows.filter((item) => !narrows(item.kind))) {
    const matched = siteMatches(row, url);
    if (broken.has(row.id)) {
      if (matched) leftOut ??= row;
    } else if (matched) {
      return { applies: true, why: 'site', row: row.id, from };
    } else if (matched === null) {
      unsure = true;
    }
  }
  if (leftOut) return { applies: false, why: 'broken', row: leftOut.id, from };
  return { applies: false, why: unsure ? 'unsure' : 'none', row: null, from };
}

/**
 * Whether a profile has to do with the page in a tab: with requests for the
 * page's own address or, when the profile is limited to requests that certain
 * pages make, with the requests this page makes.
 *
 * @param {Profile} profile
 * @param {URL} page
 * @returns {boolean}
 */
export function concernsPage(profile, page) {
  const verdict = profileApplies(profile, page);
  if (verdict.why === 'broken') return false;
  if (verdict.from.length) return verdict.from.some((domain) => within(page, domain));
  return verdict.applies;
}
