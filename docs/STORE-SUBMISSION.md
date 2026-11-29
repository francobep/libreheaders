# Publishing to the browser stores

What the Chrome Web Store and Microsoft Edge Add-ons require of LibreHeaders, where each
requirement stands, and what to enter in the submission forms.

This was checked against the published policies on 2026-11-28. Policies change: read them again
before each submission ([Chrome Web Store program policies](https://developer.chrome.com/docs/webstore/program-policies/policies),
[Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies)).

## Requirements on the code and the package

All of these are met. The ones marked "audit" or "tests" are enforced by CI.

- **Manifest V3 with `name`, `version`, `description` and `icons`.** Name at most 75 characters,
  description at most 132, version made of numbers. Enforced by the audit.
- **A 128x128 PNG icon in the package.** Present, with transparent padding around the artwork as
  the image guidelines recommend.
- **No remotely hosted code.** Every script is in the package and loaded as a local module, and
  the extension's pages and worker can connect to nothing: the content security policy allows no
  connections. The links in "About" lead to the project's own pages and are followed only when
  clicked. Audit and tests.
- **Readable code.** Nothing is minified, bundled or obfuscated. Audit.
- **The narrowest permissions that work.** `declarativeNetRequestWithHostAccess` rather than
  `declarativeNetRequest`: it gives no power over sites the extension has no access to and adds
  no install warning of its own. See [PERMISSIONS.md](PERMISSIONS.md). Audit.
- **The designated API for the job.** Headers are changed only through `declarativeNetRequest`
  rules, never by intercepting requests.
- **Rules are declared in the extension, not imported remotely** (Edge policy 1.2). They are
  built on the device from what the user types.
- **A single purpose:** editing HTTP headers.
- **No `update_url` or `key` in the manifest** (Edge requires `update_url` to be absent). Audit.
- **No other browser named in the extension's name, description or interface** (Edge policy
  1.1.2). The interface says "the browser".
- **A zip with `manifest.json` at its root.** That is what `tools/package.py` builds. Upload the
  archive from the release page, not a new one (see [RELEASING.md](RELEASING.md)).
- **A published privacy policy.** [PRIVACY.md](../PRIVACY.md). Required by both stores because
  header values can be authentication information, even though they never leave the device.
- **User data is stored securely, encrypted at rest.** Profiles reach the disk only as
  AES-256-GCM ciphertext under a key derived from the user's passphrase; the passphrase and the
  key are not stored, and the readable copy and the header rules exist in memory only. Audit and
  tests. See "Decisions already made" below.
- **Minimum browser version 120.** Tested in current Chrome and Edge; older versions are
  untested.

## What to enter in the forms

**Single purpose.** "LibreHeaders adds, changes or removes HTTP request and response headers
on the sites the user chooses, according to profiles the user defines."

**Permission justifications.**

- `declarativeNetRequestWithHostAccess`: installs the header rules the user defines. The browser
  applies them; the extension does not observe requests.
- `storage`: keeps the user's profiles on the device.
- Host permission (all sites): the browser only changes headers for sites the extension has
  access to, and the user chooses the sites, profile by profile. It also lets the toolbar popup
  see the address of the tab it is opened over, to offer adding that site to a profile. No page
  content is read or changed, and the extension makes no network request.

**Remote code.** "No, I am not using remote code."

**Data use.** The extension stores what the user types, which can be authentication information
(tokens, cookies). It is stored on the device, encrypted with a passphrase only the user knows.
It is not transmitted, sold or used for anything but building the rules. Declare it rather than
answer "no data": the stores count data that is only stored locally. The popup also reads the
address of the current tab while it is open; that address is used on the device, is not kept,
and becomes part of the stored profiles only when the user adds the site. Whether a store's form
counts that as "web history" or "user activity" is for the publisher to read in the form's own
definitions at submission time; [PRIVACY.md](../PRIVACY.md) describes it either way.

**Privacy policy URL.** `https://github.com/francobep/libreheaders/blob/main/PRIVACY.md`

**Listing text.** Say plainly that it changes request and response headers on the sites the
user selects. Do not name other browsers in the Edge listing, and do not use other extensions'
names in either.

**Notes for reviewers.** On first use the extension asks for a passphrase: any 8 characters
will do, and it is asked for again after each browser start. A new profile is sent nowhere until
it has a site, so: open any page, click the toolbar button, press the button that reads "Add
this tab's site" with the site's name, and enter a request header `X-Test: 1`. Reload the page
and look at the request in the developer tools' network panel; switch "Active" off to undo. In
the full tab, "About" lists what the extension can and cannot do; its links go to the project's
pages and nothing is fetched from them.

**Listing text and images.** They are in [`store/`](../store/), ready to upload:

- `description.txt`: the long description. The short one is the manifest's `description`.
- `screenshot-1` to `screenshot-4`, 1280x800: Chrome asks for at least one and takes five;
  Edge takes the same size.
- `promo-small-440x280.png` and `promo-marquee-1400x560.png`: Chrome's promotional images. Both
  are optional, but a listing without the small one is shown after those that have it.
- `logo-300x300.png`: the square logo Edge asks for, drawn by `tools/make_icons.py`.

The screenshots are pictures of the real pages, taken from the released code with made-up
proxies and sites, and set on a background with a caption. Take them again when the interface
changes; `python3 tests/run.py --screenshots DIR` saves plain 1280x800 pictures of the pages to
start from.

## Decisions already made

**Profiles are encrypted with a passphrase, and readable in memory only.** Header values are
often tokens or cookies, and the stores have rules for storing them, as read on 2026-11-28:

- Chrome Web Store program policies: "Keep authentication information secure."
- Chrome's user data FAQ, question 9: "Extensions must transmit user data over a secure connection
  (e.g. HTTPS, WSS) and stored at rest using a strong encryption method such as RSA or AES."
- Edge Add-ons policy 1.2: extensions "must keep authentication information secure." Policy
  1.5.5: "Your extension must only use modern and secure cryptography methods to collect, store,
  or transmit personal information."

None of them says where an encryption key may be kept. Encrypting with a key kept in the same
browser profile would have met the letter of these rules without protecting much, and a header
editor cannot avoid the question by storing nothing: the header values are the product. So the
key is derived from a passphrase that is not stored anywhere (PBKDF2-HMAC-SHA-256, 600 000
rounds), the profiles are sealed with AES-256-GCM, and nothing readable is left on disk:

- the readable profiles and the key are in `chrome.storage.session`, which the browser keeps in
  memory;
- the header rules are session rules, also in memory; the browser would write dynamic rules to
  disk as plain text;
- every box of the editor opts out of the browser's saving of typed text, which would otherwise
  copy header values to the files tabs are restored from.

The cost is real and was accepted: the passphrase is asked for after every browser start, no
header is changed until it is entered, and a forgotten passphrase means erasing the profiles.
Please do not propose a key stored on the device, dynamic rules or an unencrypted mode without a
design that clearly meets the rules above. The limits of this design are in
[THREAT-MODEL.md](THREAT-MODEL.md).

Exported files are the user's own copy, made on request, and are not encrypted; the editor says
so next to the buttons.
