# Architecture

LibreHeaders is a Manifest V3 extension made of plain ES modules. There is no framework, no
dependency and no build step. This page explains how the pieces fit together.

## Files

```
extension/
  manifest.json        permissions, content security policy, entry points
  background.js        service worker: encrypts and stores the profiles, installs the rules, paints the badge
  lib/
    model.js           data shapes; normalises everything that comes from outside
    rules.js           compiles the profiles that are on into declarativeNetRequest rules
    match.js           tells the editor whether a profile would apply to an address
    vault.js           the only cryptography: a key from the passphrase, sealing and opening the vault
    store.js           every read and write of storage (always through the normalisers)
    dom.js             the only code that creates DOM nodes, icons and links
    icons.js           the drawings of the icons, as path data
    links.js           every address a link leads to: the project's own pages
    base.css           shared styles: colours, type, buttons, boxes
  ui/
    editor.js          the editor, used as both the toolbar popup and the full-tab page
    words.js           the labels and sentences of the editor
    gate.js            what the editor shows while locked: the passphrase forms
    about.js           the "About" view of the tab
    popup.html         the editor in the popup
    options.html       the editor in a tab, with "Backup and passphrase" and "About"
    editor.css
  icons/
```

`lib/model.js`, `lib/rules.js`, `lib/match.js` and `lib/vault.js` use no browser extension API.
They are pure functions over plain data, which is why the tests can exercise them directly.

## One direction of flow

```
 editor (popup or tab)               service worker                          browser
 ---------------------               --------------                          -------
 edit a row
 storage.session.set --------------> storage.onChanged
   (memory only)                     readSession()  (normalises)
                                     persist()
                                       seal() -> storage.local.set ---------> the vault, on disk
                                     compileRules()
                                     declarativeNetRequest
                                       .updateSessionRules -----------------> network stack applies
                                     action.setBadgeText                      the rules to requests
```

The editor never installs rules and never writes to disk. It writes the profiles to session
storage, which the browser keeps in memory; the service worker is the only code that writes the
vault and the only code that calls `updateSessionRules`. From then on the browser applies the
rules by itself: the extension takes no part in any request and is not told about it.

Nothing in that picture survives the browser closing except the vault. After a start the session
storage is empty and no rule is installed, so nothing happens until the passphrase is entered.

A burst of edits is collapsed: one `apply()` runs at a time, and a change that arrives meanwhile
causes exactly one more run (`scheduleApply()`).

## Storage

`storage.local` is on disk. `storage.session` is held in memory by the browser and is gone when
it closes.

| Key                               | Written by     | Content                                                                 |
| --------------------------------- | -------------- | ----------------------------------------------------------------------- |
| `vault` (`storage.local`)         | service worker | The profiles, encrypted: `{ version, iterations, salt, iv, data }`      |
| `unlocked` (`storage.session`)    | editor         | The key and the salt and rounds it was derived with, while unlocked     |
| `state` (`storage.session`)       | editor         | `{ version, paused, selectedId, profiles: [...] }`, see `lib/model.js`  |
| `lock` (`storage.session`)        | editor         | A request to lock, carried out by the service worker                    |
| `applyStatus` (`storage.session`) | service worker | Whether the browser accepted the rules and the vault was written        |
| `intent` (`storage.session`)      | popup          | A note that asks the tab for "About"; the tab removes it as it reads it |

Nothing read from storage is used as it is. `readSession()` passes the profiles through
`normalizeState()`, which bounds every string and list, replaces malformed or duplicate ids,
drops values of the wrong type and guarantees at least one profile and a valid selected one. The
key and the vault go through `normalizeUnlocked()` and `normalizeVault()`.

The normaliser deliberately does not trim or reject header names and values: the editor saves
while you type, and a round trip through storage must not change what is in the input boxes.
Trimming and validation happen when rules are compiled.

## Locked and unlocked

`lib/vault.js` derives a 256-bit key from the passphrase with PBKDF2-HMAC-SHA-256 (600 000
rounds, a random salt per passphrase) and seals the profiles with AES-256-GCM (a fresh random
nonce per write). Both are the browser's Web Crypto. PBKDF2 is the one password-based derivation
Web Crypto offers, and the extension takes no dependency to get another.

- **First use.** There is no vault. The editor shows a form that chooses a passphrase
  (`setUp()`): it derives a key and puts the key and an empty profile in session storage. The
  service worker writes the first vault.
- **Unlocking.** `unlock()` derives the key with the vault's salt and tries to open the vault.
  AES-GCM authenticates what it decrypts, so a wrong passphrase and a vault that was tampered
  with both simply fail. On success the key and the profiles go to session storage.
- **Editing.** Every change the editor makes to session storage reaches the service worker, which
  seals the profiles again and replaces the vault, unless the vault already holds exactly that.
- **Locking.** The editor sets `lock` in session storage. The service worker first writes the
  latest profiles to the vault, so that an edit made a moment before is not lost, then removes
  the rules and everything in session storage. Closing the browser has the same effect.
- **Changing the passphrase.** `changePassphrase()` checks the current one, derives a key with a
  new salt and swaps it in; the service worker seals the vault again under it.
- **Forgetting it.** `eraseEverything()` removes the vault. There is nothing else to do: the key
  cannot be recovered without the passphrase. The button that does it works only once the word
  ERASE has been typed.

A passphrase has 8 to 1000 characters; a longer one is refused with a message, never cut short.
Before the key is derived it is put in Unicode form NFKC (`derive()` in `lib/vault.js`), so that
the same passphrase typed on another keyboard or system, where an accented letter may arrive as
two code points instead of one, still opens the vault.

The editor's pages keep the readable profiles only while unlocked, and every form control opts
out of the browser's saving of typed text (`h()` in `lib/dom.js` sets `autocomplete="off"`), so
the browser does not copy header values to the files it restores tabs from. A passphrase box is
exempt from that saving by its type; while "Show" turns it into a text box it opts out like the
others, and it is a passphrase box again when the form is sent.

## Profiles

A profile is a set of header changes and the answer to "where?". Profiles are independent
switches (`enabled`): any number of them can be on. `selectedId` only says which one the editor
shows.

Where a profile applies is its `scope` and its `filters`:

- `scope: 'sites'` (what a new profile has): the profile is for the sites in its list, each a
  domain, a URL pattern or a regular expression. With no usable site it applies nowhere.
- `scope: 'all'`: every request. It is only ever set by a click on "Every site".
- Rows of two more kinds narrow either scope: "except" leaves a domain out, and "from" keeps only
  the requests that pages of a domain make.

## From profiles to rules

`compileRules(state, isRegexSupported)` goes through every profile and returns the rules to
install, the rows it left out with the reason for each, what each profile comes to, and the
number of live header changes.

1. **Headers.** Each enabled row becomes one header operation. A row is left out, with a message,
   when its name is not a valid HTTP token, its value contains a line break, or it asks for
   "append" on a request header that Chrome does not append to.
2. **Conditions.** The sites are alternatives. All domains become one condition
   (`requestDomains`); each URL pattern and each regular expression becomes its own. Regular
   expressions are checked with the browser's `isRegexSupported` first. A profile for every site
   gets one condition that matches everything. "Except" rows become `excludedRequestDomains` and
   "from" rows `initiatorDomains` on each of them.
3. **Rules.** One rule per condition, all with the profile's `modifyHeaders` action, all listing
   every resource type explicitly (without that list a rule would skip page navigations). Rule
   ids run on across profiles.
4. **Precedence.** A profile's rules get the priority of its place in the list, the first
   profile the highest. When two rules change the same header of a request the browser lets the
   higher priority decide for Set and Remove, and applies both Appends.

A profile ends up with no rule at all, never with a wider one, when:

- it is switched off, or everything is paused;
- it has no site yet, or its sites are all invalid, switched off or blank;
- a row that narrows it cannot be used.

A profile that was meant for one site must not start applying to every site because of a typo.

The editor calls the same `compileRules()` to mark rows, so what the page flags is exactly what
the service worker leaves out.

## Installing the rules

`install()` replaces the whole set in one `updateSessionRules` call, so there is never a mix of
old and new rules. If the browser rejects the set, the old rules are removed as well: headers
that the editor no longer shows would be worse than none. The outcome goes to `applyStatus`, and
the editor shows a banner when the rules were rejected or the vault could not be written.

The browser stops an idle service worker. That is harmless: session rules stay installed without
it, and the next change in storage starts it again.

## The editor

One module serves both the popup and the full tab: the list of profiles on the left, the
selected one on the right, with "Applies to" before the headers. The tab has two more views,
"Backup and passphrase" (import, export, changing the passphrase) and "About"
(`ui/about.js`), which can be read while the profiles are locked. The popup has the profiles
only, keeps one size while its two panes scroll, and leaves out what moves, copies or deletes a
profile. The interface is built with `h()` from `lib/dom.js`; the HTML files contain the bar with
the name and mark, empty containers and a module script tag. While the profiles are locked the
page shows the forms of `ui/gate.js` instead.

The sentences the editor says are in `ui/words.js`, so that one term is used for one thing:
profiles and rows are on or off, everything together is active or paused. The parts of the page
that report a state (the count at the top, the line under the profile's name, the answer of
"Test an address") are made once and kept while the rest is redrawn, and their text is touched
only when it changes, because a screen reader reads each change aloud. A problem with a row is
written under it, tied to its boxes (`aria-describedby`, `aria-invalid`) and announced once.

Removing a row or deleting a profile happens at once and can be undone for a few seconds; what
was removed is kept by the page for that time, in memory. `clashes()` in `lib/rules.js` finds
the rows that another profile, also on, changes too, and the editor says under each which of the
two wins. It cannot know whether the two profiles' sites overlap, so it says "where both apply",
and the count at the top counts both changes.

`lib/match.js` answers "would this profile apply to this address?" in the page, following the
matching rules the browser documents for each kind of row. It is used for "Test an address" and
for the mark on the profiles that concern the tab under the popup. It decides nothing: the
browser applies the rules, and the tests compare the two on a list of sites and requests.

The popup asks which tab it was opened over (`tabs.query`, the one `tabs` call in the code) to
offer that tab's site, to place those marks and to say how many profiles change headers there.
The address stays in the page.

Links are the one thing in the interface that leaves the extension. `link()` in `lib/dom.js`
makes them, each to one of the addresses in `lib/links.js`; see "Your header values are sent to
someone" in [THREAT-MODEL.md](THREAT-MODEL.md).

Every edit is saved after a short delay, and immediately when the page is hidden, because a
popup can close at any moment. When the state changes in another window the editor redraws,
unless it holds newer edits of its own, in which case its next save wins.

## Types

The code is JavaScript with JSDoc types. `npm run typecheck` runs the TypeScript compiler over it
in strict mode without emitting anything, so the types are checked but there is still no build.
