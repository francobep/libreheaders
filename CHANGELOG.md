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
- "Try an address", which says whether a profile would apply to it and why.
- A popup that marks the profiles that concern the tab it is over and adds that tab's site with
  one click.
- A global switch that pauses every change.
- The same editor as a toolbar popup and as a full tab, with suggestions for header names.
- Export and import of profiles as JSON.
- A passphrase, chosen on first use and asked for after every browser start, with a button to
  lock, a form to change it, and a way to erase everything when it is forgotten.

### Security

- Profiles are encrypted before they are stored: AES-256-GCM under a key derived from the
  passphrase with PBKDF2-HMAC-SHA-256 (600 000 rounds). The passphrase and the key are not
  stored. The readable profiles and the header rules exist in memory only, so no header is
  changed until the passphrase is entered.
- No network access: the content security policy allows no connections, so the extension cannot
  send anything anywhere.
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
