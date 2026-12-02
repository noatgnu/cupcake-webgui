"""
Client tests for a running Cupcake appliance, run over the network from another machine.

Configuration, through environment variables:

  CUPCAKE_HOST          host name or address of the appliance, for example cupcake.local or
                        cupcake.tail1234.ts.net (required)
  CUPCAKE_VANILLA_URL   base URL of Cupcake Vanilla (default http://<host>/)
  CUPCAKE_URL           base URL of Cupcake (default http://<host>:8080/)
  CUPCAKE_USERNAME      admin user (default admin)
  CUPCAKE_PASSWORD      password of that user; tests that need a login are skipped without it
  CUPCAKE_ALLOW_WRITES  set to 1 to run tests that create and then delete test data
  CUPCAKE_SDRF_FILE     a large SDRF file for the performance tests (skipped without it)
  CUPCAKE_PLUGIN_PACKAGE  the device temperature plugin's .tar.gz, for the plugin install steps on an appliance
                        (skipped without it)
  CUPCAKE_TIMINGS_FILE  also write the timings to this JSON file
  CUPCAKE_SCREENSHOTS_DIR    save screenshots of the browser tests here for the documentation, with a
                             manifest.json: gui-cupcake/ and gui-vanilla/ for the screens of both apps,
                             steps-cupcake/ and steps-vanilla/ for tasks shown step by step, and one
                             folder per browser line-up for the live session panel
  CUPCAKE_SCREENSHOTS_LABEL  version label recorded in the manifest, for example 0.0.24
  CUPCAKE_APPLIANCE     set to 0 when the target is a Cupcake instance on a cluster rather than an appliance, to skip
                        the screens only an appliance has: storage, backups, Wi-Fi, remote access, plugins and power
  CUPCAKE_RESOLVE       an IP address the host names of the URLs above resolve to, except localhost, for an instance
                        whose names this machine cannot resolve, such as <slug>.local on a k3s cluster reached over
                        Tailscale; WebKit cannot be pointed at it, so its tests are skipped
  CUPCAKE_CA_FILE       a certificate authority to trust besides the usual ones, such as a k3s cluster's
                        cupcake-k3s-ca.crt
  CUPCAKE_FRONTEND_DIST  a local build of the Cupcake app, such as dist/cupcake/browser, that the browser tests
                        load in place of the target's, with the API still on the target

The browser tests need the Playwright browsers:  poetry run playwright install chromium firefox webkit
(WebKit also needs its system libraries, once:  sudo <venv>/bin/playwright install-deps webkit)

Run with:  CUPCAKE_HOST=... CUPCAKE_PASSWORD=... poetry run pytest

tools/ holds the scripts around a run: run_instance.py runs the tests against an instance on a cupcake-master,
set_tag.py and configure_instance.py prepare that instance, sync_shots.py copies a run's screenshots into a manual
and contact.py makes a contact sheet of them.
"""

import json
import os
import secrets
import socket
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import certifi
import pytest
import requests

import browser_support

TIMINGS = []
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def pytest_configure(config):
    """Send the instance's host names to CUPCAKE_RESOLVE and trust CUPCAKE_CA_FILE, when they are set."""
    ca_file = os.environ.get("CUPCAKE_CA_FILE")
    if ca_file:
        bundle = Path(tempfile.gettempdir(), f"cupcake-client-tests-ca-{os.getpid()}.pem")
        bundle.write_text(Path(certifi.where()).read_text() + "\n" + Path(ca_file).read_text())
        os.environ["REQUESTS_CA_BUNDLE"] = str(bundle)
        os.environ["SSL_CERT_FILE"] = str(bundle)
    address = browser_support.PINNED_ADDRESS
    if not address:
        return
    host = os.environ.get("CUPCAKE_HOST", "")
    hosts = {host}
    for name in ("CUPCAKE_VANILLA_URL", "CUPCAKE_URL"):
        if os.environ.get(name):
            hosts.add(urlparse(os.environ[name]).hostname)
    browser_support.PINNED_HOSTS.extend(sorted(h for h in hosts if h and h not in LOOPBACK_HOSTS))
    original = socket.getaddrinfo

    def pinned(name, *args, **kwargs):
        return original(address if name in browser_support.PINNED_HOSTS else name, *args, **kwargs)

    socket.getaddrinfo = pinned


def pytest_collection_modifyitems(config, items):
    """Skip tests whose requirements are not configured instead of failing them."""
    skip_login = pytest.mark.skip(reason="set CUPCAKE_PASSWORD to run tests that need a login")
    skip_writes = pytest.mark.skip(reason="set CUPCAKE_ALLOW_WRITES=1 to run tests that create test data")
    skip_appliance = pytest.mark.skip(reason="only an appliance has this screen, and CUPCAKE_APPLIANCE=0")
    for item in items:
        if "login" in item.keywords and not os.environ.get("CUPCAKE_PASSWORD"):
            item.add_marker(skip_login)
        if "writes" in item.keywords and os.environ.get("CUPCAKE_ALLOW_WRITES") != "1":
            item.add_marker(skip_writes)
        if "appliance" in item.keywords and os.environ.get("CUPCAKE_APPLIANCE") == "0":
            item.add_marker(skip_appliance)


def pytest_terminal_summary(terminalreporter):
    """Print how long the timed operations took on this appliance, and save them when asked."""
    if TIMINGS:
        terminalreporter.section("appliance timings")
        for entry in TIMINGS:
            name, value, unit = entry if len(entry) == 3 else (*entry, "s")
            terminalreporter.write_line(f"{name}: {value:.2f} {unit}")
        timings_file = os.environ.get("CUPCAKE_TIMINGS_FILE")
        if timings_file:
            with open(timings_file, "w") as handle:
                json.dump(
                    {
                        "host": os.environ.get("CUPCAKE_HOST"),
                        "written": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                        "timings": [
                            {"name": entry[0], "value": round(entry[1], 3), "unit": entry[2] if len(entry) == 3 else "s"}
                            for entry in TIMINGS
                        ],
                    },
                    handle,
                    indent=2,
                )


def timed(name):
    """Context manager that records how long the block took under name."""

    class _Timer:
        def __enter__(self):
            self.start = time.monotonic()
            return self

        def __exit__(self, *exc):
            TIMINGS.append((name, time.monotonic() - self.start))

    return _Timer()


@pytest.fixture(scope="session")
def host():
    value = os.environ.get("CUPCAKE_HOST")
    if not value:
        pytest.exit("Set CUPCAKE_HOST to the appliance address, for example cupcake.local", returncode=2)
    return value


@pytest.fixture(scope="session")
def vanilla_url(host):
    return os.environ.get("CUPCAKE_VANILLA_URL", f"http://{host}/").rstrip("/") + "/"


@pytest.fixture(scope="session")
def cupcake_url(host):
    return os.environ.get("CUPCAKE_URL", f"http://{host}:8080/").rstrip("/") + "/"


@pytest.fixture(scope="session")
def api_url(vanilla_url):
    return vanilla_url + "api/v1/"


@pytest.fixture(scope="session")
def tokens(api_url):
    response = requests.post(
        api_url + "auth/token/",
        json={"username": os.environ.get("CUPCAKE_USERNAME", "admin"), "password": os.environ["CUPCAKE_PASSWORD"]},
        timeout=30,
    )
    assert response.status_code == 200, f"login failed: {response.status_code} {response.text[:200]}"
    return response.json()


@pytest.fixture(scope="session")
def api(tokens):
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {tokens['access']}"
    return session


@pytest.fixture(scope="session")
def schema(api, vanilla_url):
    response = api.get(vanilla_url + "api/schema/", params={"format": "json"}, timeout=60)
    if response.status_code == 404:
        pytest.skip("the backend on this appliance has no OpenAPI schema yet (/api/schema/ not found)")
    assert response.status_code == 200, f"/api/schema/ returned {response.status_code}"
    return response.json()


@pytest.fixture(scope="session")
def cleanup(api, api_url):
    """Register objects to delete when the run ends, newest first, each with the client allowed to delete it."""
    registered = []

    def register(path, client=None):
        registered.append((client or api, api_url + path))

    yield register
    for client, url in reversed(registered):
        client.delete(url, timeout=60)


@pytest.fixture(scope="session")
def screenshots(host):
    """
    Save a screenshot for the documentation when CUPCAKE_SCREENSHOTS_DIR is set; otherwise do nothing.

    Each screenshot is written to <dir>/<lineup>/<name>.png and listed in <dir>/manifest.json, which keeps the
    screenshots of earlier runs that were not taken again. Tailnet names and Tailscale addresses are hidden in both.
    """
    directory = os.environ.get("CUPCAKE_SCREENSHOTS_DIR")
    taken = []

    def take(page, lineup, name, caption, target=None):
        if not directory:
            return
        path = Path(directory) / lineup / f"{name}.png"
        path.parent.mkdir(parents=True, exist_ok=True)
        page.evaluate(browser_support.TAILNET_HIDDEN)
        try:
            (target or page).screenshot(path=str(path), animations="disabled")
        finally:
            page.evaluate(browser_support.TAILNET_RESTORED)
        taken.append({"name": name, "lineup": lineup, "file": f"{lineup}/{name}.png", "caption": caption})

    yield take
    if directory and taken:
        manifest_file = Path(directory, "manifest.json")
        earlier = json.loads(manifest_file.read_text()).get("screenshots", []) if manifest_file.exists() else []
        retaken = {shot["file"] for shot in taken}
        kept = [shot for shot in earlier if shot["file"] not in retaken and Path(directory, shot["file"]).exists()]
        manifest = {
            "host": browser_support.hide_tailnet(host),
            "label": os.environ.get("CUPCAKE_SCREENSHOTS_LABEL"),
            "taken": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "screenshots": sorted(kept + taken, key=lambda shot: (shot["lineup"], shot["name"])),
        }
        manifest_file.write_text(json.dumps(manifest, indent=2) + "\n")


PEOPLE = {"owner": ("John", "Doe"), "editor": ("Jane", "Doe"), "viewer": ("Johnny", "Doe"), "outsider": ("Janie", "Doe")}
"""The names given to the throwaway users of each role; other roles get one of these at random."""


@pytest.fixture(scope="session")
def make_user(api, api_url, cleanup):
    """Create a throwaway user and return a logged-in client for it; users are deleted when the run ends."""

    def make(role):
        first, last = PEOPLE.get(role) or secrets.choice(list(PEOPLE.values()))
        username = f"{first}.{last}.{uuid.uuid4().hex[:6]}".lower()
        password = f"{secrets.token_urlsafe(18)}Aa1!"
        created = api.post(
            api_url + "users/admin_create/",
            json={
                "username": username,
                "email": f"{username}@example.org",
                "first_name": first,
                "last_name": last,
                "password": password,
                "password_confirm": password,
            },
            timeout=30,
        )
        assert created.status_code == 201, f"creating {role} failed: {created.status_code} {created.text[:200]}"
        user = created.json()["user"]
        cleanup(f"users/{user['id']}/")
        login = requests.post(api_url + "auth/token/", json={"username": username, "password": password}, timeout=30)
        assert login.status_code == 200, f"{role} could not log in: {login.status_code}"
        client = requests.Session()
        client.headers["Authorization"] = f"Bearer {login.json()['access']}"
        client.user = user
        client.password = password
        client.access_token = login.json()["access"]
        client.refresh_token = login.json()["refresh"]
        return client

    return make
