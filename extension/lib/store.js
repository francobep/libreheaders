// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Everything the extension stores, and where:
//
//   chrome.storage.local    on disk          vault        the profiles, encrypted (see vault.js)
//   chrome.storage.session  in memory only   unlocked     the key, while the profiles are unlocked
//                                            state        the profiles (see model.js)
//                                            lock         a request to lock (see lock())
//                                            applyStatus  what the service worker did last
//                                            intent       the popup asking the tab for "About"
//
// Header values, which can be tokens or cookies, are therefore never on disk
// in a readable form: the browser forgets session storage when it closes, and
// the passphrase the key comes from is not stored anywhere. Nothing is ever
// written to synced storage.
//
// The editor only writes to session storage. The service worker is the one
// writer of the vault; the editor only ever removes it (eraseEverything()).

import { normalizeState } from './model.js';
import { createKey, deriveKey, normalizeUnlocked, normalizeVault, seal, unseal } from './vault.js';

/**
 * @typedef {import('./model.js').State} State
 * @typedef {import('./vault.js').Unlocked} Unlocked
 * @typedef {import('./vault.js').Vault} Vault
 */

/**
 * What is in memory.
 *
 * @typedef {object} Session
 * @property {Unlocked | null} unlocked  Null while locked.
 * @property {State | null} state  Null while locked.
 * @property {boolean} lock  True when the editor asked to lock.
 * @property {boolean} leftovers  True when locked but something is still in memory.
 */

/** @returns {Promise<boolean>} */
export async function hasVault() {
  return (await chrome.storage.local.get('vault')).vault !== undefined;
}

/** @returns {Promise<Vault | null>} */
async function readVault() {
  return normalizeVault((await chrome.storage.local.get('vault')).vault);
}

/** @returns {Promise<Session>} */
export async function readSession() {
  const stored = await chrome.storage.session.get(['unlocked', 'state', 'lock', 'applyStatus']);
  const unlocked = normalizeUnlocked(stored.unlocked);
  const usable = unlocked !== null && stored.state !== undefined;
  return {
    unlocked: usable ? unlocked : null,
    state: usable ? normalizeState(stored.state) : null,
    lock: stored.lock === true,
    leftovers: !usable && Object.keys(stored).length > 0,
  };
}

/**
 * What the editor should show: the profiles, the passphrase prompt, or the
 * form that chooses a passphrase on first use.
 *
 * @returns {Promise<{ view: 'open', state: State } | { view: 'locked' | 'setup' }>}
 */
export async function loadView() {
  const { state } = await readSession();
  if (state) return { view: 'open', state };
  return { view: (await hasVault()) ? 'locked' : 'setup' };
}

/**
 * Hands the editor's profiles to the service worker, which applies them and
 * writes them to disk encrypted. The call itself only touches memory.
 *
 * @param {State} state
 * @returns {Promise<void>}
 */
export function writeState(state) {
  return chrome.storage.session.set({ state });
}

/**
 * First use: starts with an empty profile under a new passphrase.
 *
 * @param {string} passphrase
 * @returns {Promise<boolean>}  False when a vault exists already.
 */
export async function setUp(passphrase) {
  if (await hasVault()) return false;
  const unlocked = await createKey(passphrase);
  await chrome.storage.session.set({ unlocked, state: normalizeState(null) });
  return true;
}

/**
 * @param {string} passphrase
 * @returns {Promise<boolean>}  False when the passphrase does not open the vault.
 */
export async function unlock(passphrase) {
  const vault = await readVault();
  if (!vault) return false;
  const unlocked = await deriveKey(passphrase, vault);
  const plaintext = await unseal(unlocked, vault);
  if (plaintext === null) return false;
  /** @type {unknown} */
  let raw = null;
  try {
    raw = JSON.parse(plaintext);
  } catch {
    // Authentic but not JSON: only a bug of ours could write that. Start empty.
  }
  await chrome.storage.session.set({ unlocked, state: normalizeState(raw) });
  return true;
}

/**
 * Asks the full-tab editor to show its "About" view; the popup has no room
 * for it. The note is taken, and removed, by takeIntent().
 *
 * @returns {Promise<void>}
 */
export function askForAbout() {
  return chrome.storage.session.set({ intent: 'about' });
}

/**
 * @returns {Promise<boolean>}  True, once, when "About" was asked for.
 */
export async function takeIntent() {
  const { intent } = await chrome.storage.session.get('intent');
  if (intent === undefined) return false;
  await chrome.storage.session.remove('intent');
  return intent === 'about';
}

/**
 * Asks the service worker to lock. It writes the latest profiles to disk
 * first, so an edit made a moment ago is not lost, and then removes the key,
 * the profiles and the header rules from memory.
 *
 * @returns {Promise<void>}
 */
export function lock() {
  return chrome.storage.session.set({ lock: true });
}

/**
 * @param {string} current
 * @param {string} next
 * @returns {Promise<'changed' | 'wrong' | 'unsaved'>}  "wrong": `current` is
 *   not the passphrase. "unsaved": the vault could not be rewritten, so the
 *   old passphrase still opens what is on disk.
 */
export async function changePassphrase(current, next) {
  const { unlocked } = await readSession();
  if (!unlocked || (await deriveKey(current, unlocked)).key !== unlocked.key) return 'wrong';
  const fresh = await createKey(next);
  await chrome.storage.session.set({ unlocked: fresh });
  // The service worker reacts by sealing the profiles again under the new key.
  for (let tries = 0; tries < 100; tries++) {
    if ((await readVault())?.salt === fresh.salt) return 'changed';
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return 'unsaved';
}

/**
 * The way out of a forgotten passphrase: removes the vault and whatever is in
 * memory. The next thing the editor shows is the first-use form.
 *
 * @returns {Promise<void>}
 */
export async function eraseEverything() {
  await chrome.storage.session.remove(['unlocked', 'state', 'lock', 'applyStatus']);
  await chrome.storage.local.remove('vault');
}

/**
 * Writes the profiles to disk, encrypted, unless exactly that is there
 * already. Called by the service worker only, one call at a time.
 *
 * @param {Unlocked} unlocked
 * @param {State} state
 * @returns {Promise<void>}
 */
export async function persist(unlocked, state) {
  const plaintext = JSON.stringify(state);
  const stored = await readVault();
  if (stored && (await unseal(unlocked, stored)) === plaintext) return;
  await chrome.storage.local.set({ vault: await seal(unlocked, plaintext) });
}
