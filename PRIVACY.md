# Privacy

LibreHeaders collects nothing. It has no server, no account, no analytics and no telemetry, and
it shows no ads. This applies to every browser it runs in, including Google Chrome and Microsoft
Edge.

## What it stores, and where

Everything stays in the browser profile on your device (`chrome.storage.local`). Nothing is
synced to an account.

- The profiles you create: their names, the header names and values you enter, and the URL
  filters.
- Which profile is active, and whether the extension is paused.

Header values are stored unencrypted, because browsers give extensions no secret store. If a
value is a token or a cookie, anyone who can read your browser profile can read it.

Removing the extension deletes all of it.

## What it sends

Nothing. LibreHeaders makes no network request, and it is not able to: its content security
policy allows no connections, so the browser itself blocks any attempt. The project's tests check
this from the extension's page and from its service worker (see [docs/AUDIT.md](docs/AUDIT.md)).

The headers you configure are, of course, added to your own browser's requests to the sites that
match your filters. That is the purpose of the extension, and it is the browser that sends them.

## What it can see

Nothing about your browsing. LibreHeaders does not observe requests or responses: it hands rules
to the browser, which applies them without involving the extension. It has no content scripts
and does not read pages, tabs, history or cookies.

## Exported files

"Export" writes profiles, header values included, to a plain JSON file that you choose where to
save. If a profile holds a token or a cookie, treat that file like a password.

## Browser store policies

LibreHeaders' handling of information follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including its Limited Use requirements, and the
[Microsoft Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies).
In the stores' terms: the extension handles whatever you type into it, which can include
authentication information such as tokens or cookies. It is used only to build the header rules
you asked for, on your device. Nothing is collected, sold, transferred to anyone, or used for
advertising, profiling or any purpose unrelated to editing headers.

## Changes to this policy

Any change is made in this file, in the public history of this repository.
