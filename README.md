# LibreHeaders

[![CI](https://github.com/francobep/libreheaders/actions/workflows/ci.yml/badge.svg)](https://github.com/francobep/libreheaders/actions/workflows/ci.yml)
[![CodeQL](https://github.com/francobep/libreheaders/actions/workflows/codeql.yml/badge.svg)](https://github.com/francobep/libreheaders/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/francobep/libreheaders/badge)](https://scorecard.dev/viewer/?uri=github.com/francobep/libreheaders)
[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)

An HTTP header editor for Chrome, Edge and other Chromium browsers, written to be read.

LibreHeaders adds, changes or removes request and response headers, on the sites you choose. It
is free software, has no dependencies and no build step. The
[`extension/`](extension) folder of this repository is, file for file, what runs in your browser.

## What it does

- Request and response headers with **Set**, **Append** and **Remove**; each row has its own
  on/off switch.
- **Profiles** are independent switches: any number of them can be on. Where two of them change
  the same header, the upper one in the list wins. The toolbar badge counts the changes that are
  live.
- **Every profile says where it applies.** A new profile sends nothing until you add a site or
  choose "Every site" on purpose. A site is a domain (subdomains included), a URL pattern or a
  regular expression. "Except domain" leaves a site out, and "Only from pages of" keeps only the
  requests that pages of a site make.
- **Test an address** tells you whether a profile changes anything there, and why: which row
  matches, or that the profile is off, paused or has no header yet.
- **It says what is going on.** The top of the page counts the headers being changed; a row
  that a higher profile overrules says so; a row the browser cannot apply says why.
- **The popup knows the tab it is over**: it says how many profiles change headers there, marks
  them, and adds the tab's site to a profile, or starts a profile for it, with one click.
- One switch at the top **pauses** everything.
- A **passphrase** of your choice encrypts your profiles before they are stored on the device. It
  is asked for each time the browser starts; until you enter it, no headers are changed.
- **Nothing is lost to a slip.** Removing a row or a profile offers "Undo"; erasing everything,
  the way out of a forgotten passphrase, asks for a word to be typed first.
- **Values that look like credentials show as dots** until you click in their box.
- **Export** and **Import** share profiles as JSON. Imported profiles are added switched off.
- **About**, in the full tab, lists what the extension does, what the browser keeps it from
  doing and what only its code keeps it from doing, where your data is,
  and where the source is. It can be read before you choose a passphrase.

Rows that the browser cannot apply are marked with the reason and left out; the rest of the
profile keeps working.

## Why you can check it yourself

People put access tokens and session cookies into a header editor. This one is built so that you
do not have to take anyone's word for what happens to them.

| What we say                                                                                       | What holds us to it                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What you read is what runs: no bundler, no minifier, no third-party code.                         | Releases are `extension/` zipped as it is. [`tools/verify.py`](tools/verify.py) compares any copy, even an installed one, with the source.                                                                                                                                                                          |
| It sends and fetches nothing. A request is refused by the browser itself.                         | The content security policy allows no request; the tests try from the page and from the service worker. What that policy does not cover (WebRTC, pages opened by code) the audit forbids. The one way out is a link that you click, and the audit holds the list of where links may lead: this project's own pages. |
| It never sees your traffic.                                                                       | It hands rules to the browser's `declarativeNetRequest` engine and registers no request listener. It does not have the `webRequest` permission.                                                                                                                                                                     |
| Your profiles are never on disk in a readable form.                                               | Stored as AES-256-GCM ciphertext; the key comes from your passphrase, which is not stored. The tests search every file of the browser profile.                                                                                                                                                                      |
| No telemetry, no analytics, no account. Header values never leave the device.                     | Nothing is sent, and the audit rejects synced storage.                                                                                                                                                                                                                                                              |
| Web pages cannot talk to it or load its files.                                                    | No content scripts, no web-accessible resources, no listener for outside messages. The audit rejects a manifest that adds one.                                                                                                                                                                                      |
| It cannot run code from a string, or turn a string into HTML.                                     | A strict content security policy and Trusted Types make the browser itself refuse. The tests try, and check that it does.                                                                                                                                                                                           |
| A profile sends nothing until you say where, and "every site" is never a fallback.                | A new profile has no site and installs no rule; neither does one whose sites or narrowing rows are all broken. Imported profiles arrive switched off. Tested.                                                                                                                                                       |
| It looks at the address of one tab only: the one its popup is opened over.                        | One `tabs.query` call in one file, pinned by the audit. The address is stored only when you add it as a site; a test checks that nothing is stored before.                                                                                                                                                          |
| It uses 18 browser API calls, and they are listed.                                                | The list is in [`tools/audit.py`](tools/audit.py). A new API, a new permission or a wider policy fails CI until the list is changed in review.                                                                                                                                                                      |
| Every release can be rebuilt by anyone, bit for bit, and is signed by the workflow that built it. | [`tools/package.py`](tools/package.py) is deterministic; releases carry a checksum and a build provenance attestation.                                                                                                                                                                                              |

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

| Permission                            | Why it is needed                                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `declarativeNetRequestWithHostAccess` | To give the browser the header rules. The browser applies them; the extension is not asked.                                                                |
| `storage`                             | To keep your profiles on this device only: encrypted on disk, readable in memory while unlocked.                                                           |
| Access to all sites (`<all_urls>`)    | The browser only changes headers for sites the extension has access to, and you choose them. It also lets the popup see the address of the tab it is over. |

[docs/PERMISSIONS.md](docs/PERMISSIONS.md) says exactly what each one is used for, and what it
would allow that LibreHeaders does not do.

## Good to know

- **The passphrase cannot be recovered.** It is not stored anywhere. If you forget it, the
  profiles have to be erased; an export made beforehand is the only backup.
- **After every browser start the profiles are locked**, and no header is changed until you enter
  the passphrase. That is the price of keeping header values off the disk.
- **The encryption is as strong as the passphrase.** Someone who copies your browser profile can
  try passphrases for as long as they like. Several unrelated words are a good choice. It needs
  at least 8 characters and takes up to 1000.
- **"Show" makes a passphrase readable on the screen** while you type it, and nowhere else: the
  box goes back to dots when the form is sent, and the tests check that a passphrase typed that
  way reaches no file.
- **Exported files are not encrypted.** They hold your header values as plain text; treat them
  like passwords.
- **Keep credentials on their sites.** A profile for "Every site" sends its headers everywhere;
  LibreHeaders warns when one of them looks like a credential.
- **A site says where a request goes, not who makes it.** If a profile adds a token for
  `api.example.com`, any page that makes your browser request `api.example.com` gets it attached.
  An "Only from pages of" row changes that: only requests made by pages of the site you name are
  changed. An address you type yourself then goes out unchanged too, because no page asked for it.
- **Where two profiles disagree, the upper one wins.** That holds for Set and Remove. Two Appends
  to the same header both apply, the upper profile's first.
- **Append counts matching rows.** If two site rows of one profile match the same request, an
  Append is applied twice. Keep the sites of such a profile from overlapping.
- **"Test an address" is a second opinion.** It follows the matching rules the browser documents,
  and the tests compare the two on a list of cases, but the browser is what decides.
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
