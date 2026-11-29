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

| Input                                  | Enters through                       | First thing that happens to it                                              |
| -------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------- |
| The vault on disk                      | `unlock()` in `lib/store.js`         | `normalizeVault()`, authenticated decryption, `normalizeState()`            |
| What is in memory                      | `readSession()` in `lib/store.js`    | `normalizeUnlocked()`, `normalizeState()`                                   |
| A file being imported                  | `importProfiles()` in `ui/editor.js` | Size limit, `normalizeProfiles()`; switched off                             |
| The address of the tab under the popup | `readTabUrl()` in `ui/editor.js`     | Parsed as an address; kept in the page, stored only as a site the user adds |
| What you type                          | The editor                           | `compileRules()` validates each row before it is applied                    |

Web pages are not on this list because they have no way in: there are no content scripts, no
web-accessible resources and no message listener of any kind. Network responses are not on it
either, because the extension's pages and its worker cannot make a request.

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
    into a tab to the files it restores closed tabs from. That includes a passphrase box while
    "Show" is on: for that time it is a text box, and it opts out before it becomes one
    (`passphraseField()` in [`ui/gate.js`](../extension/ui/gate.js)).
  - A stored vault that was altered does not open (AES-GCM authenticates it), and one that asks
    for a weaker key derivation or is malformed is refused before any key is derived.
- **Checked by:** tests "no part of the profile can be read in any file of the browser profile"
  and "...nor once the browser is closed", which search every file for the profile's name, a
  header name, a request and a response header value and a filter; "after a restart the editor
  only asks for the passphrase", "...nothing is in memory and no rule is installed", "no rule is
  in the rule store that the browser keeps on disk", "every box of the editor opts out of the
  browser's saving of typed text", '...nor the passphrase that is on the screen with "Show" on',
  "no passphrase that was typed is in any file", "a vault that was altered on disk does not open"
  and "a stored vault that asks for a weaker key, or is malformed, is refused"; the audit section
  "encryption at rest" (one write to disk, one file with cryptography, the algorithms, the
  rounds).

### Your header values are sent to someone

- **Defences:**
  - The extension's pages and its service worker cannot make a request. The content security
    policy contains no `connect-src`, so under `default-src 'none'` the browser refuses every
    `fetch`, `XMLHttpRequest` and `WebSocket` from them, and loads no image, style or script from
    outside the package. This part is enforced by the browser, not by the absence of code.
    Nothing is ever written to synced storage.
  - A content security policy does not cover WebRTC: a page of an extension can open such a
    connection, and there is no setting by which an extension can forbid it to itself. Here the
    defence is the code alone. Nothing in LibreHeaders uses WebRTC, and the audit and the linter
    fail if anything does.
  - A content security policy does not stop navigation either, so links are the one way out,
    and they are pinned. Only `link()` in [`lib/dom.js`](../extension/lib/dom.js) can make one;
    it accepts `https://` addresses only, opens them in a new tab and sends no referrer. Every
    address is in [`lib/links.js`](../extension/lib/links.js), all of them pages of this
    project, and the audit holds the same list. A link is followed when a person clicks it. The
    code itself clicks in three places, none of them a link (the file picker, the download of
    an exported file, and "Undo" on Ctrl+Z); the audit holds that count, and fails if the code
    clicks anywhere else, opens a window or changes the address of a page.
- **Checked by:** tests "the extension's pages cannot make network requests", "the service
  worker cannot make network requests" and "every link in the pages is https, opens in a new tab,
  tells the site nothing, and is on the list"; the audit (content security policy, no `fetch`
  anywhere, no WebRTC, "the pages link only to the addresses in the policy", "every link out of
  the extension is one of those", "only the DOM builder can make a link or open a window", "the
  code clicks nothing but what the policy lists", "link() and the list of addresses go by no
  other name"); and `tests/audit_catches.py`, which plants each forbidden thing in a copy of the
  project and checks that the audit fails.

### The extension watches your traffic

- **Defence:** it cannot. It does not have the `webRequest` permission and registers no request
  listener. Rules are declarative: the browser matches and applies them without telling the
  extension.
- **Checked by:** the audit (permissions, API list).

### The extension learns what you browse

- **Defence:** it looks at one address: that of the tab its popup is opened over, when you open
  the popup (`readTabUrl()` in [`ui/editor.js`](../extension/ui/editor.js), the only use of
  `chrome.tabs`). The address is used to offer that site and to mark the profiles that concern
  the tab. It stays in the popup's memory and is written nowhere, unless you add the site to a
  profile. The editor opened in a tab of its own does not ask at all.
- **Checked by:** the audit ("one file asks which tab is in front, and only that"; `tabs.query`
  is the one `tabs` call on the API list); tests "...while the tab's address is stored nowhere"
  and "away from a web page it offers no site and marks no profile".

### A credential reaches a site it was not meant for

- **Defences:**
  - A profile says where it applies before anything else, and a new one applies nowhere: it has
    no site, so it installs no rule.
  - "Every site" is only ever a choice made by hand (the profile's `scope`), never a fallback. A
    profile whose sites are all invalid, switched off or blank installs no rules, and so does one
    with a row that was meant to narrow it and cannot be used (`collectConditions()` in
    `lib/rules.js`).
  - An "Only from pages of" row limits a profile to the requests that pages of the named sites make,
    so that another page cannot have the credential attached by asking for the same address.
  - Imported profiles arrive switched off, and so does the copy when a profile is duplicated.
  - When a request header that looks like a credential is in a profile for every site, the
    editor says so.
  - Each profile has its own switch, and one switch pauses everything.
  - The popup's button that adds the site of the tab it is over says which site, and adds it to
    the profile that is shown; it is not the highlighted button of the page.
- **Checked by:** tests "a new profile says that it is applied nowhere" and "...so it installs no
  rule and its header goes nowhere"; '"Every site" is chosen by hand, and only then does the
  header go everywhere'; "a profile whose only filter is broken changes nothing (never falls back
  to all URLs)"; "a profile whose sites are all switched off or blank applies nowhere either"; "a
  row that narrows a profile and cannot be used leaves it applied nowhere, never wider"; '"Only
  from pages of": a request a page of that site makes is changed, the same from another page is
  not'; "import adds the profiles, switched off, and leaves the others as they were"; "a
  credential sent to every site is pointed out" and "pausing stops every profile".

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

### A header value is read off the screen

- **Defence:** the value of a header whose name looks like a credential (`Authorization`,
  `Cookie`, `Set-Cookie`, or a name with "auth", "token", "key", "secret" or "passw" in it) is
  drawn as dots until its box has the keyboard (`looksLikeCredential()` in `lib/rules.js`, and a
  style rule). Passphrase boxes show dots unless "Show" is pressed, and go back to dots when the
  form is sent.
- **Checked by:** tests "the value of a header that looks like a credential shows as dots" and
  "...until its box is used".
- **Limit:** this is against a glance, not against someone at your keyboard: clicking in the box
  shows the value, and it can be copied either way.

### Something is removed by mistake

- **Defence:** removing a row or deleting a profile can be undone until the next edit; several
  removals in a row are taken back together, and what was removed is kept in the page's memory
  for that time and nowhere else. The second half of a double click, and a key held down, remove
  nothing more. Erasing everything, which cannot be undone, works only after the word ERASE is
  typed.
- **Checked by:** tests "a row is removed at once", '...and "Undo", here with Ctrl+Z, puts it
  back where it was', "two rows removed one after the other are offered back as one", "the
  second half of a double click removes nothing more, nor does a key held down", '"Undo" puts
  the profile back where it was, selected' and "erasing does nothing until the word ERASE is
  typed".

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
  least 8 characters and cannot judge more than that. It takes up to 1000 and says so when one is
  longer, rather than cutting it short.
- **The passphrase is normalised before the key is made.** The same passphrase can be typed as
  different sequences of code points, depending on the keyboard and the system: an accented
  letter as one character or as a letter and a combining accent, for instance. So that it opens
  the vault either way, it is put in Unicode form NFKC first (`derive()` in `lib/vault.js`). The
  cost is that passphrases which differ only in such forms count as the same one.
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
- **A site says where a request goes, not who makes it.** If a profile adds an `Authorization`
  header for `api.example.com`, that header is attached to every request your browser makes to
  `api.example.com`, including one triggered by an unrelated page you happen to have open. An
  "Only from pages of" row closes that: only requests made by pages of the sites it names are
  changed. What it does not close: a page of such a site that is itself made to ask (by a script injected
  into it, for instance), and a link on such a page, which counts as that page asking. With such
  a row, an address you type or open from a bookmark is not changed either. Switch credential
  profiles off when you are not using them.
- **A profile for every site changes every request.** That is the tool working as designed when
  you choose it. The editor says so, and warns for headers that look like credentials, but it
  does not stop you.
- **Order decides between profiles.** When two profiles that are on change the same header of a
  request, the upper one in the list wins for Set and Remove; two Appends both apply.
- **Append counts matching rows.** Each URL pattern and each regular expression of a profile is a
  rule of its own, and so are all its domains together. If two of them match the same request, an
  Append is applied twice. The editor says so when a profile with an Append has several sites.
- **"Test an address" is not the browser.** It follows the matching rules the browser documents,
  and the tests compare it with the browser on a list of sites and requests, but only the browser
  decides. A regular expression written for the browser's engine (RE2) that the page's own engine
  cannot run is reported as "cannot tell".
- **Removing response headers removes protections.** Deleting `Content-Security-Policy`,
  `X-Frame-Options` or CORS headers weakens the sites that match, for as long as the profile is
  active.
- **Broad host permission.** Access to all sites is needed for header rules to apply wherever you
  point them (see [PERMISSIONS.md](PERMISSIONS.md)). What keeps it in check is the content
  security policy and the pinned API list.
- **Links leave the extension.** A link in "About" opens a page of this project on its host. That
  host then sees what any site sees of a visitor; the link itself carries no referrer and nothing
  from your profiles.
- **Other extensions.** Another extension with header rules can change the same headers; which
  rule wins is decided by the browser.
- **Out of scope:** malware or another person with access to your browser while it is unlocked,
  and bugs in the browser.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
