// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// What the editor shows while the profiles cannot be read: the form that
// chooses a passphrase on first use, and the prompt for it after each browser
// start. Also the form that changes the passphrase.
//
// None of them redraws the page when it succeeds: the change they make in
// storage is what tells every open editor, this one included, to do so.

import { errorText, h } from '../lib/dom.js';
import { changePassphrase, eraseEverything, setUp, unlock } from '../lib/store.js';
import { MAX_PASSPHRASE, MIN_PASSPHRASE } from '../lib/vault.js';

/**
 * @param {string} id
 * @param {string} label
 * @param {'new-password' | 'current-password'} autocomplete
 */
function passphraseInput(id, label, autocomplete) {
  return h('input', {
    type: 'password',
    id,
    autocomplete,
    maxLength: MAX_PASSPHRASE,
    placeholder: label,
    'aria-label': label,
  });
}

/**
 * @param {string} first
 * @param {string} second  The same passphrase, typed again.
 * @returns {string}  What is wrong with a new passphrase, or ''.
 */
function passphraseProblem(first, second) {
  if (first.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters.`;
  if (first !== second) return 'The two passphrases are different.';
  return '';
}

/**
 * A form whose button is disabled while `run` works (deriving a key takes a
 * moment) and that shows underneath what `run` resolves to.
 *
 * @param {string} id
 * @param {string} action  The label of the button.
 * @param {HTMLInputElement[]} inputs
 * @param {() => Promise<string>} run  Resolves to a problem to show, or to ''.
 */
function passphraseForm(id, action, inputs, run) {
  const problem = h('p', { class: 'problem', role: 'alert' });
  const button = h('button', { type: 'submit', class: 'primary' }, action);
  const form = h(
    'form',
    {
      class: 'passphrase',
      onsubmit: async (event) => {
        // Nothing is ever submitted anywhere: the form only gives the Enter key its meaning.
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        problem.textContent = '';
        try {
          problem.textContent = await run();
        } catch (error) {
          problem.textContent = errorText(error);
        }
        button.disabled = false;
      },
    },
    inputs,
    button,
    problem,
  );
  form.id = id;
  return form;
}

function setupForm() {
  const first = passphraseInput('new-passphrase', 'Passphrase', 'new-password');
  const second = passphraseInput('repeat-passphrase', 'Repeat the passphrase', 'new-password');
  return [
    h(
      'p',
      null,
      'Choose a passphrase. Your profiles are encrypted with it before they are stored on this ',
      'device, and it is asked for each time the browser starts. Until you enter it, no header ',
      'is changed.',
    ),
    passphraseForm('setup', 'Create', [first, second], async () => {
      const problem = passphraseProblem(first.value, second.value);
      if (problem) return problem;
      return (await setUp(first.value)) ? '' : 'A passphrase has been chosen already.';
    }),
    h(
      'p',
      { class: 'hint' },
      'It is not stored anywhere, so it cannot be recovered: if you forget it, your profiles ',
      'have to be erased. A few unrelated words make a good passphrase.',
    ),
  ];
}

/** A button that erases everything, on its second click. */
function eraseButton() {
  let armed = false;
  const button = h(
    'button',
    {
      type: 'button',
      class: 'danger',
      id: 'erase',
      onclick: () => {
        if (armed) {
          void eraseEverything();
          return;
        }
        armed = true;
        button.textContent = 'Click again to erase every profile';
        setTimeout(() => {
          armed = false;
          button.textContent = 'Forgot it? Erase everything';
        }, 3000);
      },
    },
    'Forgot it? Erase everything',
  );
  return button;
}

/** Leads from the popup to the full-tab editor, where the profiles can be erased. */
function openTabButton() {
  return h(
    'button',
    { type: 'button', id: 'open-tab', onclick: () => void chrome.runtime.openOptionsPage() },
    'Forgot it? Open in a tab',
  );
}

/** @param {boolean} isPopup */
function unlockForm(isPopup) {
  const input = passphraseInput('passphrase', 'Passphrase', 'current-password');
  return [
    h(
      'p',
      null,
      'Your profiles are locked, so no header is being changed. Enter your passphrase to use them.',
    ),
    passphraseForm('unlock', 'Unlock', [input], async () => {
      if (await unlock(input.value)) return '';
      input.select();
      return 'That passphrase does not open your profiles.';
    }),
    isPopup ? openTabButton() : eraseButton(),
  ];
}

/**
 * The whole page while the profiles are locked or no passphrase exists yet.
 *
 * @param {'locked' | 'setup'} view
 * @param {boolean} isPopup
 */
export function gate(view, isPopup) {
  return h(
    'div',
    { class: 'gate' },
    h('h1', null, 'LibreHeaders'),
    view === 'setup' ? setupForm() : unlockForm(isPopup),
  );
}

/** The section of the full-tab editor that changes the passphrase. */
export function passphraseSection() {
  const current = passphraseInput('current-passphrase', 'Current passphrase', 'current-password');
  const first = passphraseInput('new-passphrase', 'New passphrase', 'new-password');
  const second = passphraseInput('repeat-passphrase', 'Repeat the new one', 'new-password');
  const done = h('p', { class: 'hint', id: 'passphrase-message', role: 'status' });
  const form = passphraseForm('change-passphrase', 'Change', [current, first, second], async () => {
    done.textContent = '';
    const problem = passphraseProblem(first.value, second.value);
    if (problem) return problem;
    const result = await changePassphrase(current.value, first.value);
    if (result === 'wrong') return 'The current passphrase is not right.';
    if (result === 'unsaved') {
      return 'The change could not be saved, so the old passphrase still applies.';
    }
    for (const input of [current, first, second]) input.value = '';
    done.textContent = 'Passphrase changed.';
    return '';
  });
  return h(
    'section',
    { class: 'block', dataset: { section: 'passphrase' } },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'label' }, 'Passphrase'),
      h('span', { class: 'hint' }, 'Encrypts your profiles on this device.'),
    ),
    form,
    done,
  );
}
