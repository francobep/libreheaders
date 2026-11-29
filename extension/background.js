// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Service worker. Whenever the editor changes the profiles in memory it
//
//   1. writes them to disk, encrypted (it is the only writer of the vault);
//   2. hands the browser the header rules of the profiles that are on, as
//      session rules of declarativeNetRequest, which the browser keeps in
//      memory only.
//
// While the profiles are locked (after every browser start, until the
// passphrase is entered) it makes sure no rule is installed and nothing is
// left in memory.
//
// It can connect to nothing (the content security policy allows no
// connections) and registers no request listener: the rules are handed to
// the browser, which applies them on its own.

import { compileRules } from './lib/rules.js';
import { hasVault, persist, readSession } from './lib/store.js';

/** @typedef {import('./lib/model.js').State} State */

// Run one apply at a time; a burst of edits collapses into one more run.
/** @type {Promise<void> | null} */
let running = null;
let again = false;

/** @returns {Promise<void>} */
function scheduleApply() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      try {
        await apply();
      } catch (error) {
        console.error('[libreheaders]', error);
      }
    } while (again);
    running = null;
  })();
  return running;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function apply() {
  const { unlocked, state, lock, leftovers } = await readSession();
  if (unlocked && state) {
    let saveError = '';
    try {
      await persist(unlocked, state);
    } catch (error) {
      saveError = errorMessage(error);
    }
    if (!lock) {
      await install(state, saveError);
      return;
    }
  }
  // Locked, being locked, or never set up: no rule stays installed and
  // nothing stays in memory.
  await replaceRules([]);
  if (lock || leftovers) {
    await chrome.storage.session.remove(['unlocked', 'state', 'lock', 'applyStatus']);
  }
  const locked = await hasVault();
  await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
  await chrome.action.setBadgeText({ text: locked ? 'lock' : '' });
  await chrome.action.setTitle({
    title: locked
      ? 'LibreHeaders: locked. Click to enter your passphrase.'
      : 'LibreHeaders: click to choose a passphrase.',
  });
}

/**
 * Replaces every installed rule with `addRules`. Session rules live in the
 * browser's memory and are gone when it closes; nothing here is written to disk.
 *
 * @param {chrome.declarativeNetRequest.Rule[]} addRules
 */
async function replaceRules(addRules) {
  const installed = await chrome.declarativeNetRequest.getSessionRules();
  const removeRuleIds = installed.map((rule) => rule.id);
  if (!removeRuleIds.length && !addRules.length) return;
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules });
}

/**
 * @param {State} state
 * @param {string} saveError  Why the profiles could not be written to disk, or ''.
 */
async function install(state, saveError) {
  const compiled = await compileRules(state, (options) =>
    chrome.declarativeNetRequest.isRegexSupported(options),
  );
  // The one place where our own rule objects are handed to the browser.
  const rules = /** @type {chrome.declarativeNetRequest.Rule[]} */ (
    /** @type {unknown} */ (compiled.rules)
  );

  let status = { ok: true, error: '', rules: rules.length, saveError, at: Date.now() };
  try {
    await replaceRules(rules);
  } catch (error) {
    // The browser rejected the set as a whole. Remove the old rules too:
    // stale headers that the editor no longer shows are worse than none.
    await replaceRules([]);
    status = { ok: false, error: errorMessage(error), rules: 0, saveError, at: Date.now() };
  }
  await chrome.storage.session.set({ applyStatus: status });
  const live = compiled.outcomes.filter((outcome) => outcome.live).length;
  await paintBadge(state.paused, status.ok ? compiled.applied : 0, status.ok ? live : 0);
}

/**
 * @param {boolean} paused
 * @param {number} applied  How many header changes are live.
 * @param {number} profiles  How many profiles they come from.
 */
async function paintBadge(paused, applied, profiles) {
  if (paused) {
    await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
    await chrome.action.setBadgeText({ text: 'off' });
    await chrome.action.setTitle({ title: 'LibreHeaders: paused' });
    return;
  }
  await chrome.action.setBadgeBackgroundColor({ color: '#0b8576' });
  await chrome.action.setBadgeText({ text: applied ? String(applied) : '' });
  const changes = applied === 1 ? '1 header' : `${applied} headers`;
  const from = profiles === 1 ? '1 profile' : `${profiles} profiles`;
  await chrome.action.setTitle({
    title: applied
      ? `LibreHeaders: changing ${changes} · ${from} on`
      : 'LibreHeaders: no headers are being changed',
  });
}

// Listeners are registered synchronously so that events can wake the worker.
chrome.runtime.onInstalled.addListener(() => {
  void scheduleApply();
});
chrome.runtime.onStartup.addListener(() => {
  void scheduleApply();
});
chrome.storage.onChanged.addListener((changes, area) => {
  const edited = area === 'session' && (changes.state || changes.unlocked || changes.lock);
  // Our own writes of the vault need no reaction; its removal does.
  const erased = area === 'local' && changes.vault && changes.vault.newValue === undefined;
  if (edited || erased) void scheduleApply();
});
