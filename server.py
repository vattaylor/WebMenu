#!/usr/bin/env python3
"""Local web server for the YAML-configured site menu."""

from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
import ssl
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlparse

import yaml

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
CONFIG_DIR = Path(os.environ.get("WEBMENU_CONFIG_DIR", ROOT))
CONFIG_PATH = CONFIG_DIR / "config.yaml"
LINKS_PATH = CONFIG_DIR / "links.yaml"
CACHE_DIR = Path(os.environ.get("WEBMENU_CACHE_DIR", CONFIG_DIR / ".cache" / "favicons"))
ICONS_DIR = PUBLIC / "icons" / "lucide"
HOST = os.environ.get("WEBMENU_HOST", "127.0.0.1")
PORT = int(os.environ.get("WEBMENU_PORT", "8080"))
USER_AGENT = "Mozilla/5.0 (compatible; WebMenu/1.0)"
MAX_FAVICON_BYTES = 512 * 1024
FAVICON_TTL_SECONDS = 24 * 60 * 60
SSL_CONTEXT = ssl.create_default_context()

config_lock = threading.Lock()
status_lock = threading.Lock()
status_cache: dict[str, dict] = {"checked_at": 0, "sites": {}}


class IconLinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.hrefs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "link":
            return
        attr = {k.lower(): (v or "") for k, v in attrs}
        rel = attr.get("rel", "").lower()
        href = attr.get("href", "").strip()
        if href and ("icon" in rel or rel == "shortcut icon"):
            self.hrefs.append(href)


def read_yaml(path: Path) -> dict:
    if not path.exists():
        return {}
    with path.open("r", encoding="utf-8") as handle:
        return yaml.safe_load(handle) or {}


def write_yaml(path: Path, header: str, data: dict) -> None:
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        handle.write(header)
        yaml.safe_dump(
            data,
            handle,
            default_flow_style=False,
            sort_keys=False,
            allow_unicode=True,
            indent=2,
        )
    tmp_path.replace(path)


def load_config() -> dict:
    data = read_yaml(CONFIG_PATH)
    links = read_yaml(LINKS_PATH)
    # Older single-file configs kept site and groups in config.yaml.
    if "site" in links or "groups" in links:
        data["site"] = links.get("site") or {}
        data["groups"] = links.get("groups") or []
    data.setdefault("site", {})
    data.setdefault("settings", {})
    data.setdefault("color_schemes", {})
    data.setdefault("groups", [])
    return data


def save_config(data: dict) -> None:
    settings = {key: value for key, value in data.items() if key not in {"site", "groups"}}
    write_yaml(
        CONFIG_PATH,
        "# Web Menu configuration\n"
        "# Appearance and runtime settings live here.\n"
        "# Site title and grouped links are in links.yaml.\n"
        "# Restart is not required: the server reloads this file on each request.\n\n",
        settings,
    )
    write_yaml(
        LINKS_PATH,
        "# Web Menu links\n"
        "# Site title and grouped links live here.\n"
        "# Restart is not required: the server reloads this file on each request.\n\n",
        {
            "site": data.get("site") or {},
            "groups": data.get("groups") or [],
        },
    )


def is_http_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def configured_urls(config: dict) -> list[str]:
    urls: list[str] = []
    for group in config.get("groups") or []:
        for link in group.get("links") or []:
            url = str(link.get("url") or "").strip()
            if is_http_url(url):
                urls.append(url)
    return urls


def request_url(url: str, timeout: float, method: str = "GET") -> tuple[int, bytes, str, str]:
    req = urllib.request.Request(
        url,
        method=method,
        headers={"User-Agent": USER_AGENT, "Accept": "*/*"},
    )
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as resp:
        content_type = resp.headers.get("Content-Type", "application/octet-stream")
        body = resp.read(MAX_FAVICON_BYTES + 1)
        return resp.status, body, content_type, resp.geturl()


def check_site(url: str, timeout: float) -> dict:
    headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    last_error = "unreachable"
    for method in ("HEAD", "GET"):
        try:
            req = urllib.request.Request(url, method=method, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as resp:
                return {"online": True, "status": resp.status, "error": None}
        except urllib.error.HTTPError as exc:
            if method == "HEAD" and exc.code in {405, 501}:
                last_error = f"HTTP {exc.code}"
                continue
            return {"online": True, "status": exc.code, "error": None}
        except Exception as exc:  # noqa: BLE001 - report any network failure as offline
            last_error = str(exc.__class__.__name__)
            if method == "HEAD":
                continue
            return {"online": False, "status": None, "error": last_error}
    return {"online": False, "status": None, "error": last_error}


def refresh_status(config: dict | None = None) -> dict:
    config = config or load_config()
    timeout = float(config.get("settings", {}).get("availability_timeout_seconds") or 5)
    urls = configured_urls(config)
    results: dict[str, dict] = {}
    if urls:
        workers = min(12, max(1, len(urls)))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {pool.submit(check_site, url, timeout): url for url in urls}
            for future in as_completed(futures):
                url = futures[future]
                try:
                    results[url] = future.result()
                except Exception as exc:  # noqa: BLE001
                    results[url] = {"online": False, "status": None, "error": str(exc)}
    payload = {"checked_at": int(time.time()), "sites": results}
    with status_lock:
        status_cache.clear()
        status_cache.update(payload)
    return payload


def looks_like_image(content_type: str, body: bytes) -> bool:
    if not body or len(body) > MAX_FAVICON_BYTES:
        return False
    ctype = content_type.split(";")[0].strip().lower()
    if ctype.startswith("image/"):
        return True
    signatures = (
        b"\x00\x00\x01\x00",
        b"\x89PNG",
        b"GIF8",
        b"\xff\xd8\xff",
        b"RIFF",
        b"<svg",
        b"<?xml",
    )
    return body.startswith(signatures)


def cache_key(url: str) -> str:
    parsed = urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}".lower()
    return hashlib.sha256(origin.encode("utf-8")).hexdigest()


def read_favicon_cache(url: str) -> tuple[bytes, str] | None:
    key = cache_key(url)
    meta_path = CACHE_DIR / f"{key}.json"
    data_path = CACHE_DIR / f"{key}.bin"
    if not meta_path.exists() or not data_path.exists():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if time.time() - float(meta.get("saved_at", 0)) > FAVICON_TTL_SECONDS:
            return None
        return data_path.read_bytes(), str(meta.get("content_type") or "image/x-icon")
    except (OSError, json.JSONDecodeError, ValueError):
        return None


def write_favicon_cache(url: str, body: bytes, content_type: str) -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    key = cache_key(url)
    (CACHE_DIR / f"{key}.bin").write_bytes(body)
    (CACHE_DIR / f"{key}.json").write_text(
        json.dumps({"saved_at": time.time(), "content_type": content_type, "url": url}),
        encoding="utf-8",
    )


def fetch_html(url: str, timeout: float) -> tuple[bytes, str] | None:
    try:
        status, body, content_type, final_url = request_url(url, timeout=timeout, method="GET")
        if status < 400 and "html" in (content_type or "").lower():
            return body, final_url or url
    except Exception:
        return None
    return None


def discover_favicon_urls(page_url: str, timeout: float) -> list[str]:
    parsed = urlparse(page_url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    candidates = [
        urljoin(origin + "/", "favicon.ico"),
        urljoin(origin + "/", "favicon.png"),
        urljoin(origin + "/", "apple-touch-icon.png"),
        urljoin(origin + "/", "Content/Images/Icons/favicon-32x32.png"),
        urljoin(origin + "/", "Content/Images/logo.svg"),
    ]
    html_pages = [page_url]
    login_url = urljoin(origin + "/", "login")
    if login_url not in html_pages:
        html_pages.append(login_url)

    for html_url in html_pages:
        fetched = fetch_html(html_url, timeout)
        if not fetched:
            continue
        body, base_url = fetched
        parser = IconLinkParser()
        parser.feed(body.decode("utf-8", errors="ignore"))
        for href in parser.hrefs:
            absolute = urljoin(base_url, href)
            if is_http_url(absolute) and absolute not in candidates:
                candidates.insert(0, absolute)
        # Also try favicon.ico next to the redirected page, e.g. /web/favicon.ico.
        redirected = urljoin(base_url, "favicon.ico")
        if is_http_url(redirected) and redirected not in candidates:
            candidates.append(redirected)
        break
    return candidates


def fetch_favicon(page_url: str, timeout: float) -> tuple[bytes, str] | None:
    cached = read_favicon_cache(page_url)
    if cached:
        return cached
    for candidate in discover_favicon_urls(page_url, timeout):
        try:
            status, body, content_type, _final_url = request_url(candidate, timeout=timeout, method="GET")
            if status < 400 and looks_like_image(content_type, body):
                write_favicon_cache(page_url, body, content_type.split(";")[0].strip())
                return body, content_type.split(";")[0].strip()
        except Exception:
            continue
    return None


def list_icons() -> list[str]:
    if not ICONS_DIR.exists():
        return []
    return sorted(path.stem for path in ICONS_DIR.glob("*.svg"))


def icon_exists(name: str) -> bool:
    return bool(re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name or "")) and (
        ICONS_DIR / f"{name}.svg"
    ).is_file()


ID_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (value or "").lower()).strip("-")
    return slug or "group"


def unique_id(base: str, used: set[str]) -> str:
    candidate = base if ID_RE.fullmatch(base) else slugify(base)
    suffix = 2
    original = candidate
    while candidate in used:
        candidate = f"{original}-{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def normalize_icon(name: str, fallback: str) -> str:
    icon = str(name or "").strip()
    if icon_exists(icon):
        return icon
    if icon_exists(fallback):
        return fallback
    raise ValueError(f"Unknown icon: {icon or fallback}")


def apply_menu_update(config: dict, payload: dict) -> None:
    site = config.setdefault("site", {})
    if "title" in payload:
        title = str(payload.get("title") or "").strip()
        if not title:
            raise ValueError("Site title is required")
        site["title"] = title
    if "subtitle" in payload:
        site["subtitle"] = str(payload.get("subtitle") or "").strip()

    if "groups" not in payload:
        return
    groups_in = payload.get("groups")
    if not isinstance(groups_in, list):
        raise ValueError("groups must be a list")

    used: set[str] = set()
    groups: list[dict] = []
    for raw in groups_in:
        if not isinstance(raw, dict):
            raise ValueError("Each group must be an object")
        title = str(raw.get("title") or "").strip()
        if not title:
            raise ValueError("Each group needs a title")
        group_id = unique_id(str(raw.get("id") or title), used)
        links: list[dict] = []
        for link in raw.get("links") or []:
            if not isinstance(link, dict):
                raise ValueError("Each link must be an object")
            name = str(link.get("name") or "").strip()
            url = str(link.get("url") or "").strip()
            if not name:
                raise ValueError("Each link needs a name")
            if not is_http_url(url):
                raise ValueError(f"Link '{name}' needs an http or https URL")
            links.append(
                {
                    "name": name,
                    "url": url,
                    "icon": normalize_icon(str(link.get("icon") or "globe"), "globe"),
                }
            )
        groups.append(
            {
                "id": group_id,
                "title": title,
                "icon": normalize_icon(str(raw.get("icon") or "folder"), "folder"),
                "collapsed": bool(raw.get("collapsed")),
                "links": links,
            }
        )
    config["groups"] = groups


class MenuHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC), **kwargs)

    def log_message(self, format: str, *args) -> None:  # noqa: A003
        print(f"[{self.log_date_time_string()}] {format % args}")

    def end_headers(self) -> None:
        if not getattr(self, "_skip_default_cache", False):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/config":
            self.send_json(load_config())
            return
        if parsed.path == "/api/icons":
            self.send_json({"icons": list_icons()})
            return
        if parsed.path == "/api/status":
            query = parse_qs(parsed.query)
            force = query.get("refresh", ["0"])[0] == "1"
            config = load_config()
            interval = int(config.get("settings", {}).get("check_interval_seconds") or 45)
            with status_lock:
                age = time.time() - float(status_cache.get("checked_at") or 0)
                cached = dict(status_cache)
            if force or not cached.get("sites") or age >= interval:
                cached = refresh_status(config)
            self.send_json(cached)
            return
        if parsed.path == "/api/favicon":
            self.handle_favicon(parse_qs(parsed.query))
            return
        if parsed.path in {"/", "/index.html"}:
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self.send_json({"error": "Invalid JSON"}, status=400)
            return

        if parsed.path == "/api/settings":
            self.update_settings(payload)
            return
        if parsed.path == "/api/group":
            self.update_group(payload)
            return
        if parsed.path == "/api/link":
            self.update_link(payload)
            return
        if parsed.path == "/api/menu":
            self.update_menu(payload)
            return
        self.send_json({"error": "Not found"}, status=404)

    def handle_favicon(self, query: dict) -> None:
        url = (query.get("url") or [""])[0].strip()
        if not is_http_url(url):
            self.send_error(400, "Invalid URL")
            return
        config = load_config()
        allowed = set(configured_urls(config))
        if url not in allowed:
            self.send_error(403, "URL is not in the menu config")
            return
        timeout = float(config.get("settings", {}).get("availability_timeout_seconds") or 5)
        result = fetch_favicon(url, timeout)
        if not result:
            self.send_error(404, "Favicon not found")
            return
        body, content_type = result
        self.send_response(200)
        self.send_header("Content-Type", content_type or "image/x-icon")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=3600")
        self._skip_default_cache = True
        self.end_headers()
        self.wfile.write(body)

    def update_settings(self, payload: dict) -> None:
        scheme = str(payload.get("color_scheme") or "").strip()
        with config_lock:
            config = load_config()
            schemes = config.get("color_schemes") or {}
            if scheme not in schemes:
                self.send_json({"error": "Unknown color scheme"}, status=400)
                return
            config.setdefault("settings", {})["color_scheme"] = scheme
            save_config(config)
        self.send_json({"ok": True, "color_scheme": scheme})

    def update_group(self, payload: dict) -> None:
        group_id = str(payload.get("id") or "").strip()
        with config_lock:
            config = load_config()
            group = next((item for item in config.get("groups") or [] if item.get("id") == group_id), None)
            if group is None:
                self.send_json({"error": "Unknown group"}, status=400)
                return
            if "collapsed" in payload:
                group["collapsed"] = bool(payload.get("collapsed"))
            if "icon" in payload:
                icon = str(payload.get("icon") or "").strip()
                if not icon_exists(icon):
                    self.send_json({"error": "Unknown icon"}, status=400)
                    return
                group["icon"] = icon
            save_config(config)
        self.send_json({"ok": True})

    def update_link(self, payload: dict) -> None:
        group_id = str(payload.get("group_id") or "").strip()
        try:
            index = int(payload.get("index"))
        except (TypeError, ValueError):
            self.send_json({"error": "Invalid link index"}, status=400)
            return
        icon = str(payload.get("icon") or "").strip()
        if not icon_exists(icon):
            self.send_json({"error": "Unknown icon"}, status=400)
            return
        with config_lock:
            config = load_config()
            group = next((item for item in config.get("groups") or [] if item.get("id") == group_id), None)
            links = (group or {}).get("links") or []
            if group is None or index < 0 or index >= len(links):
                self.send_json({"error": "Unknown link"}, status=400)
                return
            links[index]["icon"] = icon
            save_config(config)
        self.send_json({"ok": True})

    def update_menu(self, payload: dict) -> None:
        try:
            with config_lock:
                config = load_config()
                apply_menu_update(config, payload)
                save_config(config)
        except ValueError as exc:
            self.send_json({"error": str(exc)}, status=400)
            return
        self.send_json({"ok": True, "config": load_config()})

    def send_json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def guess_type(self, path: str) -> str:
        if path.endswith(".svg"):
            return "image/svg+xml"
        if path.endswith(".yaml") or path.endswith(".yml"):
            return "text/yaml"
        return mimetypes.guess_type(path)[0] or "application/octet-stream"


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if not CONFIG_PATH.exists():
        raise SystemExit(f"Missing config file: {CONFIG_PATH}")
    if not LINKS_PATH.exists():
        raise SystemExit(f"Missing links file: {LINKS_PATH}")
    server = ThreadingHTTPServer((HOST, PORT), MenuHandler)
    print(f"Web Menu running at http://{HOST}:{PORT}")
    print(f"Config: {CONFIG_PATH}")
    print(f"Links: {LINKS_PATH}")
    thread = threading.Thread(target=refresh_status, daemon=True)
    thread.start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down")
        server.server_close()


if __name__ == "__main__":
    main()
