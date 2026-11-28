// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Compiles the active profile into declarativeNetRequest rules. The editor
// calls the same function to show per-row problems, so what the UI flags is
// exactly what the service worker leaves out.
//
// The browser applies the rules itself: this extension never sees a request,
// a response or a header value that it did not write.

import { activeProfile } from './model.js';

/**
 * @typedef {import('./model.js').State} State
 * @typedef {import('./model.js').Profile} Profile
 * @typedef {import('./model.js').HeaderRow} HeaderRow
 * @typedef {import('./model.js').FilterRow} FilterRow
 * @typedef {import('./model.js').Section} Section
 * @typedef {import('./model.js').HeaderSection} HeaderSection
 */

/**
 * One header operation of a declarativeNetRequest "modifyHeaders" action.
 *
 * @typedef {object} HeaderChange
 * @property {string} header
 * @property {'set' | 'append' | 'remove'} operation
 * @property {string} [value]
 */

/**
 * Which requests a rule applies to. Exactly one of the three filters is set,
 * or none for "every request".
 *
 * @typedef {object} Condition
 * @property {readonly string[]} resourceTypes
 * @property {string[]} [requestDomains]
 * @property {string} [urlFilter]
 * @property {string} [regexFilter]
 */

/**
 * A declarativeNetRequest rule, as this extension writes it.
 *
 * @typedef {object} HeaderRule
 * @property {number} id
 * @property {number} priority
 * @property {{ type: 'modifyHeaders', requestHeaders?: HeaderChange[], responseHeaders?: HeaderChange[] }} action
 * @property {Condition} condition
 */

/**
 * A row that is left out, and why.
 *
 * @typedef {object} Problem
 * @property {Section} section
 * @property {string} id  The row's id.
 * @property {string} message
 */

/**
 * chrome.declarativeNetRequest.isRegexSupported, or a stand-in for it.
 *
 * @typedef {(options: { regex: string }) => Promise<{ isSupported: boolean, reason?: string }>} RegexCheck
 */

// Without an explicit list a rule skips main_frame, i.e. page navigations.
export const RESOURCE_TYPES = Object.freeze([
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other',
]);

// Chrome refuses "append" on request headers outside this list.
export const APPENDABLE_REQUEST_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'access-control-request-headers',
  'cache-control',
  'connection',
  'content-language',
  'cookie',
  'forwarded',
  'if-match',
  'if-none-match',
  'keep-alive',
  'range',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
  'want-digest',
  'x-forwarded-for',
]);

// RFC 9110 "token": the characters a header name may be made of.
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
// Request headers that usually carry a credential.
const SENSITIVE_NAME = /^(authorization|proxy-authorization|cookie)$|token|secret|api-?key|passw/i;

/**
 * "https://Example.com/path" or "*.example.com" -> "example.com".
 *
 * @param {string} value
 * @returns {string | null}  Null when no domain can be made of it.
 */
export function normalizeDomain(value) {
  const bare = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^\*?\./, '')
    .split(/[/?#]/)[0];
  if (!bare || /[\s*@]/.test(bare)) return null;
  try {
    // The URL parser gives us Punycode for international names.
    const { hostname } = new URL(`http://${bare}`);
    return hostname && /^[a-z0-9._[\]:-]+$/.test(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

/**
 * @param {FilterRow[]} filters
 * @returns {FilterRow[]}  The filters that actually restrict the profile.
 */
function activeFilters(filters) {
  return filters.filter((filter) => filter.enabled && filter.value.trim());
}

/**
 * Names of request headers that look like credentials and are sent to every
 * site because the profile has no URL filter. Used for a warning in the
 * editor; nothing is blocked.
 *
 * @param {Profile} profile
 * @returns {string[]}
 */
export function unfilteredSecrets(profile) {
  if (activeFilters(profile.filters).length) return [];
  const names = [];
  for (const row of profile.requestHeaders) {
    const name = row.name.trim();
    if (row.enabled && row.op !== 'remove' && SENSITIVE_NAME.test(name)) names.push(name);
  }
  return [...new Set(names)];
}

/**
 * @param {HeaderRow[]} rows
 * @param {HeaderSection} section
 * @param {Problem[]} problems  Rows that cannot be applied are reported here.
 * @returns {HeaderChange[]}
 */
function collectHeaders(rows, section, problems) {
  /** @type {HeaderChange[]} */
  const out = [];
  for (const row of rows) {
    if (!row.enabled) continue;
    const name = row.name.trim();
    const value = row.value.trim();
    if (!name && !value) continue; // a row nobody has filled in yet
    /** @param {string} message */
    const fail = (message) => {
      problems.push({ section, id: row.id, message });
    };

    if (!name) {
      fail('Enter a header name.');
    } else if (!HEADER_NAME.test(name)) {
      fail(
        "Header names can only use letters, digits and these symbols: ! # $ % & ' * + - . ^ _ ` | ~",
      );
    } else if (row.op === 'remove') {
      out.push({ header: name, operation: 'remove' });
    } else if (/[\r\n\0]/.test(value)) {
      fail('Header values cannot contain line breaks.');
    } else if (
      row.op === 'append' &&
      section === 'requestHeaders' &&
      !APPENDABLE_REQUEST_HEADERS.has(name.toLowerCase())
    ) {
      fail(
        'The browser only appends to standard list headers such as Accept, Cookie or User-Agent. Use Set for this one.',
      );
    } else {
      out.push({ header: name, operation: row.op, value });
    }
  }
  return out;
}

/**
 * One rule condition per URL filter (they are alternatives). An empty list
 * means "nothing may match": a profile whose filters are all broken must not
 * fall back to every URL, or a header meant for one site would leak to all.
 *
 * @param {FilterRow[]} filters
 * @param {RegexCheck} isRegexSupported
 * @param {Problem[]} problems
 * @returns {Promise<Condition[]>}
 */
async function collectConditions(filters, isRegexSupported, problems) {
  const active = activeFilters(filters);
  if (!active.length) return [{ resourceTypes: RESOURCE_TYPES }];

  /** @type {string[]} */
  const domains = [];
  /** @type {Condition[]} */
  const conditions = [];
  for (const filter of active) {
    const value = filter.value.trim();
    /** @param {string} message */
    const fail = (message) => {
      problems.push({ section: 'filters', id: filter.id, message });
    };

    if (filter.kind === 'domain') {
      const domain = normalizeDomain(value);
      if (domain) domains.push(domain);
      else fail('Enter a domain such as example.com.');
    } else if (!PRINTABLE_ASCII.test(value)) {
      fail('Use plain ASCII without spaces (percent-encode other characters).');
    } else if (filter.kind === 'url') {
      if (value.startsWith('||*')) fail('A pattern cannot start with ||*.');
      else conditions.push({ urlFilter: value, resourceTypes: RESOURCE_TYPES });
    } else {
      const verdict = await isRegexSupported({ regex: value });
      if (verdict.isSupported) {
        conditions.push({ regexFilter: value, resourceTypes: RESOURCE_TYPES });
      } else if (verdict.reason === 'memoryLimitExceeded') {
        fail('This expression is too complex for the browser.');
      } else {
        fail('This is not a valid RE2 regular expression.');
      }
    }
  }
  if (domains.length) {
    conditions.unshift({ requestDomains: [...new Set(domains)], resourceTypes: RESOURCE_TYPES });
  }
  return conditions;
}

/**
 * @param {State} state  Normalised state.
 * @param {RegexCheck} isRegexSupported
 * @returns {Promise<{ rules: HeaderRule[], problems: Problem[], applied: number }>}
 *   The rules to install, the rows that were left out and why, and how many
 *   header changes are live (for the badge).
 */
export async function compileRules(state, isRegexSupported) {
  /** @type {Problem[]} */
  const problems = [];
  const profile = activeProfile(state);
  const requestHeaders = collectHeaders(profile.requestHeaders, 'requestHeaders', problems);
  const responseHeaders = collectHeaders(profile.responseHeaders, 'responseHeaders', problems);
  const conditions = await collectConditions(profile.filters, isRegexSupported, problems);

  const changes = requestHeaders.length + responseHeaders.length;
  if (state.paused || !changes || !conditions.length) return { rules: [], problems, applied: 0 };

  /** @type {HeaderRule['action']} */
  const action = { type: 'modifyHeaders' };
  if (requestHeaders.length) action.requestHeaders = requestHeaders;
  if (responseHeaders.length) action.responseHeaders = responseHeaders;
  const rules = conditions.map((condition, index) => ({
    id: index + 1,
    priority: 1,
    action,
    condition,
  }));
  return { rules, problems, applied: changes };
}
