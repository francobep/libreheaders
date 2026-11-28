// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// chrome.storage.local holds one key, `state` (see model.js). Nothing is ever
// written to synced storage: header values, which can be tokens or cookies,
// stay on this device.

import { normalizeState } from './model.js';

/**
 * Reads the state. On first run there is nothing stored, so the default
 * profile is written back right away: the editor and the service worker then
 * agree on its ids.
 *
 * @returns {Promise<import('./model.js').State>}
 */
export async function loadState() {
  const stored = await chrome.storage.local.get('state');
  const raw = /** @type {unknown} */ (stored.state);
  const state = normalizeState(raw);
  if (raw === undefined) await chrome.storage.local.set({ state });
  return state;
}
