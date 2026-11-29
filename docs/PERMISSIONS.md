# Permissions and browser APIs

This page lists everything LibreHeaders asks the browser for, why, and what each permission would
allow that LibreHeaders does not do. The lists are enforced: [`tools/audit.py`](../tools/audit.py)
holds the same permissions and the same API calls, and CI fails if the code and the lists disagree.

## Permissions

### `declarativeNetRequestWithHostAccess`

Lets an extension give the browser a list of rules. The browser applies them to requests by
itself; the extension is not involved in any individual request and is not told about it.

This is the narrower of the two permissions for that API. Unlike plain `declarativeNetRequest`,
it gives no power over sites the extension has no access to, and it adds no "block content on
any page" warning at install.

- **Used for:** rules of one kind, "modify headers", compiled from the profiles that are on by
  `compileRules()` in [`lib/rules.js`](../extension/lib/rules.js) and installed by
  [`background.js`](../extension/background.js) as session rules, which the browser keeps in
  memory and drops when it closes.
- **What this permission would also allow:** rules that block or redirect requests. LibreHeaders
  writes neither. The only action type in the code is `modifyHeaders`, and a test confirms that
  every installed rule has that type.

### `storage`

Lets an extension keep data in the browser profile.

- **Used for:** the encrypted copy of your profiles (`storage.local`, on disk); and, while
  unlocked, the key, the readable profiles and the result of the last attempt to install the
  rules (`storage.session`, held in memory and cleared when the browser closes).
- **Not used:** `storage.sync`. Header values can be tokens or cookies, so they are never synced
  to an account. The linter and the audit reject any use of it.

### Access to all sites (`<all_urls>`)

- **Needed because:** the browser only applies a header rule to requests for sites the extension
  has access to. Which sites those are is up to you, profile by profile, so the extension cannot
  know them in advance.
- **Also used for:** the address of the tab the popup is opened over. An extension with access
  to a site can see the address of a tab that shows it, and the popup uses that (`tabs.query`)
  to offer the tab's site and to mark the profiles that concern it. The address stays in the
  popup; it is stored only if you add the site to a profile. The `tabs` permission is not
  requested, and no other `tabs` call exists in the code: the audit checks both.
- **What this permission would also allow:** an extension with access to all sites can normally
  make requests to any of them. LibreHeaders cannot: its content security policy allows no
  connections at all, so the browser refuses any request from its pages or its service worker.
  The tests attempt one from each and check that it is blocked. (A link that you click is not a
  request by the extension, and needs no permission; see "Links" below.)
- **Not used for:** reading or changing pages. LibreHeaders has no content scripts and does not
  ask for the `scripting`, `tabs`, `webRequest`, `cookies`, `history` or `debugger` permissions.
  It cannot inject code into a page, read its content or observe requests, and it keeps no record
  of the tabs you open.

## Every browser API call

This is the complete list. It is the `chrome_api` entry of the policy in
[`tools/audit.py`](../tools/audit.py).

| API                                                                                 | Where                  | Purpose                                                                                                                           |
| ----------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `declarativeNetRequest.updateSessionRules`, `declarativeNetRequest.getSessionRules` | service worker         | Replace the installed rules with those of the profiles that are on                                                                |
| `declarativeNetRequest.isRegexSupported`                                            | service worker, editor | Check a regular expression filter before using it                                                                                 |
| `storage.local.get`, `storage.local.set`, `storage.local.remove`                    | all                    | The encrypted vault; `remove` erases it when the passphrase is forgotten                                                          |
| `storage.session.get`, `storage.session.set`, `storage.session.remove`              | all                    | In memory: the key, the readable profiles, the outcome of the last change, the popup's note that asks for "About"; `remove` locks |
| `storage.onChanged.addListener`                                                     | service worker, editor | React to an edit, a lock or an unlock, from any window                                                                            |
| `action.setBadgeText`, `action.setBadgeBackgroundColor`, `action.setTitle`          | service worker         | Toolbar badge: number of live header changes, "off" or "lock"                                                                     |
| `runtime.onInstalled`, `runtime.onStartup`                                          | service worker         | Start locked: no rules, nothing in memory                                                                                         |
| `runtime.openOptionsPage`                                                           | popup                  | "Open in a tab", and "About"                                                                                                      |
| `runtime.getManifest`                                                               | editor                 | The version number shown in "About" and at the bottom of the page                                                                 |
| `tabs.query`                                                                        | popup                  | The address of the tab the popup is over: to offer its site, and to mark profiles                                                 |

There is no message passing between the parts of the extension: the editor writes to storage and
the service worker reacts to the change.

## Links

The pages link to this project's own pages: the source, the documents, the list of issues. That
needs no permission, and the content security policy does not govern it: a policy stops a page
from fetching, not a person from following a link. (It does not govern WebRTC either, which the
code does not use and the audit forbids.) So the links are pinned another way. Only
`link()` in [`lib/dom.js`](../extension/lib/dom.js) can make one, it accepts `https://` addresses
only, and every address is in [`lib/links.js`](../extension/lib/links.js); the `links` entry of
the policy in [`tools/audit.py`](../tools/audit.py) holds the same list. A link opens in a new
tab, sends no referrer, and is followed only when you click it.

## What the manifest does not contain

No `content_scripts`, `web_accessible_resources`, `externally_connectable`, `optional_permissions`,
`optional_host_permissions`, `devtools_page`, `chrome_url_overrides`, `sandbox`, `oauth2`,
`update_url` or `key`. The audit fails if any of them appears.
