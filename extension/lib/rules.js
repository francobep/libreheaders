// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Compiles the profiles that are switched on into declarativeNetRequest rules.
// The editor calls the same function to show per-row problems, so what the UI
// flags is exactly what the service worker leaves out.
//
// The browser applies the rules itself: this extension never sees a request,
// a response or a header value that it did not write.

import { narrows } from './model.js';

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
 * Which requests a rule applies to. At most one of the first three is set;
 * with none of them the rule is for every site. The last two narrow it.
 *
 * @typedef {object} Condition
 * @property {readonly string[]} resourceTypes
 * @property {string[]} [requestDomains]
 * @property {string} [urlFilter]
 * @property {string} [regexFilter]
 * @property {string[]} [excludedRequestDomains]  Sites that are left out.
 * @property {string[]} [initiatorDomains]  Only requests made by pages of these sites.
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
 * @property {string} profileId
 * @property {Section} section
 * @property {string} id  The row's id.
 * @property {string} message
 */

/**
 * What one profile comes to.
 *
 * @typedef {object} Outcome
 * @property {string} id  The profile's id.
 * @property {number} changes  Header changes that can be applied.
 * @property {number} places  Conditions it applies under: one per usable site
 *   row (all domains count as one), one for "every site", none for nowhere.
 * @property {number} sites  The site rows that work, each counted once.
 * @property {boolean} live  Its rules are installed.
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
// Headers that usually carry a credential. One list decides both what the
// editor hides while nobody is typing in it and what it warns about when a
// profile sends it to every site.
const CREDENTIAL_NAME = /^(cookie|set-cookie)$|auth|token|key|secret|passw/i;

/**
 * @param {string} name  A header name, as typed.
 * @returns {boolean}  True when its value is probably a credential, which
 *   the editor then hides while nobody is typing in it.
 */
export function looksLikeCredential(name) {
  return CREDENTIAL_NAME.test(name.trim());
}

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
 * @param {Profile} profile
 * @returns {FilterRow[]}  The rows of "Applies to" that are switched on and
 *   filled in, and that count under the profile's scope: a profile for every
 *   site ignores its list of sites.
 */
export function usableFilters(profile) {
  return profile.filters.filter(
    (row) => row.enabled && row.value.trim() && (profile.scope === 'sites' || narrows(row.kind)),
  );
}

/**
 * @param {Profile} profile
 * @returns {FilterRow[]}  The usable rows that name a site the profile is for.
 */
export function siteRows(profile) {
  return usableFilters(profile).filter((row) => !narrows(row.kind));
}

/**
 * Names of request headers that look like credentials and are sent to every
 * site because the profile is set to apply everywhere. Used for a warning in
 * the editor; nothing is blocked.
 *
 * @param {Profile} profile
 * @returns {string[]}
 */
export function unfilteredSecrets(profile) {
  if (profile.scope !== 'all') return [];
  const names = [];
  for (const row of profile.requestHeaders) {
    const name = row.name.trim();
    if (row.enabled && row.op !== 'remove' && CREDENTIAL_NAME.test(name)) names.push(name);
  }
  return [...new Set(names)];
}

/**
 * @param {Profile} profile
 * @param {HeaderSection} section
 * @param {Problem[]} problems  Rows that cannot be applied are reported here.
 * @returns {HeaderChange[]}
 */
function collectHeaders(profile, section, problems) {
  /** @type {HeaderChange[]} */
  const out = [];
  for (const row of profile[section]) {
    if (!row.enabled) continue;
    const name = row.name.trim();
    const value = row.value.trim();
    if (!name && !value) continue; // a row nobody has filled in yet
    /** @param {string} message */
    const fail = (message) => {
      problems.push({ profileId: profile.id, section, id: row.id, message });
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
 * One rule condition per site row (they are alternatives). An empty list
 * means "nothing may match". That is what a profile gets while it has no
 * site, or only broken ones: it never falls back to every URL, or a header
 * meant for one site would leak to all. Only a profile that was set to
 * "every site" on purpose gets the condition that matches everything.
 *
 * The rows that narrow a profile ("except", "from") are added to each
 * condition. If one of them cannot be used the profile applies nowhere, for
 * the same reason: it must never end up wider than what was asked for.
 *
 * @param {Profile} profile
 * @param {RegexCheck} isRegexSupported
 * @param {Problem[]} problems
 * @returns {Promise<{ conditions: Condition[], sites: number }>}  `sites` is how
 *   many site rows are behind the conditions.
 */
async function collectConditions(profile, isRegexSupported, problems) {
  /** @type {string[]} */
  const domains = [];
  /** @type {string[]} */
  const excepted = [];
  /** @type {string[]} */
  const from = [];
  /** @type {Condition[]} */
  const conditions = [];
  let brokenNarrowing = false;

  for (const filter of usableFilters(profile)) {
    const value = filter.value.trim();
    /** @param {string} message */
    const fail = (message) => {
      problems.push({ profileId: profile.id, section: 'filters', id: filter.id, message });
    };

    if (filter.kind === 'domain' || narrows(filter.kind)) {
      const domain = normalizeDomain(value);
      if (!domain) {
        fail('Enter a domain such as example.com.');
        if (narrows(filter.kind)) brokenNarrowing = true;
      } else if (filter.kind === 'except') {
        excepted.push(domain);
      } else if (filter.kind === 'from') {
        from.push(domain);
      } else {
        domains.push(domain);
      }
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
  if (brokenNarrowing) return { conditions: [], sites: 0 };
  const sites = conditions.length + new Set(domains).size;
  if (domains.length) {
    conditions.unshift({ requestDomains: [...new Set(domains)], resourceTypes: RESOURCE_TYPES });
  }
  if (profile.scope === 'all') conditions.push({ resourceTypes: RESOURCE_TYPES });

  /** @type {Partial<Condition>} */
  const narrowing = {};
  if (excepted.length) narrowing.excludedRequestDomains = [...new Set(excepted)];
  if (from.length) narrowing.initiatorDomains = [...new Set(from)];
  return { conditions: conditions.map((condition) => ({ ...condition, ...narrowing })), sites };
}

/**
 * @param {State} state  Normalised state.
 * @param {RegexCheck} isRegexSupported
 * @returns {Promise<{ rules: HeaderRule[], problems: Problem[], outcomes: Outcome[], applied: number }>}
 *   The rules to install, the rows that were left out and why, what each
 *   profile comes to, and how many header changes are live (for the badge).
 */
export async function compileRules(state, isRegexSupported) {
  /** @type {HeaderRule[]} */
  const rules = [];
  /** @type {Problem[]} */
  const problems = [];
  /** @type {Outcome[]} */
  const outcomes = [];
  let applied = 0;

  for (const [index, profile] of state.profiles.entries()) {
    const requestHeaders = collectHeaders(profile, 'requestHeaders', problems);
    const responseHeaders = collectHeaders(profile, 'responseHeaders', problems);
    const { conditions, sites } = await collectConditions(profile, isRegexSupported, problems);
    const changes = requestHeaders.length + responseHeaders.length;
    const live = !state.paused && profile.enabled && changes > 0 && conditions.length > 0;
    outcomes.push({ id: profile.id, changes, places: conditions.length, sites, live });
    if (!live) continue;

    /** @type {HeaderRule['action']} */
    const action = { type: 'modifyHeaders' };
    if (requestHeaders.length) action.requestHeaders = requestHeaders;
    if (responseHeaders.length) action.responseHeaders = responseHeaders;
    // When two rules change the same header of one request, the browser lets
    // the rule with the higher priority decide. Earlier profiles get the
    // higher numbers, so the order of the list is the order of precedence.
    const priority = state.profiles.length - index;
    for (const condition of conditions) {
      rules.push({ id: rules.length + 1, priority, action, condition });
    }
    applied += changes;
  }
  return { rules, problems, outcomes, applied };
}

/**
 * Another profile that changes the same header as a row of this one.
 *
 * @typedef {object} Clash
 * @property {string} other  The other profile's name.
 * @property {'set' | 'append' | 'remove'} op  What the other profile does with the header.
 * @property {boolean} wins  True when the other profile is higher in the list,
 *   so its change is the one that counts where both apply.
 */

/**
 * @param {HeaderRow} row
 * @param {ReadonlySet<string>} broken  Ids of the rows that are not applied.
 * @returns {string}  The header a row changes, in lower case; '' for a row
 *   that is off or cannot be applied.
 */
function headerOf(row, broken) {
  const name = row.name.trim();
  const counts = row.enabled && !broken.has(row.id) && HEADER_NAME.test(name);
  return counts ? name.toLowerCase() : '';
}

/**
 * @param {Profile} profile
 * @returns {string[] | null}  The domains a profile is for, when it names
 *   domains and nothing else; null when it is for every site or uses a URL
 *   pattern or a regular expression, whose reach is not known here.
 */
function plainDomains(profile) {
  if (profile.scope === 'all') return null;
  const rows = siteRows(profile);
  if (rows.some((row) => row.kind !== 'domain')) return null;
  /** @type {string[]} */
  const domains = [];
  for (const row of rows) {
    const domain = normalizeDomain(row.value);
    if (domain) domains.push(domain);
  }
  return domains;
}

/**
 * Whether two profiles can cover the same request. It says no only when it
 * is sure: both name plain domains, and none of one is the same as, or
 * under, one of the other.
 *
 * @param {Profile} one
 * @param {Profile} two
 * @returns {boolean}
 */
function mayOverlap(one, two) {
  const first = plainDomains(one);
  const second = plainDomains(two);
  if (!first || !second) return true;
  /** @type {(a: string, b: string) => boolean} */
  const under = (a, b) => a === b || a.endsWith(`.${b}`);
  return first.some((a) => second.some((b) => under(a, b) || under(b, a)));
}

/**
 * Whether the browser drops `lower` because a rule of higher priority already
 * did `upper` to the same header. Something can still be appended after a
 * header was set or appended to; everything else is left out.
 *
 * @param {'set' | 'append' | 'remove'} upper
 * @param {'set' | 'append' | 'remove'} lower
 * @returns {boolean}
 */
function overrides(upper, lower) {
  return !(lower === 'append' && upper !== 'remove');
}

/**
 * The rows of a profile that another profile changes too, so that only one
 * of the two changes counts for a request both profiles cover. Both profiles
 * have to be switched on and applied somewhere, and both rows have to be
 * rows the browser was given. Two profiles that name different domains
 * never meet; beyond that it cannot tell whether their sites overlap.
 *
 * @param {State} state
 * @param {Profile} profile
 * @param {readonly Outcome[]} outcomes  What compileRules() said of this state.
 * @param {ReadonlySet<string>} broken  Ids of the rows it left out.
 * @returns {Map<string, Clash>}  By row id. When a row loses to one profile
 *   and wins over another, the one it loses to is given.
 */
export function clashes(state, profile, outcomes, broken) {
  /** @type {Map<string, Clash>} */
  const found = new Map();
  const index = state.profiles.indexOf(profile);
  const applied = new Set(outcomes.filter((item) => item.places > 0).map((item) => item.id));
  if (!profile.enabled || index < 0 || !applied.has(profile.id)) return found;

  for (const [at, other] of state.profiles.entries()) {
    if (other === profile || !other.enabled || !applied.has(other.id)) continue;
    if (!mayOverlap(profile, other)) continue;
    for (const section of /** @type {const} */ (['requestHeaders', 'responseHeaders'])) {
      for (const row of profile[section]) {
        const header = headerOf(row, broken);
        const twin = header && other[section].find((item) => headerOf(item, broken) === header);
        if (!twin) continue;
        const wins = at < index;
        const dropped = wins ? overrides(twin.op, row.op) : overrides(row.op, twin.op);
        const known = found.get(row.id);
        // Profiles are visited from the top, so the first one found on each side is the nearest.
        if (dropped && (!known || (wins && !known.wins))) {
          found.set(row.id, { other: other.name, op: twin.op, wins });
        }
      }
    }
  }
  return found;
}
