# LibreHeaders

[![CI](https://github.com/francobep/libreheaders/actions/workflows/ci.yml/badge.svg)](https://github.com/francobep/libreheaders/actions/workflows/ci.yml)
[![CodeQL](https://github.com/francobep/libreheaders/actions/workflows/codeql.yml/badge.svg)](https://github.com/francobep/libreheaders/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/francobep/libreheaders/badge)](https://scorecard.dev/viewer/?uri=github.com/francobep/libreheaders)
[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)

An HTTP header editor for Chrome, Edge and other Chromium browsers, written to be read.

LibreHeaders adds, changes or removes request and response headers, with profiles and URL
filters. It is free software, has no dependencies and no build step. The
[`extension/`](extension) folder of this repository is, file for file, what runs in your browser.

## What it does

- Request and response headers with **Set**, **Append** and **Remove**; each row has its own
  on/off switch.
- **Profiles**: one is active at a time. The toolbar badge shows how many header changes are live.
- **URL filters** limit a profile to a domain (subdomains included), a URL pattern, or a regular
  expression. With no filter, every request is changed.
- A global **Enabled** switch pauses everything.
- A **passphrase** of your choice encrypts your profiles before they are stored on the device. It
  is asked for each time the browser starts; until you enter it, no header is changed.
- **Export** and **Import** share profiles as JSON. Imported profiles are added, never activated
  for you.

Rows that the browser cannot apply are marked with the reason and left out; the rest of the
profile keeps working.

## Why you can check it yourself

People put access tokens and session cookies into a header editor. This one is built so that you
do not have to take anyone's word for what happens to them.

| What we say                                                                                       | What holds us to it                                                                                                                             |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| What you read is what runs: no bundler, no minifier, no third-party code.                         | Releases are `extension/` zipped as it is. [`tools/verify.py`](tools/verify.py) compares any copy, even an installed one, with the source.      |
| It cannot make a network request. Not "does not": cannot.                                         | The content security policy allows no connections, so the browser refuses. The tests try from the page and from the service worker.             |
| It never sees your traffic.                                                                       | It hands rules to the browser's `declarativeNetRequest` engine and registers no request listener. It does not have the `webRequest` permission. |
| Your profiles are never on disk in a readable form.                                               | Stored as AES-256-GCM ciphertext; the key comes from your passphrase, which is not stored. The tests search every file of the browser profile.  |
| No telemetry, no analytics, no account. Header values never leave the device.                     | No network, and the audit rejects synced storage.                                                                                               |
| Web pages cannot talk to it or load its files.                                                    | No content scripts, no web-accessible resources, no listener for outside messages. The audit rejects a manifest that adds one.                  |
| It cannot run code from a string, or turn a string into HTML.                                     | A strict content security policy and Trusted Types make the browser itself refuse. The tests try, and check that it does.                       |
| A header meant for one site does not silently spread to all of them.                              | A profile whose filters are all invalid installs no rules; imported profiles are never activated; unfiltered credentials get a warning. Tested. |
| It uses 16 browser API calls, and they are listed.                                                | The list is in [`tools/audit.py`](tools/audit.py). A new API, a new permission or a wider policy fails CI until the list is changed in review.  |
| Every release can be rebuilt by anyone, bit for bit, and is signed by the workflow that built it. | [`tools/package.py`](tools/package.py) is deterministic; releases carry a checksum and a build provenance attestation.                          |

If you want to review the code, start with [docs/AUDIT.md](docs/AUDIT.md): it gives a reading
order, says where each sensitive thing lives, and shows how to verify a release. The limits of
all this are written down too, in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Install

1. Get the code: clone this repository, or download and unzip a release archive from the
   [releases page](https://github.com/francobep/libreheaders/releases).
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the `extension/` folder (or the folder you unzipped).

It needs Chrome or Edge 120 or newer.

## Permissions

| Permission                            | Why it is needed                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `declarativeNetRequestWithHostAccess` | To give the browser the header rules. The browser applies them; the extension is not asked.      |
| `storage`                             | To keep your profiles on this device only: encrypted on disk, readable in memory while unlocked. |
| Access to all sites (`<all_urls>`)    | The browser only changes headers for sites the extension has access to, and you choose them.     |

[docs/PERMISSIONS.md](docs/PERMISSIONS.md) says exactly what each one is used for, and what it
would allow that LibreHeaders does not do.

## Good to know

- **The passphrase cannot be recovered.** It is not stored anywhere. If you forget it, the
  profiles have to be erased; an export made beforehand is the only backup.
- **After every browser start the profiles are locked**, and no header is changed until you enter
  the passphrase. That is the price of keeping header values off the disk.
- **The encryption is as strong as the passphrase.** Someone who copies your browser profile can
  try passphrases for as long as they like. Several unrelated words are a good choice.
- **Exported files are not encrypted.** They hold your header values as plain text; treat them
  like passwords.
- **Use a filter for anything secret.** Without one, a header goes to every site you visit.
  LibreHeaders warns when a header that looks like a credential has no filter.
- **A filter limits which requests are changed, not who causes them.** If a profile adds a token
  for `api.example.com`, any page that makes your browser request `api.example.com` gets it
  attached. Pause the profile, or switch to another, when you are not using it.
- **Removing a response header can remove a protection.** Taking away a site's
  `Content-Security-Policy` or `X-Frame-Options` does what it says, for every page that matches.
- **Append works on some request headers only.** Chrome appends to standard list headers such as
  `Accept`, `Cookie` or `User-Agent`; use Set for the others.

## Development

The extension needs nothing: edit a file, reload it in the browser. The checks need Python 3.10+
and Chrome or Edge; the linter, type checker and formatter need Node 24.

```sh
python3 tests/run.py                 # end-to-end tests in a real browser (--browser edge)
python3 tools/audit.py               # the security promises above, checked against the source
npm ci && npm run check              # ESLint, TypeScript (checks the JSDoc types), Prettier
python3 tools/package.py             # dist/libreheaders-<version>.zip, reproducible
```

`package.json` lists development tools only. Nothing from `node_modules` is ever part of the
extension. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/AUDIT.md](docs/AUDIT.md): how to review the code and verify a release
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md): what is defended, what is not, and why
- [docs/PERMISSIONS.md](docs/PERMISSIONS.md): every permission and every browser API in use
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit together
- [docs/RELEASING.md](docs/RELEASING.md): how a release is made
- [docs/STORE-SUBMISSION.md](docs/STORE-SUBMISSION.md): browser store requirements and form answers
- [PRIVACY.md](PRIVACY.md): what data is handled (none leaves your device)
- [SECURITY.md](SECURITY.md): how to report a vulnerability
- [CHANGELOG.md](CHANGELOG.md)

## Licence and origins

GPL-3.0-or-later; see [LICENSE](LICENSE).

LibreHeaders was written from scratch. It covers the core of what header editors such as
ModHeader do, and contains no code, names or artwork from them.
