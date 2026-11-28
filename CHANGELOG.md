# Changelog

All notable changes to LibreHeaders are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public version.

### Added

- Request and response headers with Set, Append and Remove, each row with its own switch.
- Profiles, one active at a time, with a toolbar badge that counts the live header changes.
- URL filters by domain, URL pattern or regular expression.
- A global switch that pauses every change.
- The same editor as a toolbar popup and as a full tab.
- Export and import of profiles as JSON.

### Security

- No network access: the content security policy allows no connections, so the extension cannot
  send anything anywhere.
- Strict content security policy with Trusted Types: no inline script, no code or HTML from
  strings, no resources from outside the package.
- Everything read from storage or from an imported file is normalised before use.
- A profile whose URL filters are all invalid applies to nothing, rather than to every site.
- Imported profiles are size-limited and never activated automatically.
- A warning when a header that looks like a credential would be sent to every site.
- Header names and values that could smuggle in another header are refused.
