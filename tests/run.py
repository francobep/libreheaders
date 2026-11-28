#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreHeaders authors
"""End-to-end tests for LibreHeaders.

Loads the extension into a headless browser with a throwaway profile and
checks real behaviour: which headers a server actually receives, which ones a
page actually sees, and what is actually on disk, also after the browser was
closed and started again. Every server involved runs on 127.0.0.1; nothing
leaves the machine.

    python3 tests/run.py                     # Chrome
    python3 tests/run.py --browser edge
    python3 tests/run.py --screenshots /tmp/shots
"""

from __future__ import annotations

import argparse
import base64
import itertools
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import Browser, CdpError, Page, files_containing, port_of, start_origin  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BROWSERS = {"chrome": "google-chrome", "edge": "microsoft-edge"}
RESOLVER = "--host-resolver-rules=MAP *.test 127.0.0.1"  # *.test names reach our local server

PASSPHRASE = "four plain unrelated words"
NEW_PASSPHRASE = "another set of plain words"
# The parts of a profile, none of which may ever be readable on disk; and a
# text typed into an ordinary web page, which does get there: it shows that
# the search for the others would find them.
PRIVATE = {
    "profile name": "Diskmark-name-5c1e77",
    "header name": "X-Diskmark-9a41d2",
    "header value": "Bearer diskmark-4f1d9c27a6",
    "response header value": "diskmark-response-e410c9",
    "filter": "diskmark-8d2e55.test",
}
HEADER_MARK = PRIVATE["header value"]
MARKED = PRIVATE["header name"].lower()

REQUESTS = "[data-section=requestHeaders]"
RESPONSES = "[data-section=responseHeaders]"
URLS = "[data-section=filters]"
EDITOR_IS_OPEN = "!!document.querySelector('#profiles')"

failures: list[str] = []
counter = itertools.count(1)


def check(name: str, ok: bool, detail: object = "") -> None:
    print(f"  {'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f"\n         -> {detail}"))
    if not ok:
        failures.append(name)


def expect(name: str, actual: object, wanted: object) -> None:
    check(name, actual == wanted, f"got {actual!r}, wanted {wanted!r}")


def eventually(read, accept, timeout: float = 6):
    """Retries until accept(value); rule changes reach the network stack asynchronously."""
    deadline = time.monotonic() + timeout
    while True:
        value = read()
        if accept(value) or time.monotonic() > deadline:
            return value
        time.sleep(0.1)


def set_file_input(page: Page, selector: str, path: str) -> None:
    document = page.browser.send("DOM.getDocument", session=page.session)["root"]["nodeId"]
    query = {"nodeId": document, "selector": selector}
    node = page.browser.send("DOM.querySelector", query, page.session)["nodeId"]
    page.browser.send("DOM.setFileInputFiles", {"files": [path], "nodeId": node}, page.session)


def wait_for_file(folder: str, timeout: float = 8) -> Path:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        done = [p for p in Path(folder).iterdir() if not p.name.endswith(".crdownload")]
        if done:
            return done[0]
        time.sleep(0.1)
    raise CdpError("no file was downloaded")


# ------------------------------------------------------------------ fixtures


def header(op: str, name: str, value: str = "", enabled: bool = True) -> dict:
    return {"id": f"x{next(counter)}", "enabled": enabled, "op": op, "name": name, "value": value}


def flt(kind: str, value: str, enabled: bool = True) -> dict:
    return {"id": f"f{next(counter)}", "enabled": enabled, "kind": kind, "value": value}


def profile(pid: str, name: str, request=(), response=(), filters=(), enabled: bool = True, scope: str = "") -> dict:
    """A profile for the sites in `filters`, or for every site when there are none."""
    return {
        "id": pid,
        "name": name,
        "color": "#0f9d8a",
        "enabled": enabled,
        "scope": scope or ("sites" if filters else "all"),
        "filters": list(filters),
        "requestHeaders": list(request),
        "responseHeaders": list(response),
    }


class Env:
    """What every section needs: the local web server, the browser, the editor and three web pages."""

    def __init__(self, binary: str, browser_args: list[str], shots: str | None):
        self.binary = binary
        self.args = (RESOLVER, *browser_args)
        self.shots = shots
        self.origin = start_origin({})
        self.web = port_of(self.origin)
        self.downloads = tempfile.mkdtemp(prefix="ext-test-downloads-")
        self.earlier: list[str] = []  # problems recorded before a restart
        self.start(None)

    def start(self, profile: str | None) -> None:
        """Starts the browser, on an existing profile when one is given, and opens the pages."""
        self.browser = Browser(self.binary, self.args, profile)
        self.browser.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": self.downloads})
        # A profile does not keep an extension loaded this way, so after a
        # restart it is loaded again. Its id, and with it its storage, stay.
        self.ext = self.browser.load_extension(str(ROOT / "extension"))
        self.worker = self.browser.attach(f"{self.ext}/background.js", kind="service_worker")
        self.editor = self.browser.open(f"chrome-extension://{self.ext}/ui/options.html", width=1280, height=800)
        self.editor.wait("!!document.querySelector('form.passphrase')")
        # Ordinary web pages on three sites; requests are made from these.
        self.one = self.browser.open(f"http://one.test:{self.web}/")
        self.two = self.browser.open(f"http://two.test:{self.web}/")
        self.sub = self.browser.open(f"http://sub.one.test:{self.web}/")

    def stop(self) -> str:
        """Closes the browser and returns its profile folder, which is kept."""
        self.earlier += self.browser.problems
        self.browser.close(keep_profile=True)
        return self.browser.profile

    def problems(self) -> list[str]:
        return self.earlier + self.browser.problems

    def store(self, profiles: list[dict], selected: str, paused: bool = False) -> None:
        """Replaces the unlocked profiles, as the editor does on every edit."""
        state = {"version": 2, "paused": paused, "selectedId": selected, "profiles": profiles}
        self.editor.eval(f"chrome.storage.session.set({{state: {json.dumps(state)}}})")

    def settle(self, profiles: list[dict], selected: str) -> None:
        """Stores the profiles and returns once the browser is using exactly them.

        One more profile marks every request with the number of this round. Rules are replaced
        in one step, so when the mark arrives the rest is in force too, and a header that is
        absent from the next request is absent because of the rules, not because of timing.
        """
        mark = str(next(counter))
        self.store([*profiles, profile("mark", "Mark", [header("set", "X-Round", mark)])], selected)
        self.until(self.one, lambda seen: seen["request"].get("x-round") == mark)

    def shown(self, page: Page, expression: str, wanted: object) -> object:
        """What an expression gives once the page has caught up; the value to compare with `wanted`."""
        return eventually(lambda: page.eval(expression), lambda value: value == wanted)

    def stored_state(self):
        return self.editor.eval("chrome.storage.session.get('state').then(d => d.state)")

    def disk(self) -> dict:
        """Everything the extension keeps on disk."""
        return self.editor.eval("chrome.storage.local.get(null)")

    def memory(self) -> dict:
        """Everything the extension keeps in memory."""
        return self.editor.eval("chrome.storage.session.get(null)")

    def rules(self) -> int:
        return self.editor.eval("chrome.declarativeNetRequest.getSessionRules().then(rules => rules.length)")

    def submit(self, page: Page, form: str, fields: dict[str, str]) -> None:
        """Fills one of the passphrase forms and submits it."""
        for field, value in fields.items():
            page.type(f"#{field}", value)
        page.click(f"#{form} button[type=submit]")

    def refusal(self, page: Page, form: str) -> str:
        """The message a passphrase form shows when it refuses what was entered."""
        return eventually(lambda: page.eval(f"document.querySelector('#{form} .problem').textContent"), bool)

    def typed_text_on_disk(self) -> list[str]:
        """Types a new text into an ordinary web page and waits for the browser to write it to disk.

        Returns the files it is in. Browsers save what is typed into a tab so that they can restore
        the tab; once this text is there, so is anything else they were going to save.
        """
        text = f"control-marker-{next(counter)}-7be0c3d15a"
        self.one.eval(
            "document.querySelector('#control') ||"
            " document.body.append(Object.assign(document.createElement('input'), {id: 'control'}))"
        )
        self.one.type("#control", text)
        return eventually(lambda: files_containing(self.browser.profile, text), bool, timeout=30)

    def unlock(self, page: Page, passphrase: str) -> None:
        self.submit(page, "unlock", {"passphrase": passphrase})
        self.editor.wait(EDITOR_IS_OPEN)

    def lock(self) -> None:
        self.editor.click("#lock")
        self.editor.wait("!!document.querySelector('#unlock')")

    def echo(self, page: Page, query: str = "") -> dict:
        """What the server received (request) and what the page was given (response)."""
        return page.eval(
            f"fetch('/echo?n={next(counter)}{query}', {{cache: 'no-store'}})"
            ".then(async r => ({request: await r.json(), response: Object.fromEntries(r.headers)}))"
        )

    def until(self, page: Page, accept, query: str = "") -> dict:
        return eventually(lambda: self.echo(page, query), accept)

    def shot(self, page: Page, name: str) -> None:
        if self.shots:
            page.screenshot(os.path.join(self.shots, name))

    def close(self) -> None:
        self.browser.close()
        shutil.rmtree(self.downloads, ignore_errors=True)
        self.origin.shutdown()


SIMPLE = [header("set", "X-Test", "hello")]


def readable(folder: str) -> dict[str, list[str]]:
    """The parts of the private profile that can be read in the files of a browser profile, and where."""
    found = {part: files_containing(folder, text) for part, text in PRIVATE.items()}
    return {part: files for part, files in found.items() if files}


def has(name: str):
    return lambda seen: name in seen["request"]


def lacks(name: str):
    return lambda seen: name not in seen["request"]


# ------------------------------------------------------------------ sections


def first_use(t: Env) -> None:
    """Until a passphrase exists nothing can be stored and no header is changed."""
    editor = t.editor
    check(
        "before a passphrase is chosen the editor offers nothing but to choose one",
        editor.eval("!!document.querySelector('#setup') && !document.querySelector('#profiles')"),
    )
    expect("...and nothing is on disk, in memory or installed", [t.disk(), t.memory(), t.rules()], [{}, {}, 0])
    t.shot(editor, "first-use.png")

    t.submit(editor, "setup", {"new-passphrase": "short", "repeat-passphrase": "short"})
    expect("a passphrase under 8 characters is refused", t.refusal(editor, "setup"), "Use at least 8 characters.")
    t.submit(editor, "setup", {"new-passphrase": PASSPHRASE, "repeat-passphrase": PASSPHRASE + "x"})
    refusal = eventually(lambda: t.refusal(editor, "setup"), lambda text: "different" in text)
    expect("a passphrase typed two different ways is refused", refusal, "The two passphrases are different.")
    expect("...and neither attempt stored anything", [t.disk(), t.memory()], [{}, {}])

    t.submit(editor, "setup", {"new-passphrase": PASSPHRASE, "repeat-passphrase": PASSPHRASE})
    editor.wait(EDITOR_IS_OPEN)
    vault = editor.wait("chrome.storage.local.get('vault').then(d => d.vault)")
    check(
        "choosing a passphrase opens the editor and writes a vault: salt, nonce and ciphertext",
        sorted(vault) == ["data", "iterations", "iv", "salt", "version"]
        and vault["iterations"] == 600_000
        and len(base64.b64decode(vault["salt"])) == 16
        and len(base64.b64decode(vault["iv"])) == 12,
        vault,
    )
    expect("the vault is the only thing on disk", sorted(t.disk()), ["vault"])


def where_it_applies(t: Env) -> None:
    """A profile says where it applies before it changes anything. Starts from the first-use profile."""
    editor, one, two = t.editor, t.one, t.two
    status = "document.querySelector('#profile-status').textContent"
    result = "document.querySelector('#try-result').textContent"

    editor.type(f"{REQUESTS} .row .name", "X-First")
    editor.type(f"{REQUESTS} .row .value", "1")
    said = t.shown(editor, status, "Not applied anywhere yet: it has no site.")
    expect("a new profile says that it is applied nowhere", said, "Not applied anywhere yet: it has no site.")
    check("...and what to do about it", editor.eval("!document.querySelector('#no-sites').hidden"))
    editor.wait("chrome.storage.session.get('state').then(d => d.state.profiles[0].requestHeaders[0].value === '1')")
    installed = eventually(t.rules, lambda count: count > 0, timeout=1.5)
    sent = "x-first" in t.echo(one)["request"]
    expect("...so it installs no rule and its header goes nowhere", [installed, sent], [0, False])
    t.shot(editor, "editor-new.png")

    editor.click(f"{URLS} .add")
    editor.type(f"{URLS} .row .value", "one.test")
    seen = t.until(one, has("x-first"))["request"]
    check(
        "adding a site sends the header there and nowhere else",
        seen.get("x-first") == "1" and "x-first" not in t.echo(two)["request"],
        seen,
    )
    where = "document.querySelector('.profile-item .where').innerText"
    expect("the list of profiles says where each one applies", t.shown(editor, where, "one.test"), "one.test")

    editor.click("#scope-all")
    seen = t.until(two, has("x-first"))["request"]
    expect('"Every site" is chosen by hand, and only then does the header go everywhere', seen.get("x-first"), "1")
    kept = t.stored_state()["profiles"][0]
    check(
        "...the sites stay in the profile for when it is narrowed again",
        kept["scope"] == "all" and [row["value"] for row in kept["filters"]] == ["one.test"],
        kept,
    )
    editor.click("#scope-sites")
    seen = t.until(two, lacks("x-first"))["request"]
    check('back on "Only these sites", other sites stop getting it', "x-first" not in seen, seen)

    # A site given as a regular expression, checked while it is typed.
    second = f"{URLS} .row ~ .row"
    editor.click(f"{URLS} .add")
    editor.type(f"{second} .kind", "regex")
    editor.type(f"{second} .value", "(unclosed")
    problem = editor.wait(f"document.querySelector('{second} .problem').textContent")
    expect("a regular expression is checked while it is typed", problem, "This is not a valid RE2 regular expression.")
    flagged = editor.wait("document.querySelector('.profile-item.flagged') && true")
    check("...and the list points at the profile that needs a look", flagged)
    regex = r"^http://two\.test:\d+/echo\?.*only="
    editor.type(f"{second} .value", regex)
    seen = t.until(two, has("x-first"), "&only=1")["request"]
    check(
        "a site given as a regular expression gets the header, and what it does not match does not",
        seen.get("x-first") == "1" and "x-first" not in t.echo(two)["request"],
        seen,
    )

    editor.type("#try-url", f"http://two.test:{t.web}/echo?only=1")
    wanted = f'Yes: the regex "{regex}" matches.'
    expect('"Try an address" names the site that matches', t.shown(editor, result, wanted), wanted)
    check("...and marks its row", editor.eval(f"document.querySelector('{second}').classList.contains('matched')"))
    editor.type("#try-url", "sub.one.test/anything")
    wanted = 'Yes: the domain "one.test" matches.'
    said = t.shown(editor, result, wanted)
    expect("...takes an address without https://, and knows that a domain covers its subdomains", said, wanted)
    editor.type("#try-url", "https://elsewhere.test/")
    wanted = "No: none of these sites match that address."
    expect("...and says when nothing matches", t.shown(editor, result, wanted), wanted)
    t.shot(editor, "editor-sites.png")
    editor.type("#try-url", "")


def matching(t: Env) -> None:
    """The address tester and the browser have to agree: the same sites, the same requests, both asked."""
    hosts = {"one": "one.test", "two": "two.test", "sub": "sub.one.test"}
    origin = {name: f"http://{host}:{t.web}" for name, host in hosts.items()}
    pages = {"one": t.one, "two": t.two, "sub": t.sub}
    cases = [
        ("domain", "one.test", "one", ""),
        ("domain", "one.test", "sub", ""),
        ("domain", "one.test", "two", ""),
        ("domain", "sub.one.test", "one", ""),
        ("url", "||one.test^", "sub", ""),
        ("url", "||one.test^", "two", ""),
        ("url", "|http://two.test", "two", ""),
        ("url", "|http://two.test", "one", "&next=http://two.test"),
        ("url", "only=1|", "one", "&only=1"),
        ("url", "only=1|", "one", "&only=12"),
        ("url", "/ECHO?", "one", ""),
        ("url", "test^*/echo", "two", ""),
        ("regex", r"^http://(one|two)\.test:\d+/", "two", ""),
        ("regex", r"^http://(one|two)\.test:\d+/", "sub", ""),
        ("regex", r"ECHO\?n=\d+&x=[a-c]$", "one", "&x=b"),
        ("regex", r"ECHO\?n=\d+&x=[a-c]$", "one", "&x=d"),
    ]
    differences = []
    answers_by_kind: dict[str, set[bool]] = {}
    for kind, value, site, query in cases:
        probe = profile("probe", "Probe", SIMPLE, filters=[flt(kind, value)])
        t.settle([probe], "probe")
        seen = t.echo(pages[site], query)["request"]
        address = f"{origin[site]}/echo?n={next(counter) - 1}{query}"
        local = t.editor.eval(
            f"import('/lib/match.js').then(m => m.profileApplies({json.dumps(probe)}, new URL({json.dumps(address)})))"
        )
        answers_by_kind.setdefault(kind, set()).add("x-test" in seen)
        if ("x-test" in seen) != local["applies"] or local["why"] == "unsure":
            differences.append((kind, value, address, "x-test" in seen, local))
    expect(f"the address tester agrees with the browser on {len(cases)} site-and-request pairs", differences, [])
    both = {kind: answers for kind, answers in answers_by_kind.items() if answers == {True, False}}
    kinds = ["domain", "regex", "url"]
    expect("(for each kind of site, some of those requests match and some do not)", sorted(both), kinds)


def operations(t: Env) -> None:
    """Every operation, in a profile for every site."""
    editor = t.editor
    request = [
        header("set", "X-Test", "hello"),
        header("set", " User-Agent ", "  LibreBot/1.0  "),
        header("remove", "Accept-Language"),
        header("append", "Accept", "text/x-extra"),
        header("append", "X-Not-Appendable", "nope"),
        header("set", "X-Disabled", "nope", enabled=False),
        header("set", "Bad Name", "nope"),
        header("set", "", ""),
    ]
    response = [
        header("set", "X-Added", "yes"),
        header("remove", "X-Server-Drop"),
        header("append", "X-Server-List", "two"),
    ]
    t.store([profile("main", "Main", request, response)], "main")
    seen = t.until(t.one, lambda r: r["request"].get("x-test") == "hello")
    req, res = seen["request"], seen["response"]
    expect("request header: set", req.get("x-test"), "hello")
    expect(
        "request header: set replaces a browser header (name and value trimmed)",
        req.get("user-agent"),
        "LibreBot/1.0",
    )
    check("request header: remove", "accept-language" not in req, req.get("accept-language"))
    check(
        "request header: append",
        req.get("accept", "").endswith("text/x-extra") and req["accept"] != "text/x-extra",
        req.get("accept"),
    )
    check("request header: disabled row is skipped", "x-disabled" not in req, req)
    check("request header: unsupported append is skipped, not fatal", "x-not-appendable" not in req, req)
    expect("response header: set", res.get("x-added"), "yes")
    check("response header: remove", "x-server-drop" not in res, res)
    expect("response header: append", res.get("x-server-list"), "one, two")
    expect("response header: untouched header survives", res.get("x-server-keep"), "kept")

    # Served as plain text: some browsers replace a JSON document with their own viewer.
    nav = t.browser.open(f"http://two.test:{t.web}/echo?plain")
    received = json.loads(nav.wait("document.body.innerText"))
    expect("page navigations get the headers too", received.get("x-test"), "hello")
    nav.close()

    status = editor.eval("chrome.storage.session.get('applyStatus').then(d => d.applyStatus)")
    check("the browser accepted the rules", status["ok"] and status["rules"] == 1, status)
    kinds = editor.eval("chrome.declarativeNetRequest.getSessionRules().then(rules => rules.map(r => r.action.type))")
    expect("every installed rule only modifies headers", kinds, ["modifyHeaders"])
    badge = editor.wait("chrome.action.getBadgeText({}).then(t => t === '7' && t)")
    expect("badge counts the live header changes", badge, "7")
    problems = editor.wait(
        "(() => { const rows = [...document.querySelectorAll('.row.has-problem')];"
        " return rows.length === 2 && rows.map(r => r.querySelector('.name').value + ': '"
        " + r.querySelector('.problem').textContent); })()"
    )
    check(
        "the editor explains each row that is left out",
        problems[0].startswith("X-Not-Appendable: The browser only appends")
        and problems[1].startswith("Bad Name: Header names can only use"),
        problems,
    )
    t.shot(editor, "editor.png")


def filters(t: Env) -> None:
    """The three kinds of site, as the browser applies them."""
    one, two, sub = t.one, t.two, t.sub

    t.store([profile("main", "Main", SIMPLE, filters=[flt("domain", "https://ONE.test/some/path")])], "main")
    expect("domain filter: matching site", t.until(one, has("x-test"))["request"].get("x-test"), "hello")
    expect("domain filter: subdomain", t.until(sub, has("x-test"))["request"].get("x-test"), "hello")
    check("domain filter: other site is left alone", "x-test" not in t.until(two, lacks("x-test"))["request"])

    t.store([profile("main", "Main", SIMPLE, filters=[flt("url", "/echo?*only=")])], "main")
    seen = t.until(one, has("x-test"), "&only=1")
    expect("URL pattern filter: matching request", seen["request"].get("x-test"), "hello")
    check("URL pattern filter: other request is left alone", "x-test" not in t.echo(one)["request"])

    both = [flt("regex", r"^http://two\.test:\d+/echo\?"), flt("domain", "sub.one.test")]
    t.store([profile("main", "Main", SIMPLE, filters=both)], "main")
    expect("regex filter: matching request", t.until(two, has("x-test"))["request"].get("x-test"), "hello")
    expect(
        "filters are alternatives: the second one matches too",
        t.until(sub, has("x-test"))["request"].get("x-test"),
        "hello",
    )
    check("regex filter: other site is left alone", "x-test" not in t.echo(one)["request"])

    t.store([profile("main", "Main", SIMPLE, filters=[flt("regex", "(unclosed")])], "main")
    gone = t.until(two, lacks("x-test"))
    check(
        "a profile whose only filter is broken changes nothing (never falls back to all URLs)",
        "x-test" not in gone["request"] and "x-test" not in t.echo(one)["request"],
        gone["request"],
    )
    expect("...and installs no rules", t.rules(), 0)

    inert = [flt("domain", "one.test", enabled=False), flt("domain", "  ")]
    t.settle([profile("main", "Main", SIMPLE, filters=inert)], "main")
    check(
        "a profile whose sites are all switched off or blank applies nowhere either",
        "x-test" not in t.echo(one)["request"] and "x-test" not in t.echo(two)["request"],
    )


def narrowing(t: Env) -> None:
    """Rows that narrow a profile: domains left out, and requests limited to those that certain pages make."""
    editor, one, two, sub = t.editor, t.one, t.two, t.sub
    result = "document.querySelector('#try-result').textContent"

    everywhere = profile("main", "Main", SIMPLE, filters=[flt("except", "two.test")], scope="all")
    t.settle([everywhere], "main")
    check(
        "a profile for every site leaves an excepted domain out",
        "x-test" in t.echo(one)["request"] and "x-test" not in t.echo(two)["request"],
    )
    holed = profile("main", "Main", SIMPLE, filters=[flt("domain", "one.test"), flt("except", "sub.one.test")])
    t.settle([holed], "main")
    check(
        "an exception also cuts a hole in a site that is listed",
        "x-test" in t.echo(one)["request"] and "x-test" not in t.echo(sub)["request"],
    )
    editor.type("#try-url", "sub.one.test/page")
    wanted = 'No: "sub.one.test" is left out.'
    expect('"Try an address" says which row leaves an address out', t.shown(editor, result, wanted), wanted)

    limited = profile("main", "Main", SIMPLE, filters=[flt("domain", "two.test"), flt("from", "one.test")])
    t.settle([limited], "main")
    target = f"http://two.test:{t.web}/echo"
    asked = one.eval(f"fetch('{target}?n={next(counter)}', {{cache: 'no-store'}}).then(r => r.json())")
    own = t.echo(two)["request"]
    check(
        '"From pages of": a request a page of that site makes is changed, the same request from another page is not',
        asked.get("x-test") == "hello" and "x-test" not in own,
        [asked, own],
    )
    typed = t.browser.open(f"{target}?plain&typed")
    seen = json.loads(typed.wait("document.body.innerText"))
    typed.close()
    check("...nor is an address that is opened without any page asking for it", "x-test" not in seen, seen)
    leaving = t.browser.open(f"http://one.test:{t.web}/leaving")
    leaving.eval(f"setTimeout(() => {{ location.href = '{target}?plain&link'; }}, 0)")
    seen = json.loads(leaving.wait("location.hostname === 'two.test' && document.body.innerText"))
    leaving.close()
    expect("...while a link followed from such a page counts as that page asking", seen.get("x-test"), "hello")
    editor.type("#try-url", "two.test/anything")
    wanted = 'Yes: the domain "two.test" matches. Only when a page of one.test asks.'
    expect("...and the address tester says that it depends on who asks", t.shown(editor, result, wanted), wanted)
    note = editor.eval("(note => !note.hidden && note.textContent)(document.querySelector('#from-note'))")
    check("...as does a note under the rows", note and "an address you type" in note, note)
    editor.type("#try-url", "")

    broken = profile("main", "Main", SIMPLE, filters=[flt("except", "not a domain")], scope="all")
    t.settle([broken], "main")
    check(
        "a row that narrows a profile and cannot be used leaves it applied nowhere, never wider",
        "x-test" not in t.echo(one)["request"] and "x-test" not in t.echo(two)["request"],
    )
    status = "document.querySelector('#profile-status').textContent"
    wanted = "Not applied anywhere: fix the rows marked in red first."
    expect("...and the editor says why", t.shown(editor, status, wanted), wanted)
    concerns = editor.eval(
        f"""import('/lib/match.js').then(m => ['one.test', 'app.one.test', 'two.test'].map(
          host => m.concernsPage({json.dumps(limited)}, new URL('http://' + host + '/'))))"""
    )
    wanted = [True, True, False]
    expect("a profile limited to the pages of a site concerns those pages, not the site it is for", concerns, wanted)


def several_profiles(t: Env) -> None:
    """Profiles are independent switches; where two of them disagree, the upper one wins."""
    one, two = t.one, t.two
    upper = profile("a", "Upper", [header("set", "X-Who", "upper"), header("set", "X-A", "1")])
    lower = profile(
        "b", "Lower", [header("set", "X-Who", "lower"), header("set", "X-B", "1")], filters=[flt("domain", "one.test")]
    )
    off = profile("c", "Off", [header("set", "X-C", "1")], enabled=False)
    t.settle([upper, lower, off], "a")
    here, there = t.echo(one)["request"], t.echo(two)["request"]
    check(
        "several profiles are on at once, each on its own sites",
        (here.get("x-a"), here.get("x-b"), there.get("x-a"), "x-b" in there) == ("1", "1", "1", False),
        [here, there],
    )
    check("a profile that is switched off changes nothing", "x-c" not in here, here)
    expect("when two profiles set the same header, the upper one wins", here.get("x-who"), "upper")
    t.settle([lower, upper, off], "a")
    expect("...whichever it is: after swapping them the other one wins", t.echo(one)["request"].get("x-who"), "lower")
    removes = profile("r", "Removes", [header("remove", "X-Who"), header("append", "Accept", "text/x-upper")])
    appends = profile("s", "Appends", [header("set", "X-Who", "again"), header("append", "Accept", "text/x-lower")])
    t.settle([removes, appends], "r")
    seen = t.echo(one)["request"]
    check(
        "a header the upper profile removes stays removed, and two appends both apply, upper first",
        "x-who" not in seen and seen.get("accept", "").endswith("text/x-upper, text/x-lower"),
        seen,
    )
    t.settle([lower, upper, off], "a")
    badge = t.editor.wait("chrome.action.getBadgeText({}).then(t => t === '5' && t)")
    expect("the badge counts the header changes of every profile that is on", badge, "5")

    t.store([upper, lower, off], "b", paused=True)
    check("pausing stops every profile", "x-a" not in t.until(one, lacks("x-a"))["request"])
    badge = t.editor.wait("chrome.action.getBadgeText({}).then(t => t === 'off' && t)")
    expect("badge shows the pause", badge, "off")


def editor_page(t: Env) -> None:
    """The full-tab editor, used the way a person would. Starts paused, with "Lower" selected."""
    editor, one, two = t.editor, t.one, t.two
    requests, responses, urls = REQUESTS, RESPONSES, URLS
    selected = "document.querySelector('.profile-item.selected').dataset.id"
    stored = "chrome.storage.session.get('state').then(d => d.state)"

    editor.wait(f"{selected} === 'b' && !document.querySelector('#enabled').checked")
    expect(
        "the editor follows changes made elsewhere",
        editor.eval("document.querySelector('#banner').innerText.trim()"),
        "Paused: no headers are being changed.",
    )
    summary = "document.querySelector('#summary').textContent"
    expect("...and says so at the top", editor.eval(summary), "Paused")
    editor.type("#enabled", True)
    wanted = "4 changes from 2 profiles"
    expect("the top of the page counts what is live", t.shown(editor, summary, wanted), wanted)
    listed = editor.eval(
        "[...document.querySelectorAll('.profile-item')].map(item => [item.querySelector('.name').textContent,"
        " item.querySelector('.where .first').textContent, item.querySelector('.switch').checked])"
    )
    expect(
        "the list shows each profile, where it applies and whether it is on",
        listed,
        [["Upper", "Every site", True], ["Lower", "one.test", True], ["Off", "Every site", False]],
    )

    editor.type(f"{requests} .row .name", "X-From-UI")
    editor.type(f"{requests} .row .value", "typed")
    seen = t.until(one, has("x-from-ui"))
    expect("typing in the editor changes real requests", seen["request"].get("x-from-ui"), "typed")
    names = editor.eval(f"[...document.querySelector('{requests} .row .name').list.options].map(o => o.value)")
    check("header name boxes suggest common names", "Authorization" in names and len(names) > 8, names)

    editor.click(f"{responses} .add")
    editor.type(f"{responses} .row .name", "X-Resp-UI")
    editor.type(f"{responses} .row .value", "")
    seen = t.until(one, lambda r: "x-resp-ui" in r["response"])
    expect("a header can be set to an empty value", seen["response"].get("x-resp-ui"), "")

    editor.type(f"{urls} .row .value", "two.test")
    check(
        "changing a site moves the profile's headers with it",
        "x-from-ui" not in t.until(one, lacks("x-from-ui"))["request"]
        and t.until(two, has("x-from-ui"))["request"].get("x-from-ui") == "typed",
    )
    status = "document.querySelector('#profile-status').textContent"
    wanted = "On: 3 header changes on 1 site rule."
    expect("a line under the name says what the profile is doing", t.shown(editor, status, wanted), wanted)

    # A credential that goes to every site: the editor says so.
    editor.type(f"{requests} .row .name", "Authorization")
    check("a credential limited to sites raises no warning", editor.eval("!document.querySelector('#secret-warning')"))
    editor.click("#scope-all")
    text = editor.wait("(e => e && !e.hidden && e.textContent)(document.querySelector('#secret-warning'))")
    pointed_out = text.startswith('"Authorization" is sent to every site')
    check("a credential sent to every site is pointed out", pointed_out, text)
    editor.click("#scope-sites")
    editor.type(f"{requests} .row .name", "X-From-UI")

    # The list: switching off, choosing, copying, ordering, deleting, adding.
    editor.type(".profile-item[data-id=a] .switch", False)
    check("a profile is switched off from the list", "x-a" not in t.until(one, lacks("x-a"))["request"])
    editor.click(".profile-item[data-id=a] .profile-pick")
    state = editor.wait(f"{stored}.then(s => s.selectedId === 'a' && s)")
    check(
        "choosing a profile shows it and switches nothing on or off",
        editor.eval("document.querySelector('#profile-name').value") == "Upper"
        and [p["enabled"] for p in state["profiles"]] == [False, True, False],
        state,
    )
    editor.click(".profile-item[data-id=b] .profile-pick")
    editor.wait(f"{selected} === 'b'")
    editor.type("#profile-name", "Renamed")
    editor.click("#duplicate-profile")
    state = editor.wait(f"{stored}.then(s => s.profiles.length === 4 && s)")
    ids = [p["id"] for p in state["profiles"]]
    ids += [r["id"] for p in state["profiles"] for k in ("requestHeaders", "responseHeaders", "filters") for r in p[k]]
    copy = state["profiles"][2]
    check(
        "duplicating a profile puts a copy under it, with new ids, selected and switched off",
        len(ids) == len(set(ids))
        and (copy["name"], copy["enabled"], copy["requestHeaders"][0]["name"]) == ("Renamed copy", False, "X-From-UI")
        and state["selectedId"] == copy["id"],
        state,
    )
    editor.click("#move-up")
    state = editor.wait(f"{stored}.then(s => s.profiles[1].name === 'Renamed copy' && s)")
    order = [p["name"] for p in state["profiles"]]
    expect("a profile moves up the list", order, ["Upper", "Renamed copy", "Renamed", "Off"])
    editor.click("#delete-profile")
    label = editor.eval("document.querySelector('#delete-profile').textContent")
    expect("deleting needs a second click", label, "Click again to delete")
    editor.click("#delete-profile")
    state = editor.wait(f"{stored}.then(s => s.profiles.length === 3 && s)")
    expect("deleting a profile selects its neighbour", state["selectedId"], "a")
    editor.click("#new-profile")
    state = editor.wait(f"{stored}.then(s => s.profiles.length === 4 && s)")
    fresh = state["profiles"][3]
    check(
        "a new profile is selected, on, and for no site yet",
        (fresh["name"], fresh["enabled"], fresh["scope"], fresh["filters"]) == ("Profile 1", True, "sites", [])
        and state["selectedId"] == fresh["id"]
        and editor.eval("document.activeElement.id") == "profile-name",
        state,
    )
    editor.click("#delete-profile")
    editor.click("#delete-profile")
    editor.wait(f"{stored}.then(s => s.profiles.length === 3)")
    t.shot(editor, "editor-after.png")


def import_export(t: Env) -> None:
    editor = t.editor
    stored = "chrome.storage.session.get('state').then(d => d.state)"
    editor.click("#export-all")
    exported = wait_for_file(t.downloads)
    data = json.loads(exported.read_text())
    check(
        "export writes every profile",
        data.get("app") == "libreheaders" and [p["name"] for p in data["profiles"]] == ["Upper", "Renamed", "Off"],
        data,
    )
    before = t.stored_state()
    set_file_input(editor, "#import-file", str(exported))
    state = editor.wait(f"{stored}.then(s => s.profiles.length === 6 && s)")
    ids = [p["id"] for p in state["profiles"]]
    check(
        "import adds the profiles, switched off, and leaves the others as they were",
        [p["name"] for p in state["profiles"]] == ["Upper", "Renamed", "Off"] * 2
        and len(set(ids)) == 6
        and [p["enabled"] for p in state["profiles"][3:]] == [False, False, False]
        and state["profiles"][:3] == before["profiles"]
        and state["selectedId"] == before["selectedId"],
        state,
    )

    message = "document.querySelector('#message').textContent"
    junk = Path(t.downloads) / "junk.json"
    junk.write_text("{not json")
    set_file_input(editor, "#import-file", str(junk))
    text = editor.wait(f"(t => t.startsWith('Nothing') && t)({message})")
    check("a broken file is rejected with a message", "not a LibreHeaders export" in text, text)

    huge = Path(t.downloads) / "huge.json"
    huge.write_bytes(b" " * 5_000_001)
    set_file_input(editor, "#import-file", str(huge))
    text = editor.wait(f"(t => t.includes('too large') && t)({message})")
    check("an oversized file is refused before it is read", "too large" in text, text)
    expect("rejected files add nothing", len(t.stored_state()["profiles"]), 6)


def popup(t: Env) -> None:
    """The toolbar popup: the same editor, and what it does with the tab it is opened over."""
    page = t.browser.open(f"chrome-extension://{t.ext}/ui/popup.html", width=780, height=600)
    page.wait(EDITOR_IS_OPEN)
    check(
        "the popup is the same editor, without the file buttons and the passphrase form",
        page.eval(
            "!!document.querySelector('#open-tab') && !!document.querySelector('#lock')"
            " && !document.querySelector('#import') && !document.querySelector('#change-passphrase')"
        ),
    )
    check(
        "away from a web page it offers no site and marks no profile",
        page.eval(
            "(offer => !offer || offer.hidden)(document.querySelector('#add-tab-site'))"
            " && [...document.querySelectorAll('.profile-item .here')].every(mark => mark.hidden)"
        ),
    )
    page.close()

    # The real popup, opened by a click on the toolbar button over a web page.
    fresh = profile("new", "For this tab", [header("set", "X-Here", "1")], filters=[flt("domain", "two.test")])
    covers = profile("sub", "Covers it", [header("set", "X-Sub", "1")], filters=[flt("regex", r"^http://sub\.")])
    t.settle([fresh, covers, profile("all", "Everywhere", [header("set", "X-All", "1")])], "new")
    t.browser.click_action(t.ext, f"//sub.one.test:{t.web}/")
    real = t.browser.attach(f"{t.ext}/ui/popup.html")
    real.wait(EDITOR_IS_OPEN)
    offer = real.wait("(b => !b.hidden && b.textContent)(document.querySelector('#add-tab-site'))")
    expect("over a web page, the popup offers to add that tab's site", offer, "Add sub.one.test")
    marked = real.eval(
        "[...document.querySelectorAll('.profile-item')].filter(item => !item.querySelector('.here').hidden)"
        ".map(item => item.querySelector('.name').textContent)"
    )
    expect("...and marks the profiles that already cover it", marked, ["Covers it", "Everywhere", "Mark"])
    kept = json.dumps([t.memory(), t.disk()])
    check("...while the tab's address is stored nowhere", "sub.one.test" not in kept, kept)
    t.shot(real, "popup.png")
    real.click("#add-tab-site")
    seen = t.until(t.sub, has("x-here"))["request"]
    expect("one click adds the site, and the profile's headers go there", seen.get("x-here"), "1")
    sites = [row["value"] for row in t.stored_state()["profiles"][0]["filters"]]
    expect("...as a site row like any other", sites, ["two.test", "sub.one.test"])
    check("...after which there is nothing left to offer", real.eval("document.querySelector('#add-tab-site').hidden"))
    real.close()


def at_rest(t: Env) -> None:
    """What is on disk cannot be read without the passphrase. The browser is restarted in here."""
    editor, one = t.editor, t.one
    private = profile(
        "main",
        PRIVATE["profile name"],
        [header("set", "X-Other", "1")],
        [header("set", "X-Shown", PRIVATE["response header value"])],
        [flt("domain", PRIVATE["filter"]), flt("domain", "one.test")],
    )
    t.store([private], "main")
    editor.wait(f"document.querySelector('{REQUESTS} .row .name').value === 'X-Other'")
    # Typed into the full-tab editor: a browser copies what is typed into a tab
    # to the files it restores tabs from, unless the page opts out.
    editor.type(f"{REQUESTS} .row .name", PRIVATE["header name"])
    editor.type(f"{REQUESTS} .row .value", HEADER_MARK)
    seen = t.until(one, has(MARKED))
    sent, shown = seen["request"].get(MARKED), seen["response"].get("x-shown")
    wanted = [HEADER_MARK, PRIVATE["response header value"]]
    expect("a profile whose header values are worth protecting is in use", [sent, shown], wanted)

    folder = t.browser.profile
    found = t.typed_text_on_disk()
    check("control: text typed into an ordinary page reaches the disk, so the search would see a leak", found)
    salt = t.disk()["vault"]["salt"]
    found = eventually(lambda: files_containing(folder, salt), bool, timeout=30)
    check("control: the search finds what the extension does store, the vault", found)
    expect("no part of the profile can be read in any file of the browser profile", readable(folder), {})
    expect("the vault is still the only thing the extension has on disk", sorted(t.disk()), ["vault"])
    kept = editor.eval("chrome.declarativeNetRequest.getDynamicRules().then(rules => rules.length)")
    expect("no rule is in the rule store that the browser keeps on disk", kept, 0)
    boxes = editor.eval(
        "[...document.querySelectorAll('input:not([type=password]), select, textarea')]"
        ".map(box => box.getAttribute('autocomplete'))"
    )
    check("every box of the editor opts out of the browser's saving of typed text", set(boxes) == {"off"}, boxes)
    editor.wait("chrome.storage.session.get('applyStatus').then(d => !!d.applyStatus)")
    vault = t.disk()["vault"]

    t.stop()
    expect("...nor once the browser is closed", readable(folder), {})
    check("...while the vault is there", files_containing(folder, salt))
    t.start(folder)
    editor, one = t.editor, t.one
    check(
        "after a restart the editor only asks for the passphrase",
        editor.eval("!!document.querySelector('#unlock') && !document.querySelector('#profiles')"),
    )
    expect("...nothing is in memory and no rule is installed", [t.memory(), t.rules()], [{}, 0])
    check("...and requests go out without the header", MARKED not in t.echo(one)["request"])
    badge = editor.wait("chrome.action.getBadgeText({}).then(t => t === 'lock' && t)")
    expect("the toolbar shows that the profiles are locked", badge, "lock")
    t.shot(editor, "locked.png")

    t.submit(editor, "unlock", {"passphrase": "not the passphrase"})
    refusal = "That passphrase does not open your profiles."
    expect("a wrong passphrase is refused", t.refusal(editor, "unlock"), refusal)
    expect("...and unlocks nothing", [t.memory(), t.rules()], [{}, 0])
    t.unlock(editor, PASSPHRASE)
    seen = t.until(one, has(MARKED))["request"]
    expect("the right passphrase brings the profiles and their headers back", seen.get(MARKED), HEADER_MARK)
    editor.wait("chrome.storage.session.get('applyStatus').then(d => !!d.applyStatus)")
    expect("unlocking does not rewrite the vault", t.disk()["vault"], vault)


def locking(t: Env) -> None:
    """Locking by hand, changing the passphrase, and erasing everything when it is forgotten."""
    editor, one = t.editor, t.one
    value = f"document.querySelector('{REQUESTS} .row .value').value"

    # An edit and the lock in the same instant: the edit has to reach the disk first.
    editor.type(f"{REQUESTS} .row .value", "last-moment")
    t.lock()
    check("locking stops the header changes", MARKED not in t.until(one, lacks(MARKED))["request"])
    expect("...and takes the key, the profiles and the rules out of memory", [t.memory(), t.rules()], [{}, 0])

    popup = t.browser.open(f"chrome-extension://{t.ext}/ui/popup.html", width=660, height=560)
    popup.wait("!!document.querySelector('#unlock')")
    check(
        "the locked popup asks for the passphrase and offers no way to erase anything",
        popup.eval("!!document.querySelector('#open-tab') && !document.querySelector('#erase')"),
    )
    t.shot(popup, "popup-locked.png")
    t.unlock(popup, PASSPHRASE)
    popup.close()
    kept = editor.eval(value)
    expect("unlocking in the popup unlocks the tab; the edit made just before locking is there", kept, "last-moment")

    salt = t.disk()["vault"]["salt"]
    new = {"new-passphrase": NEW_PASSPHRASE, "repeat-passphrase": NEW_PASSPHRASE}
    t.submit(editor, "change-passphrase", {"current-passphrase": "not the passphrase", **new})
    refusal = t.refusal(editor, "change-passphrase")
    expect("changing the passphrase needs the current one", refusal, "The current passphrase is not right.")
    t.submit(editor, "change-passphrase", {"current-passphrase": PASSPHRASE, **new})
    done = editor.wait("document.querySelector('#passphrase-message').textContent")
    expect("the passphrase can be changed", done, "Passphrase changed.")
    check("...which seals the vault again, under a new salt", t.disk()["vault"]["salt"] != salt, salt)
    t.lock()
    t.submit(editor, "unlock", {"passphrase": PASSPHRASE})
    refusal = "That passphrase does not open your profiles."
    expect("the old passphrase no longer opens the vault", t.refusal(editor, "unlock"), refusal)
    t.unlock(editor, NEW_PASSPHRASE)
    expect("the new one does", editor.eval(value), "last-moment")

    t.lock()
    editor.click("#erase")
    label = editor.eval("document.querySelector('#erase').textContent")
    expect("erasing needs a second click", label, "Click again to erase every profile")
    editor.click("#erase")
    editor.wait("!!document.querySelector('#setup')")
    expect("a forgotten passphrase leaves one way out: erasing everything", [t.disk(), t.memory()], [{}, {}])
    t.submit(editor, "setup", {"new-passphrase": PASSPHRASE, "repeat-passphrase": PASSPHRASE})
    editor.wait(EDITOR_IS_OPEN)

    t.typed_text_on_disk()
    typed = {text: files_containing(t.browser.profile, text) for text in (PASSPHRASE, NEW_PASSPHRASE)}
    expect("no passphrase that was typed is in any file", [files for files in typed.values() if files], [])


def idle_worker(t: Env) -> None:
    """The browser stops an idle service worker; the next edit has to wake it."""
    editor = t.editor
    editor.wait("chrome.storage.local.get('vault').then(d => !!d.vault)")
    before = t.disk()["vault"]

    def running() -> list[str]:
        return [x["url"] for x in t.browser.targets() if x["type"] == "service_worker" and t.ext in x["url"]]

    t.browser.send("ServiceWorker.enable", session=editor.session)
    t.browser.send("ServiceWorker.stopAllWorkers", session=editor.session)
    left = eventually(running, lambda urls: not urls)
    check("(the service worker was stopped for the next two checks)", not left, left)
    editor.click("#scope-all")
    editor.type(f"{REQUESTS} .row .name", "X-Wake")
    editor.type(f"{REQUESTS} .row .value", "up")
    seen = t.until(t.one, has("x-wake"))["request"]
    expect("an edit wakes a stopped service worker, which applies it", seen.get("x-wake"), "up")
    after = eventually(lambda: t.disk()["vault"], lambda vault: vault != before)
    check("...and writes it to disk under a new nonce", after["iv"] != before["iv"] and after["data"] != before["data"])
    t.browser.send("ServiceWorker.disable", session=editor.session)
    t.worker = t.browser.attach(f"{t.ext}/background.js", kind="service_worker")


def hardening(t: Env) -> None:
    """Security properties. Runs last: the probes at the end trigger violations on purpose."""
    editor = t.editor
    check(
        "the whole run caused no uncaught error, console.error or CSP violation",
        not t.problems(),
        t.problems(),
    )

    crypto = editor.eval(
        """import('/lib/vault.js').then(async v => {
          const key = await v.createKey('one passphrase');
          const other = await v.createKey('one passphrase');
          const vault = await v.seal(key, 'profiles');
          const again = await v.seal(key, 'profiles');
          const altered = {...vault, data: (vault.data[0] === 'A' ? 'B' : 'A') + vault.data.slice(1)};
          return {
            opens: await v.open(key, vault),
            sameKey: (await v.deriveKey('one passphrase', key)).key === key.key,
            otherKey: (await v.deriveKey('One passphrase', key)).key === key.key,
            saltReused: key.salt === other.salt || key.key === other.key,
            nonceReused: vault.iv === again.iv || vault.data === again.data,
            wrongKey: await v.open(other, vault),
            altered: await v.open(key, altered),
            weak: v.normalizeVault({...vault, iterations: 1000}),
            malformed: [v.normalizeVault({...vault, salt: 'AAAA'}), v.normalizeVault({...vault, version: 2})],
            intact: v.normalizeVault(vault) !== null,
          };
        })"""
    )
    check(
        "a vault opens with the key of its own passphrase",
        crypto["opens"] == "profiles" and crypto["sameKey"] and not crypto["otherKey"],
        crypto,
    )
    check("choosing the same passphrase twice gives two salts and two keys", not crypto["saltReused"], crypto)
    check("every write to disk uses a new nonce", not crypto["nonceReused"], crypto)
    expect("a vault does not open with another key", crypto["wrongKey"], None)
    expect("a vault that was altered on disk does not open", crypto["altered"], None)
    check(
        "a stored vault that asks for a weaker key, or is malformed, is refused",
        crypto["intact"] and crypto["weak"] is None and crypto["malformed"] == [None, None],
        crypto,
    )

    hostile = [
        {
            "id": "__proto__",
            "name": 7,
            "color": "javascript:alert(1)",
            "enabled": "no",
            "scope": ["all"],
            "requestHeaders": [{"id": "__proto__", "op": "exec", "name": ["x"], "value": {"a": 1}}, "junk"],
            "filters": "nope",
        }
    ]
    cleaned = editor.eval(f"import('/lib/model.js').then(m => m.normalizeProfiles({json.dumps(hostile)}))")
    row = cleaned[0]["requestHeaders"][0]
    check(
        "untrusted profiles are normalised: reserved ids replaced, wrong types and values dropped",
        cleaned[0]["id"] != "__proto__"
        and cleaned[0]["name"] == "Unnamed"
        and cleaned[0]["color"] == "#0f9d8a"
        and len(cleaned[0]["requestHeaders"]) == 1
        and (row["op"], row["name"], row["value"]) == ("set", "", "")
        and row["id"] != "__proto__"
        and cleaned[0]["filters"] == []
        and cleaned[0]["scope"] == "sites",
        cleaned,
    )

    smuggle = profile("s", "S", [header("set", "X-A", "1\r\nX-Injected: 1"), header("set", "X-B: 1\r\nX-C", "2")])
    compiled = editor.eval(
        f"""import('/lib/rules.js').then(m => m.compileRules(
          {{version: 2, paused: false, selectedId: 's', profiles: [{json.dumps(smuggle)}]}},
          async () => ({{isSupported: true}})))"""
    )
    check(
        "header names or values with line breaks never become rules",
        compiled["rules"] == [] and len(compiled["problems"]) == 2,
        compiled,
    )

    refused = editor.eval(
        "import('/lib/dom.js').then(m => { try { m.h('div', {innerHTML: '<b>x</b>'}); return 'allowed'; }"
        " catch (e) { return e.message; } })"
    )
    check("the DOM builder refuses properties that could carry markup", "not allowed" in refused, refused)

    blocked = editor.eval(
        "(() => { try { document.createElement('div').innerHTML = '<b>x</b>'; return 'allowed'; }"
        " catch (e) { return e.name; } })()"
    )
    expect("Trusted Types: the browser itself rejects HTML from a string", blocked, "TypeError")

    built = editor.eval(
        "(() => { try { return String(new Function('return 1')()); } catch (e) { return e.name; } })()",
        allow_eval=False,
    )
    expect("the browser refuses to run code built from a string", built, "EvalError")

    target = f"http://127.0.0.1:{t.web}/echo"
    attempt = f"fetch('{target}').then(() => 'allowed', () => 'blocked')"
    expect("the extension's pages cannot make network requests", editor.eval(attempt), "blocked")
    expect("the service worker cannot make network requests", t.worker.eval(attempt), "blocked")

    seen = eventually(lambda: list(t.browser.problems), bool, timeout=3)
    check("the harness records such violations, so the clean-run check above means something", bool(seen), seen)


SECTIONS = (
    first_use,
    where_it_applies,
    matching,
    operations,
    filters,
    narrowing,
    several_profiles,
    editor_page,
    import_export,
    popup,
    at_rest,
    locking,
    idle_worker,
    hardening,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--browser", default="chrome", help="chrome, edge, or the path of a Chromium-based browser")
    parser.add_argument(
        "--browser-arg", action="append", default=[], metavar="ARG", help="extra browser flag (repeatable)"
    )
    parser.add_argument("--screenshots", metavar="DIR", help="also save screenshots of the pages there")
    args = parser.parse_args()

    binary = shutil.which(BROWSERS.get(args.browser, args.browser))
    if not binary:
        print(f"browser not found: {args.browser}", file=sys.stderr)
        return 2
    if args.screenshots:
        os.makedirs(args.screenshots, exist_ok=True)
    print(f"Browser: {binary}")

    env = Env(binary, args.browser_arg, args.screenshots)
    try:
        for section in SECTIONS:
            print(f"\n{section.__name__.replace('_', ' ')}")
            section(env)
    finally:
        env.close()

    print(f"\n{len(failures)} failed" if failures else "\nAll checks passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
