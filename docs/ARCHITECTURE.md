# Architecture

LibreHeaders is a Manifest V3 extension made of plain ES modules. There is no framework, no
dependency and no build step. This page explains how the pieces fit together.

## Files

```
extension/
  manifest.json        permissions, content security policy, entry points
  background.js        service worker: installs the rules for the active profile, paints the badge
  lib/
    model.js           data shapes; normalises everything that comes from outside
    rules.js           compiles the active profile into declarativeNetRequest rules
    store.js           reads storage (always through the normaliser)
    dom.js             the only code that creates DOM nodes
    base.css           shared styles
  ui/
    editor.js          the editor, used as both the toolbar popup and the full-tab page
    popup.html         the editor in the popup
    options.html       the editor in a tab, with import and export
    editor.css
  icons/
```

`lib/model.js` and `lib/rules.js` use no browser extension API. They are pure functions over
plain data, which is why the tests can exercise them directly.

## One direction of flow

```
 editor (popup or tab)               service worker                          browser
 ---------------------               --------------                          -------
 edit a row
 storage.local.set ----------------> storage.onChanged
                                     loadState()  (normalises)
                                     compileRules()
                                     declarativeNetRequest
                                       .updateDynamicRules -----------------> network stack applies
                                     action.setBadgeText                      the rules to requests
```

The editor never installs rules. It writes the state to storage; the service worker is the only
code that calls `updateDynamicRules`. From then on the browser applies the rules by itself: the
extension takes no part in any request and is not told about it. Dynamic rules persist across
restarts, so the service worker only runs when something changes.

A burst of edits is collapsed: one `apply()` runs at a time, and a change that arrives meanwhile
causes exactly one more run (`scheduleApply()`).

## Storage

| Key                               | Written by     | Content                                                              |
| --------------------------------- | -------------- | -------------------------------------------------------------------- |
| `state` (`storage.local`)         | editor         | `{ version, paused, activeId, profiles: [...] }`, see `lib/model.js` |
| `applyStatus` (`storage.session`) | service worker | Whether the browser accepted the rules; gone when the browser closes |

Nothing read from storage is used as it is. `loadState()` passes it through `normalizeState()`,
which bounds every string and list, replaces malformed or duplicate ids, drops values of the
wrong type and guarantees at least one profile and a valid active one.

The normaliser deliberately does not trim or reject header names and values: the editor saves
while you type, and a round trip through storage must not change what is in the input boxes.
Trimming and validation happen when rules are compiled.

## From a profile to rules

`compileRules(state, isRegexSupported)` returns the rules to install, the rows it left out with
the reason for each, and the number of live header changes.

1. **Headers.** Each enabled row becomes one header operation. A row is left out, with a message,
   when its name is not a valid HTTP token, its value contains a line break, or it asks for
   "append" on a request header that Chrome does not append to.
2. **Conditions.** URL filters are alternatives. All domain filters become one condition
   (`requestDomains`); each URL pattern and each regular expression becomes its own. Regular
   expressions are checked with the browser's `isRegexSupported` first.
3. **Rules.** One rule per condition, all with the same `modifyHeaders` action, all listing every
   resource type explicitly (without that list a rule would skip page navigations).

Two cases are kept apart on purpose:

- **No filter at all**: one rule that matches every request.
- **Filters, all of them invalid**: no rule. A profile that was meant for one site must not start
  applying to every site because of a typo.

When the profile is paused there are no rules either.

The editor calls the same `compileRules()` to mark rows, so what the page flags is exactly what
the service worker leaves out.

## Installing the rules

`apply()` replaces the whole set in one `updateDynamicRules` call, so there is never a mix of old
and new rules. If the browser rejects the set, the old rules are removed as well: headers that
the editor no longer shows would be worse than none. The outcome goes to `applyStatus`, and the
editor shows a banner when the rules were rejected.

## The editor

One module serves both the popup and the full tab; the body class decides whether the file
buttons are shown. It builds its interface with `h()` from `lib/dom.js`; the HTML files contain
only an empty container and a module script tag.

Every edit is saved after a short delay, and immediately when the page is hidden, because a
popup can close at any moment. When the state changes in another window the editor redraws,
unless it holds newer edits of its own, in which case its next save wins.

## Types

The code is JavaScript with JSDoc types. `npm run typecheck` runs the TypeScript compiler over it
in strict mode without emitting anything, so the types are checked but there is still no build.
