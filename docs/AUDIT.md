# Auditing LibreHeaders

This guide is for someone who wants to check LibreHeaders rather than trust it. It gives a
reading order, says where every sensitive operation lives, and shows how to confirm that a
release or an installed copy is the code in this repository.

The extension is small on purpose: six JavaScript files with no dependencies. Reading all of it
takes a couple of hours.

## 1. Run the checks

```sh
python3 tools/audit.py     # the promises in the README, checked against the source
python3 tests/run.py       # the real extension in a real browser, against a local server
```

Neither needs anything installed besides Python 3.10+ and Chrome or Edge. `tools/audit.py` is
under 300 lines of standard-library Python; read it first, because the rest of this guide leans
on it. Its `POLICY` block at the top is the extension's whole reach on one screen: permissions,
content security policy and every browser API call.

## 2. Read the code in this order

| File                      | What to look for                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `extension/manifest.json` | Permissions and the content security policy. Compare with [PERMISSIONS.md](PERMISSIONS.md).      |
| `extension/lib/model.js`  | `normalizeState()` and `normalizeProfiles()`: how untrusted data is cleaned.                     |
| `extension/lib/rules.js`  | `compileRules()`: the only place rules are made. Note what happens when every filter is invalid. |
| `extension/background.js` | `apply()`: the only place rules are installed. Short.                                            |
| `extension/lib/dom.js`    | `h()` and its property allow-list: the reason there is no HTML injection.                        |
| `extension/lib/store.js`  | Storage reads; nothing is used before it is normalised.                                          |
| `extension/ui/editor.js`  | `importProfiles()`: what an imported file can and cannot do.                                     |

## 3. Where the sensitive operations are

Each of these exists in exactly one place.

| Operation                | Location                             | What to confirm                                                                       |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------- |
| Network request          | Nowhere                              | No `fetch` in the code, and no `connect-src` in the content security policy           |
| Making rules             | `compileRules()` in `lib/rules.js`   | Only `modifyHeaders`; names and values validated; broken filters match nothing        |
| Installing rules         | `apply()` in `background.js`         | The only calls to `updateDynamicRules`                                                |
| Reading a file from disk | `importProfiles()` in `ui/editor.js` | Size limit, then normalisation; profiles are added, never activated                   |
| Storing header values    | `flush()` in `ui/editor.js`          | `storage.local` only (the one other write is the first-run default in `lib/store.js`) |

Useful searches:

```sh
grep -rn "fetch(" extension/                 # no result
grep -rnE "chrome\.[a-zA-Z.]+" extension/ -o | sort | uniq -c   # the API surface
grep -n "content_security_policy" -A2 extension/manifest.json
```

## 4. Things you should not find

`tools/audit.py` fails on any of these, and the linter (`eslint.config.js`) has matching rules:

- `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`
- `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`
- `chrome.webRequest`, `chrome.tabs`, `chrome.scripting`, `chrome.cookies`
- `chrome.storage.sync`, `localStorage`, `document.cookie`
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
- Resource types other than page loads and `fetch` requests (images, WebSockets and so on) are
  listed in every rule but not individually tested.
- The limits listed in [THREAT-MODEL.md](THREAT-MODEL.md) are design limits; no check removes
  them.
