// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// What the editor shows while the profiles cannot be read: the form that
// chooses a passphrase on first use, and the prompt for it after each browser
// start, with the way out when it is forgotten. Also the form that changes
// the passphrase.
//
// None of them redraws the page when it succeeds: the change they make in
// storage is what tells every open editor, this one included, to do so.

import { aria, errorText, h, icon } from '../lib/dom.js';
import { changePassphrase, eraseEverything, setUp, unlock } from '../lib/store.js';
import { MAX_PASSPHRASE, MIN_PASSPHRASE } from '../lib/vault.js';

/** What has to be typed before everything can be erased. */
const ERASE_WORD = 'ERASE';

/**
 * @param {string} typed
 * @returns {boolean}  Whether it is the word that confirms erasing, in
 *   capitals or not: the point is to have typed it, not how.
 */
function isEraseWord(typed) {
  return typed.trim().toUpperCase() === ERASE_WORD;
}

/**
 * What hides each passphrase that is on the screen now. A page that goes to
 * the background hides them all.
 *
 * @type {Set<() => void>}
 */
const onScreen = new Set();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) for (const hide of [...onScreen]) hide();
});

// Said rather than cutting what was typed short: a passphrase that was
// silently shortened would not be the one its owner remembers.
const TOO_LONG = `That is too long: use at most ${MAX_PASSPHRASE} characters.`;

/** True from the moment this page erased everything until a passphrase is chosen again. */
let justErased = false;

/**
 * @typedef {object} Field
 * @property {HTMLInputElement} input
 * @property {HTMLElement} element  The box with its label and its "Show" button.
 * @property {() => void} hide  Goes back to dots.
 */

/**
 * A passphrase box under a visible label, with a button that shows what is
 * typed: a passphrase that cannot be recovered should not be mistyped.
 *
 * While it is shown the box is an ordinary text box. The browser copies what
 * is typed into such boxes to the files it restores tabs from, unless the box
 * says autocomplete="off", so it says that for as long as it is shown. The
 * tests type a passphrase this way and search the disk for it.
 *
 * @param {string} id
 * @param {string} label
 * @param {'new-password' | 'current-password'} autocomplete
 * @param {string} describedBy  Id of the text that explains the form.
 * @returns {Field}
 */
function passphraseField(id, label, autocomplete, describedBy) {
  const input = h('input', {
    type: 'password',
    id,
    autocomplete,
    spellcheck: false,
    'aria-describedby': describedBy,
  });
  let shown = false;
  const hide = () => set(false);
  /** @param {boolean} next */
  const set = (next) => {
    shown = next;
    if (shown) onScreen.add(hide);
    else onScreen.delete(hide);
    // In this order, so that the box is never a text box that has not opted out.
    if (shown) input.autocomplete = 'off';
    input.type = shown ? 'text' : 'password';
    if (!shown) input.autocomplete = autocomplete;
    aria(show, 'aria-pressed', String(shown));
    show.title = shown ? 'Hide' : 'Show';
    show.replaceChildren(icon(shown ? 'eyeOff' : 'eye'));
  };
  const show = h(
    'button',
    {
      type: 'button',
      class: 'icon quiet show',
      title: 'Show',
      'aria-label': `Show: ${label}`,
      'aria-pressed': 'false',
      onclick: () => {
        set(!shown);
        input.focus();
      },
    },
    icon('eye'),
  );
  // A passphrase is on the screen only while its box is being typed in. (The
  // button that shows it takes the keyboard for a moment and gives it back.)
  input.addEventListener('blur', (event) => {
    if (event.relatedTarget !== show) hide();
  });
  const element = h(
    'div',
    { class: 'field' },
    h('label', null, h('span', { class: 'field-label' }, label), input),
    show,
  );
  return { input, element, hide };
}

/**
 * A line that appears while Caps Lock is on, for the boxes it is given. It
 * is a status that is there all along and gets its words when they apply,
 * which is what a screen reader reads out.
 *
 * @param {Field[]} fields
 */
function capsNotice(fields) {
  const notice = h('p', { class: 'hint caps', role: 'status' });
  /** @param {KeyboardEvent} event */
  const look = (event) => {
    // An event made by a script has no such method; a real key press does.
    if (typeof event.getModifierState !== 'function') return;
    const text = event.getModifierState('CapsLock') ? 'Caps Lock is on.' : '';
    if (notice.textContent !== text) notice.textContent = text;
  };
  for (const { input } of fields) {
    input.addEventListener('keydown', look);
    input.addEventListener('keyup', look);
  }
  return notice;
}

/**
 * @param {string} first
 * @param {string} second  The same passphrase, typed again.
 * @returns {string}  What is wrong with a new passphrase, or ''.
 */
function passphraseProblem(first, second) {
  if (first.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters.`;
  if (first.length > MAX_PASSPHRASE) return TOO_LONG;
  if (first !== second) return 'The two passphrases are different.';
  return '';
}

/**
 * A line under a new passphrase that says, while it is typed, how long it is
 * and whether the second box agrees with the first.
 *
 * @param {Field} first
 * @param {Field} second
 */
function liveLine(first, second) {
  // The count changes with every key and is only shown. The verdict is read
  // out too, and it changes a few times at most.
  const count = h('span');
  const verdict = h('span', { role: 'status' });
  const line = h('p', { class: 'hint live-line' }, count, verdict);
  /**
   * @param {string} counted
   * @param {string} said
   */
  const show = (counted, said) => {
    count.textContent = counted;
    if (verdict.textContent !== said) verdict.textContent = said;
    line.classList.toggle('good', said.endsWith('both match'));
  };
  const update = () => {
    const length = first.input.value.length;
    if (!length && !second.input.value) {
      show(`At least ${MIN_PASSPHRASE} characters. A few unrelated words work well.`, '');
      return;
    }
    let said = 'both match';
    if (length < MIN_PASSPHRASE) said = `use at least ${MIN_PASSPHRASE}`;
    else if (length > MAX_PASSPHRASE) said = `use at most ${MAX_PASSPHRASE}`;
    else if (!second.input.value) said = 'now type it again';
    else if (first.input.value !== second.input.value) said = 'the two are different';
    show(`${length} character${length === 1 ? '' : 's'}`, ` · ${said}`);
  };
  first.input.addEventListener('input', update);
  second.input.addEventListener('input', update);
  update();
  return line;
}

/**
 * A form whose button is disabled, and says so, while `run` works (deriving a
 * key takes a moment) and that shows underneath what `run` resolves to.
 *
 * @param {string} id
 * @param {string} action  The label of the button.
 * @param {Field[]} fields
 * @param {import('../lib/dom.js').Children} between  What goes between the boxes and the button.
 * @param {() => Promise<string>} run  Resolves to a problem to show, or to ''.
 * @param {HTMLElement | null} [cancel]  A second button, next to the first.
 */
function passphraseForm(id, action, fields, between, run, cancel = null) {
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
        button.textContent = 'Working…';
        for (const field of fields) field.hide();
        problem.textContent = '';
        try {
          problem.textContent = await run();
        } catch (error) {
          problem.textContent = errorText(error);
        }
        button.disabled = false;
        button.textContent = action;
      },
    },
    fields.map((field) => field.element),
    between,
    h('div', { class: 'actions' }, button, cancel),
    problem,
  );
  form.id = id;
  return form;
}

function lockBadge() {
  return h('div', { class: 'gate-badge' }, icon('lock'));
}

function setupCard() {
  const first = passphraseField('new-passphrase', 'Passphrase', 'new-password', 'gate-why');
  const second = passphraseField('repeat-passphrase', 'Type it again', 'new-password', 'gate-why');
  return [
    lockBadge(),
    h('h1', null, 'Protect your profiles with a passphrase'),
    justErased &&
      h(
        'div',
        { class: 'notice ok', id: 'erased', role: 'status' },
        icon('check'),
        h('p', null, 'All profiles were erased. Choose a new passphrase.'),
      ),
    h(
      'p',
      { id: 'gate-why', class: 'lead' },
      'Header values are often tokens or cookies, so your profiles are saved only encrypted ',
      'with this passphrase. It is asked for each time the browser starts, and until you ',
      'enter it no headers are changed.',
    ),
    passphraseForm(
      'setup',
      'Encrypt and continue',
      [first, second],
      [
        liveLine(first, second),
        capsNotice([first, second]),
        h(
          'div',
          { class: 'notice' },
          icon('warning'),
          h(
            'p',
            null,
            h('strong', null, 'There is no recovery. '),
            'The passphrase is not stored anywhere; if you forget it, your profiles must be ',
            'erased.',
          ),
        ),
      ],
      async () => {
        const problem = passphraseProblem(first.input.value, second.input.value);
        if (problem) return problem;
        if (!(await setUp(first.input.value))) return 'A passphrase has been chosen already.';
        justErased = false;
        return '';
      },
    ),
  ];
}

/**
 * The way out of a forgotten passphrase, closed until it is asked for. The
 * button that erases works only once the word has been typed.
 */
function forgotPanel() {
  const erase = h(
    'button',
    {
      type: 'button',
      class: 'danger',
      id: 'erase',
      disabled: true,
      onclick: () => {
        if (!isEraseWord(word.value)) return;
        justErased = true;
        void eraseEverything();
      },
    },
    icon('trash'),
    'Erase all profiles',
  );
  const word = h('input', {
    type: 'text',
    id: 'erase-word',
    class: 'code',
    spellcheck: false,
    'aria-describedby': 'forgot-why',
    oninput: () => {
      erase.disabled = !isEraseWord(word.value);
    },
  });
  const panel = h(
    'div',
    { id: 'forgot', class: 'forgot', hidden: true },
    h(
      'p',
      { id: 'forgot-why' },
      'It cannot be recovered: the passphrase is not stored anywhere. You can erase all ',
      'profiles and start again. If you exported your profiles to a file, you can import ',
      'that file afterwards.',
    ),
    h(
      'div',
      { class: 'field' },
      h('label', null, h('span', { class: 'field-label' }, `Type ${ERASE_WORD} to confirm`), word),
    ),
    erase,
  );
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'link',
      id: 'forgot-link',
      'aria-expanded': 'false',
      onclick: () => {
        panel.hidden = !panel.hidden;
        aria(toggle, 'aria-expanded', String(!panel.hidden));
        if (!panel.hidden) word.focus();
      },
    },
    'Forgot your passphrase?',
  );
  return [h('p', { class: 'forgot-line' }, toggle), panel];
}

function unlockCard() {
  const field = passphraseField('passphrase', 'Passphrase', 'current-password', 'gate-why');
  return [
    lockBadge(),
    h('h1', null, 'Unlock your profiles'),
    h(
      'p',
      { id: 'gate-why', class: 'lead' },
      'Your profiles are locked, so no headers are being changed. Enter your passphrase to ',
      'use them.',
    ),
    passphraseForm('unlock', 'Unlock', [field], capsNotice([field]), async () => {
      if (field.input.value.length > MAX_PASSPHRASE) return TOO_LONG;
      if (await unlock(field.input.value)) return '';
      field.input.select();
      return 'That passphrase does not open your profiles.';
    }),
    forgotPanel(),
  ];
}

/**
 * The whole page while the profiles are locked or no passphrase exists yet.
 *
 * @param {'locked' | 'setup'} view
 */
export function gate(view) {
  return h('section', { class: 'gate card' }, view === 'setup' ? setupCard() : unlockCard());
}

/**
 * The form that changes the passphrase.
 *
 * @param {HTMLElement} done  Where the outcome is said.
 * @param {() => void} close  Puts the form away.
 */
function changeForm(done, close) {
  const why = 'passphrase-why';
  const current = passphraseField(
    'current-passphrase',
    'Current passphrase',
    'current-password',
    why,
  );
  const first = passphraseField('new-passphrase', 'New passphrase', 'new-password', why);
  const second = passphraseField(
    'repeat-passphrase',
    'Type the new one again',
    'new-password',
    why,
  );
  const fields = [current, first, second];
  const cancel = h(
    'button',
    { type: 'button', class: 'quiet', id: 'cancel-change', onclick: close },
    'Cancel',
  );
  const between = [liveLine(first, second), capsNotice(fields)];
  const run = async () => {
    done.textContent = '';
    const problem = passphraseProblem(first.input.value, second.input.value);
    if (problem) return problem;
    const result = await changePassphrase(current.input.value, first.input.value);
    if (result === 'wrong') return 'The current passphrase is not right.';
    if (result === 'unsaved') {
      return 'The change could not be saved, so the old passphrase still applies.';
    }
    close();
    done.textContent = 'Passphrase changed.';
    return '';
  };
  return {
    form: passphraseForm('change-passphrase', 'Change passphrase', fields, between, run, cancel),
    first: current.input,
  };
}

/** The part of "Backup and passphrase" that changes the passphrase, closed until asked for. */
export function passphraseCard() {
  const done = h('p', { class: 'hint', id: 'passphrase-message', role: 'status' });
  const holder = h('div', { id: 'change-holder' });
  const close = () => {
    holder.replaceChildren();
    open.hidden = false;
    aria(open, 'aria-expanded', 'false');
    open.focus();
  };
  const open = h(
    'button',
    {
      type: 'button',
      id: 'show-change',
      'aria-expanded': 'false',
      onclick: () => {
        const { form, first } = changeForm(done, close);
        done.textContent = '';
        holder.replaceChildren(form);
        open.hidden = true;
        aria(open, 'aria-expanded', 'true');
        first.focus();
      },
    },
    icon('key'),
    'Change passphrase',
  );
  return h(
    'section',
    { class: 'card', dataset: { section: 'passphrase' } },
    h('h2', null, 'Passphrase'),
    h(
      'p',
      { id: 'passphrase-why', class: 'hint' },
      'Your profiles are saved encrypted with it, and it is asked for after every browser ',
      'start. It is not stored anywhere, so it cannot be recovered.',
    ),
    open,
    holder,
    done,
  );
}

/** Forgets that this page erased everything; for when the profiles are open again. */
export function forgetErased() {
  justErased = false;
}
