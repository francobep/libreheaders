// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Service worker: keeps the browser's dynamic declarativeNetRequest rules in
// step with the stored state. Dynamic rules persist across restarts, so the
// worker only has to run when something changes.
//
// It has no network access (the content security policy allows none) and
// registers no request listener: the rules are handed to the browser, which
// applies them on its own.

import { activeProfile } from './lib/model.js';
import { compileRules } from './lib/rules.js';
import { loadState } from './lib/store.js';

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

async function apply() {
  const state = await loadState();
  const compiled = await compileRules(state, (options) =>
    chrome.declarativeNetRequest.isRegexSupported(options),
  );
  // The one place where our own rule objects are handed to the browser.
  const addRules = /** @type {chrome.declarativeNetRequest.Rule[]} */ (
    /** @type {unknown} */ (compiled.rules)
  );
  const removeRuleIds = (await chrome.declarativeNetRequest.getDynamicRules()).map(
    (rule) => rule.id,
  );

  let status = { ok: true, error: '', rules: addRules.length, at: Date.now() };
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  } catch (error) {
    // Chrome rejected the set as a whole. Remove the old rules too: stale
    // headers that the editor no longer shows are worse than none.
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    const message = error instanceof Error ? error.message : String(error);
    status = { ok: false, error: message, rules: 0, at: Date.now() };
  }
  await chrome.storage.session.set({ applyStatus: status });
  await paintBadge(state, status.ok ? compiled.applied : 0);
}

/**
 * @param {State} state
 * @param {number} applied  How many header changes are live.
 */
async function paintBadge(state, applied) {
  const profile = activeProfile(state);
  if (state.paused) {
    await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
    await chrome.action.setBadgeText({ text: 'off' });
    await chrome.action.setTitle({ title: 'LibreHeaders: paused' });
    return;
  }
  await chrome.action.setBadgeBackgroundColor({ color: profile.color });
  await chrome.action.setBadgeText({ text: applied ? String(applied) : '' });
  const noun = applied === 1 ? 'change' : 'changes';
  await chrome.action.setTitle({
    title: `LibreHeaders: ${profile.name} (${applied} header ${noun})`,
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
  if (area === 'local' && changes.state) void scheduleApply();
});
