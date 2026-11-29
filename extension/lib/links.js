// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreHeaders authors
//
// Every address outside the extension that one of its pages links to. They
// are the project's own pages, where the source, the documents and the place
// to report a problem are. The extension never opens any of them by itself:
// each is a link that a person clicks, made by link() in dom.js. The audit
// holds the same list, so a new address cannot be added without it showing.

export const LINKS = Object.freeze({
  source: 'https://github.com/francobep/libreheaders',
  authors: 'https://github.com/francobep/libreheaders/graphs/contributors',
  problems: 'https://github.com/francobep/libreheaders/issues',
  changes: 'https://github.com/francobep/libreheaders/blob/main/CHANGELOG.md',
  contributing: 'https://github.com/francobep/libreheaders/blob/main/CONTRIBUTING.md',
  licence: 'https://github.com/francobep/libreheaders/blob/main/LICENSE',
  permissions: 'https://github.com/francobep/libreheaders/blob/main/docs/PERMISSIONS.md',
  privacy: 'https://github.com/francobep/libreheaders/blob/main/PRIVACY.md',
  security: 'https://github.com/francobep/libreheaders/blob/main/SECURITY.md',
  threats: 'https://github.com/francobep/libreheaders/blob/main/docs/THREAT-MODEL.md',
  verify: 'https://github.com/francobep/libreheaders/blob/main/docs/AUDIT.md',
});
