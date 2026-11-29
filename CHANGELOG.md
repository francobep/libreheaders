# Changelog

All notable changes to LibreHeaders are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public version.

### Added

- Request and response headers with Set, Append and Remove, each row with its own switch.
- Profiles as independent switches: any number can be on, the upper one wins where two disagree,
  and a toolbar badge counts the live header changes.
- "Applies to" for every profile: only the sites it lists, by domain, URL pattern or regular
  expression, or every site. Rows that leave a domain out, and rows that keep only the requests
  that pages of a site make.
- "Test an address", which says whether a profile changes anything there and why: the row that
  matches, or that the profile is off, paused or has no header yet.
- A count of the headers being changed at the top of the page, a line under each row that a
  higher or lower profile also changes, and a line at the bottom when a change is saved.
- A popup that says how many profiles change headers on the tab it is over, marks them, and adds
  that tab's site to a profile, or starts a profile for it, with one click.
- A switch that pauses every change.
- The same editor as a toolbar popup and as a full tab, with suggestions for header names. The
  tab has two more views: "Backup and passphrase", and "About", which lists what the extension
  does, what the browser keeps it from doing, what only its code keeps it from doing, where
  the data is, and where the source is.
- Export and import of profiles as JSON.
- A passphrase, chosen on first use and asked for after every browser start, with a button to
  lock, a form to change it, and a way to erase everything when it is forgotten, which asks for
  a word to be typed first. A button shows the passphrase while it is typed.
- "Undo" after removing a row or deleting a profile, until the next edit; several removals in a
  row are taken back together.
- Its own icons, drawn for this project, and a light and a dark theme with checked contrast.

### Security

- Profiles are encrypted before they are stored: AES-256-GCM under a key derived from the
  passphrase with PBKDF2-HMAC-SHA-256 (600 000 rounds). The passphrase and the key are not
  stored. The readable profiles and the header rules exist in memory only, so no header is
  changed until the passphrase is entered.
- Nothing is sent or fetched: the content security policy allows no request from the
  extension's pages or its worker, and the audit forbids what that policy does not cover
  (WebRTC, pages opened by code). The only way out is a link that is clicked, and the audit
  holds the list of the project's own pages that links may lead to.
- What the editor says is what the browser was given: rows that are not applied count for
  nothing in "Test an address", in the lines about two profiles that change one header, and in
  the count at the top when the browser refuses the rules.
- The audit is tested: `tests/audit_catches.py` makes some thirty forbidden changes to a copy
  of the project and expects the audit to fail on each.
- A release tag whose signature cannot be verified publishes nothing.
- Values of headers that look like credentials are shown as dots until their box is used.
- A passphrase over 1000 characters is refused with a message, not cut short.
- An imported file must have a name that ends in `.json`.
- Strict content security policy with Trusted Types: no inline script, no code or HTML from
  strings, no resources from outside the package.
- Everything read from storage or from an imported file is normalised before use.
- A new profile applies nowhere until it is given a site; "every site" is a choice, never a
  fallback. A profile whose sites or narrowing rows cannot be used applies to nothing.
- Imported profiles are size-limited and arrive switched off.
- The only thing the extension looks at in your browsing is the address of the tab its popup is
  opened over, and it stores it only when you add that site to a profile.
- A warning when a header that looks like a credential would be sent to every site.
- Header names and values that could smuggle in another header are refused.
