// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// The "About" view of the full-tab editor: what this extension is, what the
// browser lets it do and what it does not, where the data is, and where the
// source and the people behind it are. It can be read before a passphrase is
// chosen and while the profiles are locked.
//
// Every statement here is one the project's audit or tests check; change the
// code and the sentence together. Every link is one of LINKS, which the audit
// pins, and is followed only when a person clicks it.

import { h, icon, link } from '../lib/dom.js';
import { LINKS } from '../lib/links.js';

/** The version in the manifest of the copy that is installed. */
export const VERSION = chrome.runtime.getManifest().version;

/**
 * What goes inside one link of the list: an icon, a title, a line that says
 * where it leads, and the mark of a link that leaves the extension.
 *
 * @param {string} drawing
 * @param {string} title
 * @param {string} where
 */
function entry(drawing, title, where) {
  return [icon(drawing), h('span', null, title, h('small', null, where)), icon('external')];
}

/**
 * @param {string} drawing
 * @param {...string} text
 */
function fact(drawing, ...text) {
  return h('li', null, icon(drawing), h('span', null, text));
}

export function aboutView() {
  return h(
    'div',
    { class: 'about' },
    h(
      'div',
      { class: 'about-head' },
      h('h1', null, 'About LibreHeaders'),
      h('span', { class: 'tag', id: 'version' }, `Version ${VERSION}`),
    ),
    h(
      'p',
      { class: 'lead' },
      'LibreHeaders adds, changes or removes HTTP headers on the sites you choose. It is free ',
      'software, made in the open, and built so that what it does can be checked.',
    ),
    h(
      'div',
      { class: 'pair' },
      h(
        'section',
        { class: 'card', id: 'can' },
        h('h2', null, 'What it can do'),
        h(
          'ul',
          { class: 'can' },
          fact(
            'check',
            'Give the browser rules that add, change or remove headers on the sites your ',
            'profiles name.',
          ),
          fact('check', 'Keep your profiles on this device, encrypted with your passphrase.'),
          fact('check', 'See the address of the tab its popup is opened over.'),
        ),
      ),
      h(
        'section',
        { class: 'card', id: 'cannot' },
        h('h2', null, 'What it cannot do'),
        h(
          'ul',
          { class: 'cannot' },
          fact('close', 'Read or change the content of pages.'),
          fact('close', 'See your requests or responses: the browser applies the rules by itself.'),
          fact(
            'close',
            'Send or fetch anything in the background: the browser blocks every connection ',
            'from its pages and its worker. The only way out is a link you click, and every ',
            "link leads to the project's own pages.",
          ),
          fact('close', 'Open your profiles without your passphrase.'),
        ),
      ),
    ),
    h(
      'p',
      { class: 'hint enforced' },
      'The browser enforces this through the permissions the extension has, and the ',
      "project's audit and tests check it on every change. ",
      link(LINKS.permissions, 'Every permission, explained'),
      '.',
    ),
    h(
      'section',
      { class: 'card', id: 'your-data' },
      h('h2', null, 'Your data'),
      h(
        'ul',
        { class: 'facts' },
        fact(
          'lock',
          'Your profiles are saved on this device only, and only encrypted: AES-256-GCM ',
          'under a key made from your passphrase.',
        ),
        fact(
          'key',
          'The passphrase is never stored. The key exists only in memory while the profiles ',
          'are unlocked, which is why the passphrase is asked for after every browser start.',
        ),
        fact(
          'shield',
          'Nothing is sent anywhere. There is no account, no analytics and no advertising.',
        ),
        fact('export', 'A file you export is your own copy, and it is not encrypted.'),
        fact('trash', 'Removing the extension deletes everything.'),
      ),
    ),
    h(
      'section',
      { class: 'card', id: 'open-source' },
      h('h2', null, 'Open source'),
      h(
        'ul',
        { class: 'links' },
        h(
          'li',
          null,
          link(LINKS.source, entry('code', 'Source code', 'Every line, as it is installed')),
        ),
        h(
          'li',
          null,
          link(
            LINKS.verify,
            entry('shield', 'Check this copy against the source', 'How to compare them yourself'),
          ),
        ),
        h(
          'li',
          null,
          link(
            LINKS.problems,
            entry('about', 'Report a problem or suggest something', 'The list of open issues'),
          ),
        ),
        h(
          'li',
          null,
          link(LINKS.changes, entry('list', 'What changed in each version', 'The changelog')),
        ),
        h(
          'li',
          null,
          link(LINKS.privacy, entry('eye', 'Privacy policy', 'What is stored and what is seen')),
        ),
        h(
          'li',
          null,
          link(
            LINKS.security,
            entry('warning', 'Report a security problem privately', 'The security policy'),
          ),
        ),
        h(
          'li',
          null,
          link(
            LINKS.threats,
            entry('lock', 'How it is protected', 'The threat model, with its limits'),
          ),
        ),
        h(
          'li',
          null,
          link(LINKS.contributing, entry('plus', 'Take part', 'How to contribute code or ideas')),
        ),
        h('li', null, link(LINKS.licence, entry('file', 'Licence', 'The full text of the GPL'))),
      ),
    ),
    h(
      'p',
      { class: 'hint licence' },
      'LibreHeaders is free software under the GNU General Public License, version 3 or ',
      'later: you may use it, study it, share it and change it. It comes with no warranty.',
    ),
  );
}
