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

| Input                 | Enters through                       | First thing that happens to it                           |
| --------------------- | ------------------------------------ | -------------------------------------------------------- |
| Stored state          | `loadState()` in `lib/store.js`      | `normalizeState()`                                       |
| A file being imported | `importProfiles()` in `ui/editor.js` | Size limit, `normalizeProfiles()`; never activated       |
| What you type         | The editor                           | `compileRules()` validates each row before it is applied |

Web pages are not on this list because they have no way in: there are no content scripts, no
web-accessible resources and no message listener of any kind. Network responses are not on it
either, because the extension cannot make a request.

## Threats and defences

### Your header values are sent to someone

- **Defence:** the extension has no network access. Its content security policy contains no
  `connect-src`, so under `default-src 'none'` the browser refuses every `fetch`, `XMLHttpRequest`
  and `WebSocket` from its pages and from its service worker. This is enforced by the browser,
  not by the absence of code. The state is never written to synced storage.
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

- **Header values are stored unencrypted.** Browsers give extensions no secret store, so tokens
  and cookies sit in the extension's local storage and in exported files as plain text. Anyone
  who can read your browser profile, or an exported file, can read them.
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
- **Out of scope:** malware or another person with access to your browser profile, and bugs in
  the browser.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
