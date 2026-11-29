// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// The words of the editor: the labels of its lists, and the sentences that
// say what a profile is doing, why a row is overruled, and what "Test an
// address" answers. They are kept apart from the page so that one term is
// used for one thing, and so that each sentence can be read next to the
// others. Nothing here touches the page or storage.

import { concernsPage, parseAddress, profileApplies, siteOf } from '../lib/match.js';
import { unfilteredSecrets } from '../lib/rules.js';

/**
 * @typedef {import('../lib/model.js').FilterKind} FilterKind
 * @typedef {import('../lib/model.js').HeaderSection} HeaderSection
 * @typedef {import('../lib/model.js').Op} Op
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Section} Section
 * @typedef {import('../lib/model.js').State} State
 * @typedef {import('../lib/match.js').Verdict} Verdict
 * @typedef {import('../lib/rules.js').Clash} Clash
 * @typedef {import('../lib/rules.js').Outcome} Outcome
 * @typedef {{ text: string, row: string | null, verdict: 'yes' | 'no' | 'held' | '' }} Answer
 */

/** @type {Readonly<Record<Op, string>>} */
export const OP_LABELS = { set: 'Set', append: 'Append', remove: 'Remove' };
/** @type {Readonly<Record<Op, string>>} */
export const OP_DONE = { set: 'set', append: 'changed', remove: 'removed' };
/** @type {Readonly<Record<FilterKind, string>>} */
export const KIND_LABELS = {
  domain: 'Domain',
  url: 'URL pattern',
  regex: 'Regex',
  except: 'Except domain',
  from: 'Only from pages of',
};
/** @type {Readonly<Record<FilterKind, string>>} */
export const KIND_PLACEHOLDERS = {
  domain: 'example.com',
  url: '||api.example.com/v2/*',
  regex: '^https://(api|auth)\\.example\\.com/',
  except: 'static.example.com',
  from: 'app.example.com',
};
/**
 * One line about the kind of the row that has the keyboard.
 *
 * @type {Readonly<Record<FilterKind, string>>}
 */
export const KIND_HINTS = {
  domain: 'Domain: the site and everything under it. example.com also covers api.example.com.',
  url: 'URL pattern: * is anything, || starts a domain, ^ ends a name, | is the start or the end.',
  regex: 'Regex: a regular expression, tried on the whole address.',
  except: 'Except domain: leaves this site out, with everything under it.',
  from: 'Only from pages of: only requests made by pages of this site, not addresses you open.',
};
/** @type {Readonly<Record<Section, string>>} */
export const ROW_WORDS = {
  filters: 'Site row',
  requestHeaders: 'Request header',
  responseHeaders: 'Response header',
};
/**
 * Suggestions for the header name boxes: the names people change most often.
 *
 * @type {Readonly<Record<HeaderSection, readonly string[]>>}
 */
export const NAME_SUGGESTIONS = {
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

/**
 * What keeps every profile from being applied, if anything: the switch at the
 * top, or the browser having refused the whole set of rules.
 *
 * @typedef {'' | 'paused' | 'refused'} Stopped
 */

/**
 * @param {number} count
 * @param {string} noun
 * @returns {string}  "1 site", "3 sites".
 */
export function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * One line under the profile's name that says what it is doing right now.
 *
 * @param {Profile} profile
 * @param {Outcome | undefined} outcome
 * @param {boolean} flagged  One of its "Applies to" rows has a problem.
 * @param {Stopped} stopped  What keeps every profile from being applied.
 */
export function statusText(profile, outcome, flagged, stopped) {
  if (!outcome) return '';
  if (!profile.enabled) return 'Off: this profile changes nothing.';
  if (!outcome.places) {
    return flagged
      ? 'Not applied anywhere: fix the problem shown under a row first.'
      : 'Not applied anywhere yet: it has no site.';
  }
  if (!outcome.changes) return 'On, but it has no header to change yet.';
  const where = profile.scope === 'all' ? 'every site' : plural(outcome.sites, 'site');
  const what = plural(outcome.changes, 'header');
  if (stopped === 'refused') return 'Not applied: the browser refused the rules, as said above.';
  if (stopped === 'paused') return `Paused: would change ${what} on ${where}.`;
  return `On: changes ${what} on ${where}.`;
}

/**
 * A warning for credentials that go to every site, or '' when there is
 * nothing to warn about.
 *
 * @param {Profile} profile
 */
export function secretWarning(profile) {
  const names = unfilteredSecrets(profile);
  if (!names.length) return '';
  const list = names.map((name) => `"${name}"`).join(', ');
  const verb = names.length === 1 ? 'is' : 'are';
  return `${list} ${verb} sent to every site you visit. Choose "Only these sites" to limit it.`;
}

/**
 * What a row is told about another profile that changes the same header.
 *
 * @param {Clash | undefined} clash
 */
export function clashText(clash) {
  if (!clash) return '';
  const also = `Also ${OP_DONE[clash.op]} by "${clash.other}"`;
  return clash.wins
    ? `${also}, which is higher in the list and wins where both apply.`
    : `${also}, which is lower in the list: this profile wins where both apply.`;
}

/**
 * The answer for an address the profile covers. It is "yes" only when
 * headers really are changed there.
 *
 * @param {Profile} profile
 * @param {Outcome | undefined} outcome
 * @param {string} match  Why it is covered, as the middle of a sentence.
 * @param {string} who  How the rest of that sentence refers to the profile.
 * @param {Verdict} result
 * @param {Stopped} stopped
 * @returns {Answer}
 */
function coveredAnswer(profile, outcome, match, who, result, stopped) {
  let held = '';
  if (!profile.enabled) held = `but ${who} is off, so nothing is changed`;
  else if (stopped === 'paused') held = 'but everything is paused, so nothing is changed';
  else if (stopped === 'refused') held = 'but the browser refused the rules, so nothing is changed';
  else if (!outcome?.changes) held = `but ${who} has no header to change yet`;
  if (held) {
    const sentence = match[0].toUpperCase() + match.slice(1);
    return { text: `${sentence}, ${held}.`, row: result.row, verdict: 'held' };
  }
  // An address cannot tell which page asks for it.
  const from = result.from.length ? ` Only when a page of ${result.from.join(' or ')} asks.` : '';
  return { text: `Yes: ${match}.${from}`, row: result.row, verdict: 'yes' };
}

/**
 * The answer of "Test an address" for the selected profile.
 *
 * @param {Profile} profile
 * @param {Outcome | undefined} outcome
 * @param {string} typed  The address, as it was typed.
 * @param {Stopped} stopped
 * @param {ReadonlySet<string>} broken  Ids of the rows that are not applied.
 * @returns {Answer}
 */
export function tryAddress(profile, outcome, typed, stopped, broken) {
  if (!typed.trim()) return { text: '', row: null, verdict: '' };
  const url = parseAddress(typed);
  if (!url) {
    return { text: 'Enter an address such as https://example.com/page.', row: null, verdict: '' };
  }
  const result = profileApplies(profile, url, broken);
  const row = profile.filters.find((item) => item.id === result.row);
  const named = row ? `"${row.value.trim()}"` : '';
  switch (result.why) {
    case 'site': {
      const kind = row ? KIND_LABELS[row.kind].toLowerCase() : 'site';
      const match = `the ${kind} ${named} matches`;
      return coveredAnswer(profile, outcome, match, 'this profile', result, stopped);
    }
    case 'everywhere': {
      const match = 'this profile is for every site';
      return coveredAnswer(profile, outcome, match, 'it', result, stopped);
    }
    case 'excepted':
      return { text: `No: ${named} is left out.`, row: result.row, verdict: 'no' };
    case 'broken': {
      const text = 'No: fix the row that shows a problem first.';
      return { text, row: result.row, verdict: 'no' };
    }
    case 'unsure': {
      const text = 'Cannot tell here: a regular expression uses syntax only the browser can check.';
      return { text, row: null, verdict: '' };
    }
    default:
      return { text: 'No: none of these sites match that address.', row: null, verdict: 'no' };
  }
}

/**
 * The line at the top of the popup about the tab it is over.
 *
 * @param {State} state
 * @param {readonly Outcome[]} outcomes  What compileRules() said of that state.
 * @param {URL} address  The address of the tab.
 * @returns {string}
 */
export function tabLineText(state, outcomes, address) {
  const here = state.profiles.filter((profile) => {
    const outcome = outcomes.find((item) => item.id === profile.id);
    return outcome?.live === true && concernsPage(profile, address);
  }).length;
  let what = 'no profile changes headers here';
  if (state.paused) what = 'paused';
  else if (here === 1) what = '1 profile changes headers here';
  else if (here > 1) what = `${here} profiles change headers here`;
  return `This tab: ${siteOf(address)} · ${what}`;
}
