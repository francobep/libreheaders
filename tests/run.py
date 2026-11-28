#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreHeaders authors
"""End-to-end tests for LibreHeaders.

Loads the extension into a headless browser with a throwaway profile and
checks real behaviour: which headers a server actually receives and which
ones a page actually sees. Every server involved runs on 127.0.0.1; nothing
leaves the machine.

    python3 tests/run.py                     # Chrome
    python3 tests/run.py --browser edge
    python3 tests/run.py --screenshots /tmp/shots
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import Browser, CdpError, Page, port_of, start_origin  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BROWSERS = {"chrome": "google-chrome", "edge": "microsoft-edge"}
RESOLVER = "--host-resolver-rules=MAP *.test 127.0.0.1"  # *.test names reach our local server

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


def profile(pid: str, name: str, request=(), response=(), filters=()) -> dict:
    return {
        "id": pid,
        "name": name,
        "color": "#0f9d8a",
        "requestHeaders": list(request),
        "responseHeaders": list(response),
        "filters": list(filters),
    }


class Env:
    """What every section needs: the local web server, the browser, the editor and three web pages."""

    def __init__(self, binary: str, browser_args: list[str], shots: str | None):
        self.shots = shots
        self.origin = start_origin({})
        self.web = port_of(self.origin)
        self.downloads = tempfile.mkdtemp(prefix="ext-test-downloads-")

        self.browser = Browser(binary, (RESOLVER, *browser_args))
        self.browser.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": self.downloads})
        self.ext = self.browser.load_extension(str(ROOT / "extension"))
        self.worker = self.browser.attach(f"{self.ext}/background.js", kind="service_worker")
        self.editor = self.browser.open(f"chrome-extension://{self.ext}/ui/options.html", width=1280, height=800)
        self.editor.wait("!!document.querySelector('#profile')")
        # Ordinary web pages on three sites; requests are made from these.
        self.one = self.browser.open(f"http://one.test:{self.web}/")
        self.two = self.browser.open(f"http://two.test:{self.web}/")
        self.sub = self.browser.open(f"http://sub.one.test:{self.web}/")

    def store(self, profiles: list[dict], active: str, paused: bool = False) -> None:
        state = {"version": 1, "paused": paused, "activeId": active, "profiles": profiles}
        self.editor.eval(f"chrome.storage.local.set({{state: {json.dumps(state)}}})")

    def stored_state(self):
        return self.editor.eval("chrome.storage.local.get('state').then(d => d.state)")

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


def has(name: str):
    return lambda seen: name in seen["request"]


def lacks(name: str):
    return lambda seen: name not in seen["request"]


# ------------------------------------------------------------------ sections


def operations(t: Env) -> None:
    """Every operation, with no URL filter."""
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
    kinds = editor.eval("chrome.declarativeNetRequest.getDynamicRules().then(rules => rules.map(r => r.action.type))")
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
    installed = t.editor.eval("chrome.declarativeNetRequest.getDynamicRules().then(r => r.length)")
    expect("...and installs no rules", installed, 0)

    inert = [flt("domain", "one.test", enabled=False), flt("domain", "  ")]
    t.store([profile("main", "Main", SIMPLE, filters=inert)], "main")
    expect(
        "disabled and blank filters do not restrict",
        t.until(two, has("x-test"))["request"].get("x-test"),
        "hello",
    )


def profiles_and_pause(t: Env) -> None:
    both = [profile("main", "Main", SIMPLE), profile("alt", "Alt", [header("set", "X-Alt", "1")])]
    t.store(both, "alt")
    seen = t.until(t.one, has("x-alt"))["request"]
    check("only the active profile applies", seen.get("x-alt") == "1" and "x-test" not in seen, seen)

    t.store(both, "alt", paused=True)
    check("pausing stops every change", "x-alt" not in t.until(t.one, lacks("x-alt"))["request"])
    badge = t.editor.wait("chrome.action.getBadgeText({}).then(t => t === 'off' && t)")
    expect("badge shows the pause", badge, "off")


def editor_page(t: Env) -> None:
    editor, one, two = t.editor, t.one, t.two
    requests, responses, urls = (
        "[data-section=requestHeaders]",
        "[data-section=responseHeaders]",
        "[data-section=filters]",
    )

    editor.wait("document.querySelector('#profile').value === 'alt' && !document.querySelector('#enabled').checked")
    expect(
        "the editor follows changes made elsewhere",
        editor.eval("document.querySelector('#banner').innerText.trim()"),
        "Paused: no headers are being changed.",
    )
    editor.type("#enabled", True)
    editor.type(f"{requests} .row .name", "X-From-UI")
    editor.type(f"{requests} .row .value", "typed")
    seen = t.until(one, has("x-from-ui"))
    expect("typing in the editor changes real requests", seen["request"].get("x-from-ui"), "typed")

    editor.click(f"{responses} .add")
    editor.type(f"{responses} .row .name", "X-Resp-UI")
    editor.type(f"{responses} .row .value", "")
    seen = t.until(one, lambda r: "x-resp-ui" in r["response"])
    expect("a header can be set to an empty value", seen["response"].get("x-resp-ui"), "")

    editor.click(f"{urls} .add")
    editor.type(f"{urls} .row .value", "two.test")
    check(
        "a filter typed in the editor narrows the profile",
        "x-from-ui" not in t.until(one, lacks("x-from-ui"))["request"]
        and t.until(two, has("x-from-ui"))["request"].get("x-from-ui") == "typed",
    )
    expect(
        "the filter hint says so",
        editor.eval(f"document.querySelector('{urls} .hint').textContent"),
        "Only requests that match one of these are changed.",
    )

    # A credential with no filter goes to every site: the editor says so.
    warning = "(e => !e.hidden && e.textContent)(document.querySelector('#secret-warning'))"
    editor.type(f"{requests} .row .name", "Authorization")
    expect("a credential limited by a filter raises no warning", editor.eval(warning), False)
    editor.click(f"{urls} .row .remove")
    text = editor.wait(warning)
    check(
        "a credential sent to every site is pointed out",
        text.startswith('"Authorization" is sent to every site'),
        text,
    )
    editor.type(f"{requests} .row .name", "X-From-UI")
    editor.wait("document.querySelector('#secret-warning').hidden")

    editor.type("#profile-name", "Renamed")
    editor.click("#duplicate-profile")
    editor.wait("document.querySelector('#profile').selectedOptions[0].textContent === 'Renamed copy'")
    state = editor.wait("chrome.storage.local.get('state').then(d => d.state.profiles.length === 3 && d.state)")
    ids = [p["id"] for p in state["profiles"]]
    ids += [r["id"] for p in state["profiles"] for k in ("requestHeaders", "responseHeaders", "filters") for r in p[k]]
    check(
        "duplicating a profile copies its rows under new ids",
        len(ids) == len(set(ids))
        and state["profiles"][2]["requestHeaders"][0]["name"] == "X-From-UI"
        and state["activeId"] == state["profiles"][2]["id"],
        state,
    )
    editor.click("#delete-profile")
    label = editor.eval("document.querySelector('#delete-profile').textContent")
    expect("deleting needs a second click", label, "Click again to delete")
    editor.click("#delete-profile")
    state = editor.wait("chrome.storage.local.get('state').then(d => d.state.profiles.length === 2 && d.state)")
    expect("deleting the active profile activates another", state["activeId"], "main")
    t.shot(editor, "editor-after.png")


def import_export(t: Env) -> None:
    editor = t.editor
    editor.click("#export-all")
    exported = wait_for_file(t.downloads)
    data = json.loads(exported.read_text())
    check(
        "export writes every profile",
        data.get("app") == "libreheaders" and [p["name"] for p in data["profiles"]] == ["Main", "Renamed"],
        data,
    )
    set_file_input(editor, "#import-file", str(exported))
    state = editor.wait("chrome.storage.local.get('state').then(d => d.state.profiles.length === 4 && d.state)")
    ids = [p["id"] for p in state["profiles"]]
    check(
        "import adds the profiles without replacing or activating anything",
        [p["name"] for p in state["profiles"]] == ["Main", "Renamed", "Main", "Renamed"]
        and len(set(ids)) == 4
        and state["activeId"] == "main",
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
    expect("rejected files add nothing", len(t.stored_state()["profiles"]), 4)


def popup(t: Env) -> None:
    page = t.browser.open(f"chrome-extension://{t.ext}/ui/popup.html", width=660, height=560)
    page.wait("!!document.querySelector('#profile')")
    check(
        "the popup is the same editor, without file buttons",
        page.eval("!!document.querySelector('#open-tab') && !document.querySelector('#import')"),
    )
    t.shot(page, "popup.png")
    page.close()


def hardening(t: Env) -> None:
    """Security properties. Runs last: the probes at the end trigger violations on purpose."""
    editor = t.editor
    check(
        "the whole run caused no uncaught error, console.error or CSP violation",
        not t.browser.problems,
        t.browser.problems,
    )

    hostile = [
        {
            "id": "__proto__",
            "name": 7,
            "color": "javascript:alert(1)",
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
        and cleaned[0]["filters"] == [],
        cleaned,
    )

    smuggle = profile("s", "S", [header("set", "X-A", "1\r\nX-Injected: 1"), header("set", "X-B: 1\r\nX-C", "2")])
    compiled = editor.eval(
        f"""import('/lib/rules.js').then(m => m.compileRules(
          {{version: 1, paused: false, activeId: 's', profiles: [{json.dumps(smuggle)}]}},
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


SECTIONS = (operations, filters, profiles_and_pause, editor_page, import_export, popup, hardening)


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
