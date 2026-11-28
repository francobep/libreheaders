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
  the extension cannot reach the network at all. Audit and tests.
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
- **Minimum browser version 120.** Tested in current Chrome and Edge; older versions are
  untested.

## What to enter in the forms

**Single purpose.** "LibreHeaders adds, changes or removes HTTP request and response headers
according to profiles and URL filters the user defines."

**Permission justifications.**

- `declarativeNetRequestWithHostAccess`: installs the header rules the user defines. The browser
  applies them; the extension does not observe requests.
- `storage`: keeps the user's profiles on the device.
- Host permission (all sites): the browser only changes headers for sites the extension has
  access to, and the user chooses the sites through URL filters. No page content is read or
  changed, and the extension makes no network request.

**Remote code.** "No, I am not using remote code."

**Data use.** The extension stores what the user types, which can be authentication information
(tokens, cookies). It is not transmitted, sold or used for anything but building the rules.
Declare it rather than answer "no data": the stores count data that is only stored locally.

**Privacy policy URL.** `https://github.com/francobep/libreheaders/blob/main/PRIVACY.md`

**Listing text.** Say plainly that it changes request and response headers on the sites the
user selects. Do not name other browsers in the Edge listing, and do not use other extensions'
names in either.

**Notes for reviewers.** Add a request header `X-Test: 1`, open any page and look at the request
in the developer tools' network panel; switch "Enabled" off to undo.

**Images** (not in this repository yet). Chrome: at least one screenshot of 1280x800 or 640x400.
Edge: a square logo (300x300 recommended) and screenshots of 1280x800 or 640x480.
`python3 tests/run.py --screenshots DIR` saves 1280x800 screenshots of the real editor.

## Open question

**Must header values be encrypted at rest?** The Chrome policy says to handle authentication
information securely; its FAQ goes further and says user data must be stored with strong
encryption, and the Edge policy asks for secure cryptography when storing personal information.
LibreHeaders stores what the user types in the extension's local storage, unencrypted, like
other header editors. Encrypting that copy would not change much: the browser keeps the installed
header rules, values included, in its own unencrypted storage, which an extension cannot
control. This is documented in the README and in [THREAT-MODEL.md](THREAT-MODEL.md). It is the
publisher's call whether to raise it with the stores before submitting.
