# Auditing LibreHeaders

This guide is for someone who wants to check LibreHeaders rather than trust it. It gives a
reading order, says where every sensitive operation lives, and shows how to confirm that a
release or an installed copy is the code in this repository.

The extension is small on purpose: thirteen JavaScript files with no dependencies. Reading all
of it takes a few hours.

## 1. Run the checks

```sh
python3 tools/audit.py     # the promises in the README, checked against the source
python3 tests/run.py       # the real extension in a real browser, against a local server
```

Neither needs anything installed besides Python 3.10+ and Chrome or Edge. `tools/audit.py` is
about 400 lines of standard-library Python; read it first, because the rest of this guide leans
on it. Its `POLICY` block at the top is the extension's whole reach on one screen: permissions,
content security policy, every browser API call, the one write to disk, the cryptography and the
addresses a link may lead to.

## 2. Read the code in this order

| File                      | What to look for                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `extension/manifest.json` | Permissions and the content security policy. Compare with [PERMISSIONS.md](PERMISSIONS.md).                        |
| `extension/lib/model.js`  | `normalizeState()` and `normalizeProfiles()`: how untrusted data is cleaned.                                       |
| `extension/lib/rules.js`  | `compileRules()`: the only place rules are made. Note every case in which a profile gets no rule at all.           |
| `extension/lib/match.js`  | The editor's own answer to "would this apply?". It decides nothing; the browser does.                              |
| `extension/lib/vault.js`  | The key derivation and the encryption: algorithms, parameters, where the random bytes come from.                   |
| `extension/lib/store.js`  | What is on disk and what is in memory only. `persist()` is the one write to disk.                                  |
| `extension/background.js` | `apply()`: the only place the vault is written and rules are installed. Short.                                     |
| `extension/lib/dom.js`    | `h()` and its property allow-list: the reason there is no HTML injection. `link()`: the only way to make a link.   |
| `extension/lib/links.js`  | Every address a link leads to. `extension/lib/icons.js` next to it holds the drawings of the icons: data, no code. |
| `extension/ui/gate.js`    | The passphrase forms: what happens to a passphrase after it is typed, and while "Show" is on.                      |
| `extension/ui/editor.js`  | `importProfiles()`: what an imported file can and cannot do. `readTabUrl()`: the one look at a tab.                |
| `extension/ui/words.js`   | The sentences of the editor. `extension/ui/about.js` is the "About" view: check each claim it makes.               |

## 3. Where the sensitive operations are

Each of these exists in exactly one place.

| Operation                | Location                             | What to confirm                                                                                                                            |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Network request          | Nowhere                              | No `fetch` in the code, and no `connect-src` in the content security policy                                                                |
| Linking out              | `link()` in `lib/dom.js`             | `https://` only, new tab, no referrer; every call passes one of `LINKS`, and `lib/links.js` matches the policy                             |
| Making rules             | `compileRules()` in `lib/rules.js`   | Only `modifyHeaders`; names and values validated; no site, broken sites or a broken narrowing row match nothing                            |
| Installing rules         | `replaceRules()` in `background.js`  | The only call to `updateSessionRules`; there is no `updateDynamicRules`                                                                    |
| Reading a file from disk | `importProfiles()` in `ui/editor.js` | A `.json` name, a size limit, then normalisation; profiles are added switched off                                                          |
| Looking at a tab         | `readTabUrl()` in `ui/editor.js`     | The only `chrome.tabs` call; popup only; the address is kept in a variable and never stored by itself                                      |
| Writing to disk          | `persist()` in `lib/store.js`        | The only `storage.local.set`, and what it writes is the output of `seal()`                                                                 |
| Cryptography             | `lib/vault.js`                       | AES-GCM and PBKDF2 from Web Crypto, 600 000 rounds, `crypto.getRandomValues` for salt and nonce                                            |
| Handling the passphrase  | `ui/gate.js`, `lib/store.js`         | It goes to `createKey()` or `deriveKey()` and nowhere else; it is never stored; a shown box opts out of the browser's saving of typed text |
| Keeping readable data    | `lib/store.js`                       | `storage.session` only: the key, the profiles, the status, the popup's note that asks for "About"                                          |

Useful searches:

```sh
grep -rn "fetch(" extension/                 # no result
grep -rn "storage.local.set" extension/      # one result: the vault
grep -rn "crypto\." extension/               # lib/vault.js, and the ids in lib/model.js
grep -rn "https\?://" extension/ --include=*.js   # lib/links.js, the SVG name in lib/dom.js, examples in texts
grep -rnE "chrome\.[a-zA-Z.]+" extension/ -o | sort | uniq -c   # the API surface
grep -n "content_security_policy" -A2 extension/manifest.json
```

### Does the audit catch what it says?

[`tests/audit_catches.py`](../tests/audit_catches.py) answers that. It copies the project, makes
one forbidden change at a time (a WebRTC connection, a link under another name, a click on a
link, the extension API reached through an alias, one more permission, and some thirty others),
and expects the audit to fail every time. CI runs it on every change, so a hole in the audit is
itself a failure.

## 4. Things you should not find

`tools/audit.py` fails on any of these, and the linter (`eslint.config.js`) has matching rules:

- `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`
- `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `RTCPeerConnection`
- a link to an address that is not in the policy's list, a call of `link()` with anything but one
  of `LINKS`, or another way to leave a page: an assignment to `href`, `window.open`, a change of
  `location`; `link()` or the list of addresses under another name; a click made by the code
  anywhere but in the three places the policy lists (the file picker, a download, "Undo")
- the extension API written any other way than `chrome.name` (an alias, a computed name), which
  would hide a call from the list of APIs
- a browser API in the policy that [PERMISSIONS.md](PERMISSIONS.md) does not list, or the reverse
- `chrome.webRequest`, `chrome.scripting`, `chrome.cookies`, or any use of `chrome.tabs` other
  than the one `tabs.query` in `ui/editor.js`
- `chrome.storage.sync`, `localStorage`, `document.cookie`
- `updateDynamicRules` (the browser writes dynamic rules to disk as plain text)
- `crypto.subtle` outside `lib/vault.js`, an algorithm other than AES-GCM, PBKDF2 and SHA-256, or
  `Math.random`
- a second `chrome.storage.local.set`, or one that writes anything but the sealed vault
- dynamic `import()`, or an import from anywhere but this folder
- inline scripts, inline styles or event-handler attributes in the HTML files
- content scripts, web-accessible resources or outside messaging in the manifest
- a file that is not readable source, an icon or the licence; a line over 160 characters

## 5. Confirm that a release is this source

A release archive is the `extension/` folder of its tag, zipped with no step in between.

```sh
git clone https://github.com/francobep/libreheaders && cd libreheaders
git checkout v1.2.3                             # the version you want to check

python3 tools/verify.py libreheaders-1.2.3.zip  # file by file against extension/
python3 tools/package.py                        # rebuild it; prints the checksum
sha256sum libreheaders-1.2.3.zip                # must print the same one

gh attestation verify libreheaders-1.2.3.zip --repo francobep/libreheaders
```

The last command checks the build provenance: a signed statement, recorded in a public
transparency log, that this exact file was produced by this repository's release workflow from
that commit. Release tags and the commits on `main` are signed as well; GitHub marks them
"Verified".

## 6. Confirm that what is installed is this source

Find the extension's id and version on `chrome://extensions`, then point the verifier at the
folder the browser keeps it in:

```sh
python3 tools/verify.py ~/.config/google-chrome/Default/Extensions/<id>/<version>_0
```

(On macOS the profile is under `~/Library/Application Support/Google/Chrome`, on Windows under
`%LOCALAPPDATA%\Google\Chrome\User Data`.) A browser store adds a `_metadata/` folder and the
`update_url` and `key` entries of `manifest.json`; the verifier sets those aside and reports any
other difference.

If you loaded the extension unpacked from a checkout, there is nothing to verify: the browser is
running the files you are reading.

## 7. What the automated checks do not cover

Be aware of the gaps:

- Tests run on Linux, in Chrome and Edge, over plain `http://` to a local server. The rules are
  the same for `https://`, but that path is not exercised.
- The search for readable profile data covers the files of the browser profile on Linux, while
  the browser runs and after it is closed. Other systems keep the same data under other names;
  that is not exercised. Memory, swap and hibernation files are outside what a test can search.
- The address tester (`lib/match.js`) is compared with the browser on sixteen pairs of a site
  row and a request. That shows the two agree on the documented rules, not on every pattern.
- What "Only from pages of" does on navigations (a typed address is not changed, a followed link is)
  is what Chrome and Edge 158 were seen to do in the tests; the browser's documentation only
  says that the row is matched against the request's initiator.
- After the restart in the tests the extension is loaded again, because a profile does not keep
  an extension that was loaded through the debugging pipe. An installed extension is started by
  the browser instead; both paths run the same `apply()`.
- The pages were looked at in screenshots, light and dark, and their contrast was computed from
  the colours in `lib/base.css`. No screen reader was run against them, and the list of header
  names that a name box suggests was linked but not seen open.
- "About" is checked for its version, its links and the presence of its statements. That each
  statement is true is what the rest of the tests and the audit are for; nothing ties a sentence
  to its check automatically.
- No test measures how long guessing a passphrase takes. The cost per guess is the 600 000
  rounds; the rest is the passphrase.
- Resource types other than page loads and `fetch` requests (images, WebSockets and so on) are
  listed in every rule but not individually tested.
- The limits listed in [THREAT-MODEL.md](THREAT-MODEL.md) are design limits; no check removes
  them.
