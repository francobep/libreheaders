# Threat model

What LibreHeaders protects, from whom, how, and where the protection stops. Each defence names
the code that implements it and the check that would notice if it broke, so that nothing here has
to be taken on trust.

## What is worth protecting

1. **The header values you enter.** They are often credentials: bearer tokens, API keys, session
   cookies.
2. **Where those headers go.** A token for one service must not be sent to another.
3. **The protections of the sites you visit.** Response headers such as
   `Content-Security-Policy` are part of a site's defences, and this tool can remove them.
4. **The code itself.** What is installed must be what is published here.

## Where input comes from

The extension treats all of these as untrusted:

| Input                 | Enters through                       | First thing that happens to it                                   |
| --------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| The vault on disk     | `unlock()` in `lib/store.js`         | `normalizeVault()`, authenticated decryption, `normalizeState()` |
| What is in memory     | `readSession()` in `lib/store.js`    | `normalizeUnlocked()`, `normalizeState()`                        |
| A file being imported | `importProfiles()` in `ui/editor.js` | Size limit, `normalizeProfiles()`; never activated               |
| What you type         | The editor                           | `compileRules()` validates each row before it is applied         |

Web pages are not on this list because they have no way in: there are no content scripts, no
web-accessible resources and no message listener of any kind. Network responses are not on it
either, because the extension cannot make a request.

## Threats and defences

### Someone reads the files of your browser profile

A stolen or shared computer, a backup, a disk image, another program that reads your files.

- **Defences:**
  - Profiles reach the disk only as a vault: AES-256-GCM under a 256-bit key that PBKDF2-HMAC-SHA-256
    derives from your passphrase (600 000 rounds, 16 random bytes of salt, 12 fresh random bytes of
    nonce for every write). All of it is in [`lib/vault.js`](../extension/lib/vault.js) and uses
    the browser's Web Crypto; the extension implements no cryptography of its own.
  - The passphrase is not stored. The key and the readable profiles are kept in
    `chrome.storage.session`, which the browser holds in memory and discards when it closes.
  - The header rules are _session_ rules of `declarativeNetRequest`, which the browser also keeps
    in memory only. (It writes the other kind, dynamic rules, to disk as plain text.)
  - Every box of the editor sets `autocomplete="off"`. Without it the browser copies what is typed
    into a tab to the files it restores closed tabs from.
  - A stored vault that was altered does not open (AES-GCM authenticates it), and one that asks
    for a weaker key derivation or is malformed is refused before any key is derived.
- **Checked by:** tests "no part of the profile can be read in any file of the browser profile"
  and "...nor once the browser is closed", which search every file for the profile's name, a
  header name, a request and a response header value and a filter; "after a restart the editor
  only asks for the passphrase", "...nothing is in memory and no rule is installed", "no rule is
  in the rule store that the browser keeps on disk", "every box of the editor opts out of the
  browser's saving of typed text", "a vault that was altered on disk does not open" and "a stored
  vault that asks for a weaker key, or is malformed, is refused"; the audit section "encryption
  at rest" (one write to disk, one file with cryptography, the algorithms, the rounds).

### Your header values are sent to someone

- **Defence:** the extension has no network access. Its content security policy contains no
  `connect-src`, so under `default-src 'none'` the browser refuses every `fetch`, `XMLHttpRequest`
  and `WebSocket` from its pages and from its service worker. This is enforced by the browser,
  not by the absence of code. Nothing is ever written to synced storage.
- **Checked by:** tests "the extension's pages cannot make network requests" and "the service
  worker cannot make network requests"; the audit (content security policy, no `fetch` anywhere).

### The extension watches your traffic

- **Defence:** it cannot. It does not have the `webRequest` permission and registers no request
  listener. Rules are declarative: the browser matches and applies them without telling the
  extension.
- **Checked by:** the audit (permissions, API list).

### A credential reaches a site it was not meant for

- **Defences:**
  - A profile whose URL filters are all invalid installs no rules. It never falls back to "every
    site" (`collectConditions()` in `lib/rules.js`).
  - Imported profiles are added to the list but never activated, so headers from a file do not
    start flowing until you choose that profile.
  - When a request header that looks like a credential has no URL filter, the editor says so.
  - Only one profile is active at a time, and one switch pauses everything.
- **Checked by:** tests "a profile whose only filter is broken changes nothing (never falls back
  to all URLs)", "import adds the profiles without replacing or activating anything", "a
  credential sent to every site is pointed out" and "pausing stops every change".

### A header value smuggles in another header

- **Defence:** header names must be HTTP tokens (letters, digits and a fixed set of symbols), and
  values may not contain line breaks or NUL. Rows that fail are left out and flagged. The browser
  validates rules again when they are installed.
- **Checked by:** test "header names or values with line breaks never become rules".

### Hostile data becomes code (injection)

Hostile data could arrive in a file someone sent you, or in storage.

- **Defence:** the pages never parse HTML from a string. All nodes are built by `h()` in
  [`lib/dom.js`](../extension/lib/dom.js), which sets text as text and refuses any property outside
  a short allow-list. The content security policy turns on Trusted Types with no policy defined,
  so the browser itself throws if any code assigns a string to `innerHTML` or a similar sink, and
  it allows no inline script, no `eval` and no script from outside the package.
- **Checked by:** tests "the DOM builder refuses properties that could carry markup", "Trusted
  Types: the browser itself rejects HTML from a string", "the browser refuses to run code built
  from a string" and "untrusted profiles are normalised"; the linter and audit rules against
  `innerHTML`, `eval` and friends.

### The extension does more than change headers

- **Defence:** the only rule action in the code is `modifyHeaders`; nothing blocks or redirects.
- **Checked by:** test "every installed rule only modifies headers".

### The published extension is not this source

- **Defence:** there is no build: the release archive is the `extension/` folder. It is built by
  the release workflow from the tagged commit, is reproducible bit for bit, and carries a build
  provenance attestation. `tools/verify.py` compares a release archive or an installed copy with a
  checkout.
- **Checked by:** CI job "Reproducible package". See [AUDIT.md](AUDIT.md) for the commands.

### A dependency or a build tool is compromised

- **Defence:** the extension has no dependencies. The development tools (linter, type checker,
  formatter) never touch what ships; they are pinned by `package-lock.json` and installed without
  running install scripts. GitHub Actions are pinned to full commit hashes, and workflows run with
  read-only tokens unless a job states otherwise.
- **Checked by:** OpenSSF Scorecard and Dependabot.

## Known limits

These are real, and worth knowing before you rely on LibreHeaders.

- **The vault is as strong as your passphrase.** Someone who has a copy of your browser profile
  can try passphrases without limit, at the cost of 600 000 hash computations per guess. A short
  or common passphrase will be found; several unrelated words will not. The extension asks for at
  least 8 characters and cannot judge more than that.
- **Unlocked means readable in memory.** While the profiles are unlocked, the key, the profiles
  and the header rules are in the browser's memory. A program running as you, a debugger or a
  memory dump can read them, and the operating system may write memory to disk (swap,
  hibernation, crash reports). Lock the extension, or close the browser, when you stop using a
  profile that holds a credential.
- **Closing a window is not always closing the browser.** The profiles stay unlocked for as long
  as the browser keeps running, which on some systems it does after its last window is closed.
  Use the Lock button when in doubt.
- **A forgotten passphrase cannot be recovered.** It is not stored, so nobody can reset it. The
  only way forward is to erase the profiles.
- **Locked means off.** After every browser start no header is changed until you enter the
  passphrase.
- **Exported files are plain text.** "Export" writes header values to a file that is not
  encrypted. Anyone who can read that file can read them.
- **Once a header is part of a request it is out of the extension's hands.** The server receives
  it, and whatever logs or stores requests on the way (a proxy, the developer tools, another
  extension that can see requests) sees it too.
- **A filter limits which requests are changed, not who causes them.** If the active profile adds
  an `Authorization` header for `api.example.com`, that header is attached to every request your
  browser makes to `api.example.com`, including one triggered by an unrelated page you happen to
  have open. Keep credential profiles paused or inactive when you are not using them.
- **With no filter, every request is changed.** That is the tool working as designed. The editor
  says so, and warns for headers that look like credentials, but it does not stop you.
- **Removing response headers removes protections.** Deleting `Content-Security-Policy`,
  `X-Frame-Options` or CORS headers weakens the sites that match, for as long as the profile is
  active.
- **Broad host permission.** Access to all sites is needed for header rules to apply wherever you
  point them (see [PERMISSIONS.md](PERMISSIONS.md)). What keeps it in check is the content
  security policy and the pinned API list.
- **Other extensions.** Another extension with header rules can change the same headers; which
  rule wins is decided by the browser.
- **Out of scope:** malware or another person with access to your browser while it is unlocked,
  and bugs in the browser.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
