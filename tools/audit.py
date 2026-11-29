#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreHeaders authors
"""Checks the security promises this project makes about its own source.

Every claim in README.md and docs/THREAT-MODEL.md that can be checked by
reading files is checked here, so that a change which breaks one fails CI
instead of going unnoticed. Standard library only; it runs anywhere.

    python3 tools/audit.py                 # the working tree
    python3 tools/audit.py --tag v1.2.3    # also: this is what the tag releases

To change what the extension may do, change POLICY below in the same commit.
That makes a wider permission or a new network request impossible to miss in
review.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXTENSION = ROOT / "extension"

POLICY = {
    # Exactly these, no more and no fewer. docs/PERMISSIONS.md explains each one.
    "permissions": ["declarativeNetRequestWithHostAccess", "storage"],
    "host_permissions": ["<all_urls>"],
    "content_security_policy": (
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; "
        "require-trusted-types-for 'script'; trusted-types 'none'"
    ),
    # Every browser API the code touches: the extension's whole reach, on one screen.
    "chrome_api": [
        "action.setBadgeBackgroundColor",
        "action.setBadgeText",
        "action.setTitle",
        "declarativeNetRequest.getSessionRules",
        "declarativeNetRequest.isRegexSupported",
        "declarativeNetRequest.updateSessionRules",
        "runtime.getManifest",
        "runtime.onInstalled.addListener",
        "runtime.onStartup.addListener",
        "runtime.openOptionsPage",
        "storage.local.get",
        "storage.local.remove",
        "storage.local.set",
        "storage.onChanged.addListener",
        "storage.session.get",
        "storage.session.remove",
        "storage.session.set",
        "tabs.query",
    ],
    # The one file that may ask which tab is in front. It does so for the popup,
    # to offer that tab's site; the address is stored only if the user adds it.
    "tab_readers": ["ui/editor.js"],
    # What may reach the disk: one call, in one file, and what it writes is the
    # encrypted vault. Everything else the extension keeps is in memory
    # (chrome.storage.session, session rules) and gone when the browser closes.
    "disk_writes": {"lib/store.js": ["chrome.storage.local.set({ vault: await seal(unlocked, plaintext) })"]},
    # The one file that may use the Web Crypto API, and the algorithms it names.
    "crypto_file": "lib/vault.js",
    "crypto_algorithms": ["AES-GCM", "PBKDF2", "SHA-256"],
    "kdf_iterations_at_least": 600_000,
    # Where a link in the extension's pages may lead: the project's own pages and
    # nowhere else. A link is followed only when a person clicks it.
    "links": [
        "https://github.com/francobep/libreheaders",
        "https://github.com/francobep/libreheaders/blob/main/CHANGELOG.md",
        "https://github.com/francobep/libreheaders/blob/main/CONTRIBUTING.md",
        "https://github.com/francobep/libreheaders/blob/main/LICENSE",
        "https://github.com/francobep/libreheaders/blob/main/PRIVACY.md",
        "https://github.com/francobep/libreheaders/blob/main/SECURITY.md",
        "https://github.com/francobep/libreheaders/blob/main/docs/AUDIT.md",
        "https://github.com/francobep/libreheaders/blob/main/docs/PERMISSIONS.md",
        "https://github.com/francobep/libreheaders/blob/main/docs/THREAT-MODEL.md",
        "https://github.com/francobep/libreheaders/graphs/contributors",
        "https://github.com/francobep/libreheaders/issues",
    ],
    # Where the code itself clicks something, and how many times: the download of
    # a file it has just made (lib/dom.js), the file picker and "Undo" on Ctrl+Z
    # (ui/editor.js). No code clicks a link.
    "clicks": {"lib/dom.js": 1, "ui/editor.js": 2},
    # Files allowed to make a network request: none. The content security
    # policy above has no connect-src, so the browser would refuse one anyway.
    "fetch_calls": {},
}

# Manifest keys that would widen what the extension can reach or who can reach it.
FORBIDDEN_MANIFEST_KEYS = (
    "chrome_url_overrides",
    "content_scripts",
    "devtools_page",
    "externally_connectable",
    "key",
    "oauth2",
    "optional_host_permissions",
    "optional_permissions",
    "sandbox",
    "update_url",
    "web_accessible_resources",
)

# What may be in the extension folder: source a person can read, and icons.
ALLOWED_SUFFIXES = {".css", ".html", ".js", ".json", ".png"}
MAX_LINE_LENGTH = 160  # nothing minified or bundled
MAX_FILE_BYTES = 100_000

# Constructs that have no business in this extension, keyed by pattern; the value names the check.
FORBIDDEN_IN_JS = {
    r"\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\bsrcdoc\b": "no markup is built from a string",
    r"\bdocument\s*\.\s*write": "no markup is written into the document",
    r"\beval\s*\(|\bnew\s+Function\b|\bimportScripts\b": "no code is built from a string",
    r"\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bWebTransport\b|RTCPeerConnection\b|\bRTCDataChannel\b": "no network channel of any kind",
    r"\bchrome\s*\.\s*storage\s*\.\s*sync\b": "settings are never put in synced storage",
    r"\bdocument\s*\.\s*cookie\b|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b": "nothing is stored outside chrome.storage",
    r"\bchrome\s*\.\s*(scripting|debugger|cookies|history|downloads|nativeMessaging|webRequest|proxy)\b": "no browser API that reads or controls other data",
}

# The header every source file starts with. (The markers stop the REUSE tool
# from reading this line as the licence of this file.)
# REUSE-IgnoreStart
LICENCE_TAG = "SPDX-License-Identifier: GPL-3.0-or-later"
# REUSE-IgnoreEnd

# chrome.a.b.c, written without the leading "chrome.".
CHROME_API = re.compile(r"\bchrome\.((?:[A-Za-z]+\.)*[A-Za-z]+)")

# import(...), or an import/export whose source is not a relative path.
NOT_A_LOCAL_STATIC_IMPORT = re.compile(
    r"""\bimport\s*\(|^\s*import\s+['"](?!\.{1,2}/)|^\s*(?:import\b.*|export\b.*|\})\s*\bfrom\s+['"](?!\.{1,2}/)"""
)

# Ways to make a link or go somewhere without link() in lib/dom.js.
LINK_MAKING = "|".join(
    (
        r"\.href\s*=(?!=)",
        r"setAttribute\(\s*['\"](?:href|src|action|formaction|ping)['\"]",
        r"createElement\(\s*['\"]a['\"]",
        r"\bwindow\s*\.\s*open\b",
        r"(?<![.\w$])open\s*\(",
        r"\blocation\s*\.\s*(?:assign|replace|href)\b",
        r"\blocation\s*=(?!=)",
        r"\bnavigation\s*\.\s*navigate\b",
    )
)

# link() or the list of addresses under another name: a second list, a renamed
# or wholesale import, or the function handed around as a value would let a
# link escape the two checks above.
LINK_BY_ANOTHER_NAME = "|".join(
    (
        r"\b(?:const|let|var)\s+LINKS\b",
        r"\bLINKS\s*=(?!=)",
        r"\blink\s+as\b",
        r"\bimport\s*\*",
        r"[=(,:\[]\s*link\s*(?:[;,)\]}]|$)",
    )
)
# An import list names link() without handing it around, so it is set aside first.
IMPORT_LIST = r"\bimport\s*\{[^}]*\}\s*from\b"

# The only shapes a line of lib/links.js may have: the address is one plain string.
LINKS_FILE_LINE = r"export const LINKS = Object\.freeze\(\{|  [A-Za-z]+: 'https://[A-Za-z0-9./_-]+',|\}\);"

# The extension API under any spelling but "chrome.name": an alias, a computed
# name or a destructuring would let a call escape the list in the policy.
API_BY_ANOTHER_NAME = r"\bchrome\b(?!\s*\.\s*[A-Za-z])"

# A browser's name as a word. The lower-case "chrome." of the extension API does not match.
BROWSER_NAME = re.compile(r"\b(Chrome|Chromium|Edge|Firefox|Safari|Opera|Brave)\b")

failures: list[str] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    print(f"  {'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f"\n         -> {detail}"))
    if not ok:
        failures.append(name)


def source_files(suffix: str) -> list[Path]:
    return sorted(EXTENSION.rglob(f"*{suffix}"))


def relative(path: Path) -> str:
    return path.relative_to(EXTENSION).as_posix()


def code_lines(text: str) -> list[str]:
    """The lines of a script without its comments.

    JSDoc names types as chrome.x.Y and import('./file.js').Name; those are
    not uses of an API or imports of a module, so two checks look at code only.
    """
    lines = []
    for line in text.splitlines():
        if not line.lstrip().startswith(("*", "/*", "//")):
            lines.append(re.sub(r"/\*.*?\*/", "", line))
    return lines


def audit_manifest(manifest: dict) -> None:
    print("\nmanifest")
    check("Manifest V3", manifest.get("manifest_version") == 3, manifest.get("manifest_version"))
    check(
        "permissions are exactly the documented ones",
        sorted(manifest.get("permissions", [])) == POLICY["permissions"],
        manifest.get("permissions"),
    )
    check(
        "host permissions are exactly the documented ones",
        manifest.get("host_permissions", []) == POLICY["host_permissions"],
        manifest.get("host_permissions"),
    )
    csp = manifest.get("content_security_policy", {})
    check(
        "content security policy is the documented one",
        csp == {"extension_pages": POLICY["content_security_policy"]},
        csp,
    )
    present = [key for key in FORBIDDEN_MANIFEST_KEYS if key in manifest]
    check("no content scripts, web-accessible resources or other widening keys", not present, present)
    worker = manifest.get("background", {})
    check(
        "the service worker is a local ES module",
        worker == {"service_worker": "background.js", "type": "module"},
        worker,
    )


def audit_files() -> None:
    print("\nfiles")
    odd, long_lines, big = [], [], []
    for path in sorted(EXTENSION.rglob("*")):
        name = relative(path)
        if path.is_symlink():
            odd.append(f"{name} (symlink)")
        if path.is_dir():
            continue
        if name != "LICENSE" and path.suffix not in ALLOWED_SUFFIXES:
            odd.append(name)
        if path.name.startswith("."):
            odd.append(f"{name} (hidden)")
        if path.stat().st_size > MAX_FILE_BYTES:
            big.append(name)
        if path.suffix in {".css", ".html", ".js"}:
            for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                if len(line) > MAX_LINE_LENGTH:
                    long_lines.append(f"{name}:{number}")
    check("only readable source, icons and the licence are shipped", not odd, odd)
    check(f"no file is larger than {MAX_FILE_BYTES // 1000} kB", not big, big)
    check(f"no line is longer than {MAX_LINE_LENGTH} characters (nothing minified)", not long_lines, long_lines)

    missing = [
        relative(path)
        for suffix in (".css", ".html", ".js")
        for path in source_files(suffix)
        if LICENCE_TAG not in "\n".join(path.read_text("utf-8").splitlines()[:3])
    ]
    check("every source file states its licence", not missing, missing)
    check(
        "the shipped LICENSE is the project's LICENSE",
        (EXTENSION / "LICENSE").read_bytes() == (ROOT / "LICENSE").read_bytes(),
    )


def audit_javascript() -> None:
    print("\njavascript")
    scripts = {relative(path): path.read_text(encoding="utf-8") for path in source_files(".js")}

    for pattern, reason in FORBIDDEN_IN_JS.items():
        hits = [
            f"{name}:{number}"
            for name, text in scripts.items()
            for number, line in enumerate(text.splitlines(), 1)
            if re.search(pattern, line)
        ]
        check(reason, not hits, hits)

    calls = {name: len(re.findall(r"\bfetch\s*\(", text)) for name, text in scripts.items()}
    calls = {name: count for name, count in calls.items() if count}
    check("network requests are made only where the policy says", calls == POLICY["fetch_calls"], calls)

    used = sorted({api for text in scripts.values() for line in code_lines(text) for api in CHROME_API.findall(line)})
    extra = [api for api in used if api not in POLICY["chrome_api"]]
    unused = [api for api in POLICY["chrome_api"] if api not in used]
    check("only the browser APIs listed in the policy are used", not extra, extra)
    check("the policy lists no browser API that is not used", not unused, unused)
    aliased = [
        f"{name}: {line.strip()}"
        for name, text in scripts.items()
        for line in code_lines(text)
        if re.search(API_BY_ANOTHER_NAME, line)
    ]
    check("the browser API is always written out as chrome.name, so that list is complete", not aliased, aliased)

    remote = [
        name
        for name, text in scripts.items()
        if any(NOT_A_LOCAL_STATIC_IMPORT.search(line) for line in code_lines(text))
    ]
    check("modules are imported statically, from this folder only", not remote, remote)

    links_file = scripts.get("lib/links.js", "")
    listed = sorted(re.findall(r"'(https?://[^']*)'", links_file))
    check("the pages link only to the addresses in the policy", listed == sorted(POLICY["links"]), listed)
    odd = [line for line in code_lines(links_file) if line.strip() and not re.fullmatch(LINKS_FILE_LINE, line)]
    check("the file of addresses holds plain strings and nothing else", not odd, odd)
    code = {name: "\n".join(code_lines(text)) for name, text in scripts.items() if name != "lib/dom.js"}
    loose = [name for name, text in code.items() if re.search(r"\blink\s*\((?!\s*LINKS\.\w+\s*[,)])", text)]
    check("every link out of the extension is one of those", not loose, loose)
    makers = [name for name, text in code.items() if re.search(LINK_MAKING, text)]
    check("only the DOM builder can make a link or open a window", not makers, makers)
    clicks = {name: len(re.findall(r"\.click\s*\(", "\n".join(code_lines(text)))) for name, text in scripts.items()}
    clicks = {name: count for name, count in clicks.items() if count}
    check("the code clicks nothing but what the policy lists", clicks == POLICY["clicks"], clicks)
    setters = [name for name, text in code.items() if re.search(r"\b(?:set|remove|toggle)Attribute\w*\s*\(", text)]
    check("attributes are set only by the DOM builder", not setters, setters)

    def plain_names(found: re.Match) -> str:
        """An import list without the plain mention of link(); "link as other" stays and is caught."""
        return re.sub(r"\blink\b(?!\s+as\b)", "", found[0])

    renamed = [
        name
        for name, text in code.items()
        if name != "lib/links.js" and re.search(LINK_BY_ANOTHER_NAME, re.sub(IMPORT_LIST, plain_names, text), re.M)
    ]
    check("link() and the list of addresses go by no other name", not renamed, renamed)

    readers = sorted(name for name, text in scripts.items() if re.search(r"\bchrome\s*\.\s*tabs\b", text))
    check("one file asks which tab is in front, and only that", readers == POLICY["tab_readers"], readers)

    audit_storage({name: "\n".join(code_lines(text)) for name, text in scripts.items()})


def audit_storage(code: dict[str, str]) -> None:
    """What reaches the disk, and how it is encrypted. `code` is every script without its comments."""
    print("\nencryption at rest")
    writes = {
        name: re.findall(r"chrome\.storage\.local\.set\(.*\)", text)
        for name, text in code.items()
        if "chrome.storage.local.set" in text
    }
    check("the only thing written to disk is the encrypted vault", writes == POLICY["disk_writes"], writes)

    persistent = [name for name, text in code.items() if re.search(r"\b(update|get)DynamicRules\b", text)]
    check("header rules are session rules, which the browser keeps in memory only", not persistent, persistent)

    users = sorted(name for name, text in code.items() if re.search(r"\bcrypto\s*\.\s*subtle\b|\bCryptoKey\b", text))
    check("one file does all the cryptography", users == [POLICY["crypto_file"]], users)
    vault = code.get(POLICY["crypto_file"], "")
    named = sorted(set(re.findall(r"'((?:AES|RSA|ECDH?|HKDF|PBKDF2|SHA|HMAC|X25519|Ed25519)[A-Za-z0-9-]*)'", vault)))
    check("it uses AES-GCM and PBKDF2 with SHA-256, nothing else", named == POLICY["crypto_algorithms"], named)
    rounds = [int(found.replace("_", "")) for found in re.findall(r"KDF_ITERATIONS\s*=\s*([\d_]+)", vault)]
    floor = POLICY["kdf_iterations_at_least"]
    check(f"keys are derived with at least {floor} rounds", bool(rounds) and min(rounds) >= floor, rounds)
    weak = re.findall(r"Math\s*\.\s*random", "\n".join(code.values()))
    check("nothing uses a non-cryptographic random number", not weak, weak)


class PageScan(HTMLParser):
    """Collects what a page loads and anything inline. Tag and attribute names arrive in lower case."""

    URL_ATTRIBUTES = ("src", "href", "action", "formaction", "data", "poster", "srcset", "ping")

    def __init__(self) -> None:
        super().__init__()
        self.inline: list[str] = []
        self.remote: list[str] = []
        self._in_script = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "script":
            self._in_script = True
            src = attributes.get("src") or ""
            if attributes.get("type") != "module" or not re.fullmatch(r"[\w./-]+\.js", src):
                self.inline.append(f"<script> that is not a local module: {attributes}")
        if tag in ("style", "iframe", "object", "embed", "base"):
            self.inline.append(f"<{tag}> element")
        if tag == "meta" and "http-equiv" in attributes:
            self.inline.append("<meta http-equiv>, which could send the page elsewhere or change its policy")
        for name, value in attrs:
            if name == "style" or name.startswith("on"):
                self.inline.append(f"{name} attribute on <{tag}>")
            if name in self.URL_ATTRIBUTES and re.match(r"\s*(?:[a-z][a-z0-9+.-]*:|//)", value or "", re.IGNORECASE):
                self.remote.append(f"<{tag} {name}={value!r}>")

    def handle_endtag(self, tag: str) -> None:
        if tag == "script":
            self._in_script = False

    def handle_data(self, data: str) -> None:
        if self._in_script and data.strip():
            self.inline.append("a script element with content")


def audit_pages() -> None:
    print("\npages")
    inline, remote = [], []
    for path in source_files(".html"):
        scan = PageScan()
        scan.feed(path.read_text(encoding="utf-8"))
        scan.close()
        inline += [f"{relative(path)}: {found}" for found in scan.inline]
        remote += [f"{relative(path)}: {found}" for found in scan.remote]
    for path in source_files(".css"):
        if re.search(r"@import|url\(", path.read_text(encoding="utf-8"), re.IGNORECASE):
            remote.append(relative(path))
    check("pages load scripts only as local modules, with nothing inline", not inline, inline)
    check("pages and stylesheets reference no outside resource", not remote, remote)


def audit_documents() -> None:
    """docs/PERMISSIONS.md says it is checked against the policy; this is that check."""
    print("\ndocuments")
    page = (ROOT / "docs" / "PERMISSIONS.md").read_text(encoding="utf-8")
    # The first column of the table under "Every browser API call", with ".addListener" left off.
    table = page.split("## Every browser API call", 1)[-1].split("\n## ", 1)[0]
    cells = [line.split("|")[1] for line in table.splitlines() if line.startswith("| `")]
    named = sorted(name.removesuffix(".addListener") for cell in cells for name in re.findall(r"`([A-Za-z.]+)`", cell))
    used = sorted(api.removesuffix(".addListener") for api in POLICY["chrome_api"])
    differ = sorted(set(named) ^ set(used))
    check("docs/PERMISSIONS.md lists exactly the browser APIs in the policy", named == used, differ)
    asked = POLICY["permissions"] + POLICY["host_permissions"]
    unnamed = [permission for permission in asked if f"`{permission}`" not in page]
    check("docs/PERMISSIONS.md names every permission in the policy", not unnamed, unnamed)


def audit_store_rules(manifest: dict) -> None:
    """Limits set by the Chrome Web Store and Edge Add-ons (see docs/STORE-SUBMISSION.md)."""
    print("\nstore rules")
    name, description = manifest.get("name", ""), manifest.get("description", "")
    check("the name is at most 75 characters", 0 < len(name) <= 75, len(name))
    check("the description is at most 132 characters", 0 < len(description) <= 132, len(description))

    wrong = []
    for size, file in manifest.get("icons", {}).items():
        header = (EXTENSION / file).read_bytes()[:24]
        width, height = int.from_bytes(header[16:20], "big"), int.from_bytes(header[20:24], "big")
        if header[:8] != b"\x89PNG\r\n\x1a\n" or (width, height) != (int(size), int(size)):
            wrong.append(f"{file}: {width}x{height}")
    check("icons are PNG files of the size they are declared as", not wrong, wrong)
    check("there is a 128 px icon", "128" in manifest.get("icons", {}), sorted(manifest.get("icons", {})))

    # Edge does not accept an extension that names another browser, so the
    # interface says "the browser". Comments may name one; what users see may not.
    named = [name, description] if BROWSER_NAME.search(f"{name} {description}") else []
    for path in source_files(".js") + source_files(".html"):
        text = path.read_text(encoding="utf-8")
        lines = code_lines(text) if path.suffix == ".js" else text.splitlines()
        named += [f"{relative(path)}: {line.strip()}" for line in lines if BROWSER_NAME.search(line)]
    check("the name, description and interface name no particular browser", not named, named)


def audit_versions(manifest: dict, tag: str | None) -> None:
    print("\nversions")
    version = manifest.get("version", "")
    check("the version is three numbers", bool(re.fullmatch(r"\d+\.\d+\.\d+", version)), version)
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    check("package.json carries the same version", package.get("version") == version, package.get("version"))
    check("package.json declares no runtime dependencies", not package.get("dependencies"), package.get("dependencies"))
    if tag is not None:
        check("the tag matches the manifest version", tag == f"v{version}", f"tag {tag}, manifest {version}")
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        dated = re.search(rf"^## \[{re.escape(version)}\] - \d{{4}}-\d{{2}}-\d{{2}}$", changelog, re.MULTILINE)
        check("CHANGELOG.md has a dated section for this version", bool(dated), f"no '## [{version}] - YYYY-MM-DD'")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tag", help="a release tag (vX.Y.Z) that must match the manifest and the changelog")
    args = parser.parse_args()

    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    audit_manifest(manifest)
    audit_files()
    audit_javascript()
    audit_pages()
    audit_documents()
    audit_store_rules(manifest)
    audit_versions(manifest, args.tag)

    print(f"\n{len(failures)} failed" if failures else "\nAll checks passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
