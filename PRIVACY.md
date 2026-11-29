# Privacy

LibreHeaders collects nothing. It has no server, no account, no analytics and no telemetry, and
it shows no ads. This applies to every browser it runs in, including Google Chrome and Microsoft
Edge.

## What it stores, and where

Everything stays in the browser profile on your device. Nothing is synced to an account.

- The profiles you create: their names, the header names and values you enter, and the sites
  they apply to.
- Which profiles are on, which one the editor shows, and whether the extension is paused.

**On disk** (`chrome.storage.local`) there is only an encrypted copy of the above. It is
encrypted with AES-256-GCM under a key derived from a passphrase you choose (PBKDF2-HMAC-SHA-256,
600 000 rounds, random salt). Neither the passphrase nor the key is stored.

**In memory** (`chrome.storage.session`), after you enter the passphrase, the browser holds the
key and a readable copy of the profiles, and the header rules made from them. All of that is
discarded when you lock the extension or close the browser, which is why the passphrase is asked
for again after every start.

Someone who can read the files of your browser profile therefore finds no header value in them,
only the encrypted copy, which is as hard to open as your passphrase is to guess.

Removing the extension deletes all of it.

## What it sends

Nothing. LibreHeaders makes no network request. Its content security policy allows none, so the
browser itself refuses any request from the extension's pages or its service worker; the
project's tests check this from both (see [docs/AUDIT.md](docs/AUDIT.md)). That policy does not
cover WebRTC or a page that the extension would open by itself: the code does neither, and the
project's audit fails if either is added.

A content security policy does not stop a link from being followed. The "About" view and the
line at the bottom of the editor link to this project's own pages: the source, the documents and
the list of issues. A link is followed only when you click it, it opens in a new tab, and it
carries nothing of yours. The audit holds the list of the addresses those links may lead to, and
fails if the code contains another.

The headers you configure are, of course, added to your own browser's requests to the sites
your profiles are for. That is the purpose of the extension, and it is the browser that sends
them.

## What it can see

One thing about your browsing, and only when you ask: the address of the tab that the toolbar
popup is opened over. The popup uses it to offer to add that site to a profile and to mark the
profiles that concern that tab. The address stays in the popup and is gone when it closes. It
is stored only if you add the site, and then as part of your encrypted profiles.

Nothing else. LibreHeaders does not observe requests or responses: it hands rules to the
browser, which applies them without involving the extension. It has no content scripts and does
not read pages, other tabs, history or cookies.

## Exported files

"Export" writes profiles, header values included, to a JSON file that you choose where to save.
That file is not encrypted. If a profile holds a token or a cookie, treat it like a password.

## Browser store policies

LibreHeaders' handling of information follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including its Limited Use requirements, and the
[Microsoft Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies).
In the stores' terms: the extension handles whatever you type into it, which can include
authentication information such as tokens or cookies, and it looks at the address of the current
tab while its popup is open. All of it is used only to build the header rules
you asked for, on your device, and it is encrypted wherever it is stored at rest. Nothing is
collected, sold, transferred to anyone, or used for advertising, profiling or any purpose
unrelated to editing headers.

## Changes to this policy

Any change is made in this file, in the public history of this repository.
