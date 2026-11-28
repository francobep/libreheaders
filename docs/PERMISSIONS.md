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

- **Used for:** rules of one kind, "modify headers", compiled from the active profile by
  `compileRules()` in [`lib/rules.js`](../extension/lib/rules.js) and installed by `apply()` in
  [`background.js`](../extension/background.js).
- **What this permission would also allow:** rules that block or redirect requests. LibreHeaders
  writes neither. The only action type in the code is `modifyHeaders`, and a test confirms that
  every installed rule has that type.

### `storage`

Lets an extension keep data in the browser profile.

- **Used for:** your profiles (`storage.local`), and the result of the last attempt to install
  the rules (`storage.session`, cleared when the browser closes).
- **Not used:** `storage.sync`. Header values can be tokens or cookies, so they are never synced
  to an account. The linter and the audit reject any use of it.

### Access to all sites (`<all_urls>`)

- **Needed because:** the browser only applies a header rule to requests for sites the extension
  has access to. Which sites those are is up to you, through URL filters, so the extension cannot
  know them in advance.
- **What this permission would also allow:** an extension with access to all sites can normally
  make requests to any of them. LibreHeaders cannot: its content security policy allows no
  connections at all, so the browser refuses any request from its pages or its service worker.
  The tests attempt one from each and check that it is blocked.
- **Not used for:** reading or changing pages. LibreHeaders has no content scripts and does not
  ask for the `scripting`, `tabs`, `webRequest`, `cookies`, `history` or `debugger` permissions.
  It cannot inject code into a page, read its content or observe requests.

## Every browser API call

This is the complete list. It is the `chrome_api` entry of the policy in
[`tools/audit.py`](../tools/audit.py).

| API                                                           | Where                  | Purpose                                                |
| ------------------------------------------------------------- | ---------------------- | ------------------------------------------------------ |
| `declarativeNetRequest.updateDynamicRules`, `getDynamicRules` | service worker         | Replace the installed rules with the active profile's  |
| `declarativeNetRequest.isRegexSupported`                      | service worker, editor | Check a regular expression filter before using it      |
| `storage.local.get`, `storage.local.set`                      | all                    | Profiles                                               |
| `storage.session.get`, `storage.session.set`                  | service worker, editor | Whether the browser accepted the rules                 |
| `storage.onChanged.addListener`                               | service worker, editor | React to an edit made in another window                |
| `action.setBadgeText`, `setBadgeBackgroundColor`, `setTitle`  | service worker         | Toolbar badge: number of live header changes, or "off" |
| `runtime.onInstalled`, `runtime.onStartup`                    | service worker         | Install the rules for the stored profile               |
| `runtime.openOptionsPage`                                     | popup                  | "Open in a tab"                                        |

There is no message passing between the parts of the extension: the editor writes to storage and
the service worker reacts to the change.

## What the manifest does not contain

No `content_scripts`, `web_accessible_resources`, `externally_connectable`, `optional_permissions`,
`optional_host_permissions`, `devtools_page`, `chrome_url_overrides`, `sandbox`, `oauth2`,
`update_url` or `key`. The audit fails if any of them appears.
