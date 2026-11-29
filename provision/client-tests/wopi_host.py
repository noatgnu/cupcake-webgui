"""
A minimal WOPI host for opening spreadsheets in Collabora Online during tests.

It serves the files in one folder to Collabora (CheckFileInfo, GetFile, PutFile), lets the tests upload and download
those files, and serves a page that opens a file in Collabora's editor. Run it next to Collabora, on a network where
Collabora reaches it by the address given in WOPI_BASE_URL:

    python wopi_host.py /data 8765

Environment: WOPI_BASE_URL, the address Collabora uses for this host (default http://wopi:8765), and COLLABORA_URL,
the address the browser uses for Collabora (default http://localhost:9980).
"""

import hashlib
import json
import os
import re
import sys
import urllib.request
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

FOLDER = Path(sys.argv[1] if len(sys.argv) > 1 else "/data")
PORT = int(sys.argv[2] if len(sys.argv) > 2 else "8765")
WOPI_BASE_URL = os.environ.get("WOPI_BASE_URL", "http://wopi:8765")
COLLABORA_URL = os.environ.get("COLLABORA_URL", "http://localhost:9980")
COLLABORA_INTERNAL_URL = os.environ.get("COLLABORA_INTERNAL_URL", "http://collabora:9980")
TOKEN = "cupcake-test-token"
NAME = re.compile(r"^[A-Za-z0-9._-]+$")


def editor_url():
    """The address of Collabora's spreadsheet editor, from its discovery document."""
    with urllib.request.urlopen(f"{COLLABORA_INTERNAL_URL}/hosting/discovery", timeout=30) as response:
        discovery = response.read().decode()
    found = re.search(r'<action[^>]*ext="xlsx"[^>]*urlsrc="([^"]+)"', discovery) or re.search(
        r'<action[^>]*urlsrc="([^"]+)"[^>]*ext="xlsx"', discovery)
    url = found.group(1)
    path = urlparse(url)
    return f"{COLLABORA_URL}{path.path}"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def file_for(self, name):
        if not NAME.match(name):
            return None
        return FOLDER / name

    def reply(self, status, body=b"", content_type="application/octet-stream", headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def do_GET(self):
        url = urlparse(self.path)
        parts = url.path.strip("/").split("/")
        if len(parts) == 3 and parts[:2] == ["wopi", "files"]:
            path = self.file_for(parts[2])
            if path is None or not path.exists():
                return self.reply(404)
            data = path.read_bytes()
            info = {
                "BaseFileName": path.name,
                "Size": len(data),
                "Version": hashlib.sha1(data).hexdigest(),
                "OwnerId": "cupcake",
                "UserId": "cupcake",
                "UserFriendlyName": "Cupcake",
                "UserCanWrite": True,
                "SupportsUpdate": True,
                "SupportsLocks": False,
                "PostMessageOrigin": COLLABORA_URL,
            }
            return self.reply(200, json.dumps(info).encode(), "application/json")
        if len(parts) == 4 and parts[:2] == ["wopi", "files"] and parts[3] == "contents":
            path = self.file_for(parts[2])
            if path is None or not path.exists():
                return self.reply(404)
            return self.reply(200, path.read_bytes())
        if len(parts) == 2 and parts[0] == "files":
            path = self.file_for(parts[1])
            if path is None or not path.exists():
                return self.reply(404)
            return self.reply(200, path.read_bytes())
        if len(parts) == 2 and parts[0] == "editor":
            path = self.file_for(parts[1])
            if path is None or not path.exists():
                return self.reply(404)
            source = quote(f"{WOPI_BASE_URL}/wopi/files/{path.name}", safe="")
            action = escape(f"{editor_url()}?WOPISrc={source}&lang=en-US")
            page = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{escape(path.name)}</title>
<style>html,body{{margin:0;height:100%}}iframe{{border:0;width:100%;height:100%}}</style></head>
<body>
<form id="open" action="{action}" method="post" target="office">
<input type="hidden" name="access_token" value="{TOKEN}"><input type="hidden" name="access_token_ttl" value="0">
<input type="hidden" name="ui_defaults" value="UIMode=tabbed;SpreadsheetSidebar=false">
</form>
<iframe name="office" id="office" allow="clipboard-read; clipboard-write"></iframe>
<script>document.getElementById("open").submit();</script>
</body></html>"""
            return self.reply(200, page.encode(), "text/html; charset=utf-8")
        return self.reply(404)

    def do_POST(self):
        url = urlparse(self.path)
        parts = url.path.strip("/").split("/")
        if len(parts) == 4 and parts[:2] == ["wopi", "files"] and parts[3] == "contents":
            path = self.file_for(parts[2])
            if path is None:
                return self.reply(404)
            if parse_qs(url.query).get("access_token", [""])[0] != TOKEN:
                return self.reply(401)
            path.write_bytes(self.body())
            version = hashlib.sha1(path.read_bytes()).hexdigest()
            return self.reply(200, json.dumps({"LastModifiedTime": version}).encode(), "application/json")
        if len(parts) == 3 and parts[:2] == ["wopi", "files"]:
            return self.reply(200, b"{}", "application/json")
        return self.reply(404)

    def do_PUT(self):
        parts = urlparse(self.path).path.strip("/").split("/")
        if len(parts) == 2 and parts[0] == "files":
            path = self.file_for(parts[1])
            if path is None:
                return self.reply(404)
            path.write_bytes(self.body())
            return self.reply(201)
        return self.reply(404)


if __name__ == "__main__":
    FOLDER.mkdir(parents=True, exist_ok=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
