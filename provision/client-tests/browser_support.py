"""A logged-in browser tab on one of the apps, shared by the browser tests of the screens and their workflows."""

import json
import mimetypes
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import expect

TIMEOUT_MS = 30000
NETWORK_IDLE_MS = 10000
LOADING_INDICATORS = ".spinner-border, .spinner-grow, [aria-busy='true']"

PAINTED_SCRIPT = """
async () => {
  await document.fonts.ready;
  const images = [...document.images].filter(image => image.offsetParent !== null && !image.complete);
  await Promise.all(images.map(image => new Promise(done => { image.onload = image.onerror = done; })));
  const finite = document.getAnimations().filter(
    animation => animation.playState === 'running' && animation.effect?.getComputedTiming().iterations !== Infinity
  );
  await Promise.all(finite.map(animation => animation.finished.catch(() => undefined)));
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
}
"""
VIEWPORT = {"width": 1440, "height": 900}
LOCAL_BUILD = os.environ.get("CUPCAKE_FRONTEND_DIST", "")
SERVED_BY_TARGET = ("/api/", "/ws", "/media/", "/internal/", "/static/", "/admin/", "/help/")
PINNED_ADDRESS = os.environ.get("CUPCAKE_RESOLVE", "")
PINNED_HOSTS = []


def engine_can_pin(engine):
    """Whether a browser engine can be told where the pinned host names live; WebKit cannot."""
    return not PINNED_ADDRESS or engine in ("chromium", "firefox")


def launch_options(engine, options=None):
    """Playwright launch options for engine, sending the pinned host names to CUPCAKE_RESOLVE when it is set."""
    options = dict(options or {})
    if not PINNED_ADDRESS:
        return options
    if engine == "chromium":
        rules = ",".join(f"MAP {host} {PINNED_ADDRESS}" for host in PINNED_HOSTS)
        options["args"] = [*options.get("args", []), f"--host-resolver-rules={rules}"]
    elif engine == "firefox":
        options["firefox_user_prefs"] = {**options.get("firefox_user_prefs", {}),
                                         "network.dns.forceResolve": PINNED_ADDRESS}
    return options

TOKENS_SCRIPT = """
localStorage.setItem('ccvAccessToken', %s);
localStorage.setItem('ccvRefreshToken', %s);
"""

expect.set_options(timeout=TIMEOUT_MS)


def settle(page, busy_ok=False):
    """
    Wait until the page has finished loading: requests answered, loading indicators gone, images and fonts loaded
    and transitions finished. With busy_ok, loading indicators may stay on screen.
    """
    try:
        page.wait_for_load_state("networkidle", timeout=NETWORK_IDLE_MS)
    except PlaywrightError:
        pass
    if not busy_ok:
        expect(page.locator(LOADING_INDICATORS).filter(visible=True)).to_have_count(0)
    page.evaluate(PAINTED_SCRIPT)


TAILNET_NAME = re.compile(r"[a-z0-9-]+\.ts\.net\b", re.IGNORECASE)
TAILSCALE_IPV4 = re.compile(r"\b100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]{1,3}\.[0-9]{1,3}\b")
TAILSCALE_IPV6 = re.compile(r"\bfd7a:115c:a1e0(?::[0-9a-f]{0,4})+", re.IGNORECASE)

TAILNET_HIDDEN = """(function () {
    var patterns = [
        [/[a-z0-9-]+\\.ts\\.net\\b/gi, "your-tailnet.ts.net"],
        [/\\b100\\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9]{1,3}\\.[0-9]{1,3}\\b/g, "100.x.y.z"],
        [/\\bfd7a:115c:a1e0(?::[0-9a-f]{0,4})+/gi, "fd7a:115c:a1e0::"]
    ];
    function hide(text) {
        return patterns.reduce(function (result, pattern) { return result.replace(pattern[0], pattern[1]); }, text);
    }
    var hiddenNodes = [];
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        var hidden = hide(walker.currentNode.data);
        if (hidden !== walker.currentNode.data) {
            hiddenNodes.push([walker.currentNode, "data", walker.currentNode.data]);
            walker.currentNode.data = hidden;
        }
    }
    document.querySelectorAll("input, textarea").forEach(function (field) {
        var hidden = hide(field.value);
        if (hidden !== field.value) {
            hiddenNodes.push([field, "value", field.value]);
            field.value = hidden;
        }
    });
    window.__tailnetHidden = hiddenNodes;
})()"""

TAILNET_RESTORED = """(function () {
    (window.__tailnetHidden || []).forEach(function (entry) { entry[0][entry[1]] = entry[2]; });
    window.__tailnetHidden = [];
})()"""


def hide_tailnet(text):
    """The text with tailnet names and Tailscale addresses replaced, as they are hidden in screenshots."""
    text = TAILNET_NAME.sub("your-tailnet.ts.net", text)
    text = TAILSCALE_IPV4.sub("100.x.y.z", text)
    return TAILSCALE_IPV6.sub("fd7a:115c:a1e0::", text)


SECRETS_BLANKED = """document.querySelectorAll("[data-secret], ngb-modal-window .alert code").forEach(function (element) {
    element.textContent = "\u2022".repeat(element.textContent.length);
})"""


def local_build_route(folder, origin):
    """A route handler that answers the app's files from the build in folder, with the API addresses of origin."""
    root = Path(folder).resolve()
    scheme, host = urlsplit(origin).scheme, urlsplit(origin).netloc
    api = f"{scheme}://{host}/api/v1".encode()
    websocket = f"{'wss' if scheme == 'https' else 'ws'}://{host}/ws".encode()

    def handle(route):
        path = urlsplit(route.request.url).path
        file = (root / path.lstrip("/")).resolve()
        is_built_file = root in file.parents and file.is_file()
        if path.startswith(SERVED_BY_TARGET) and not (path.startswith("/media/") and is_built_file):
            route.continue_()
            return
        if not is_built_file:
            file = root / "index.html"
        body = file.read_bytes()
        if file.suffix == ".js":
            body = body.replace(b"https://localhost/api/v1", api).replace(b"wss://localhost/ws", websocket)
        route.fulfill(status=200, body=body, content_type=mimetypes.guess_type(file.name)[0] or "application/octet-stream")

    return handle


class Screen:
    """A logged-in browser tab on one of the apps, recording API requests that failed."""

    def __init__(self, browser, base_url, folder, screenshots, access=None, refresh=None):
        """Open a tab on base_url, logged in when tokens are given."""
        self.context = browser.new_context(ignore_https_errors=True, viewport=VIEWPORT)
        cupcake = os.environ.get("CUPCAKE_URL", "").rstrip("/")
        if LOCAL_BUILD and cupcake and base_url.rstrip("/") == cupcake:
            origin = "{0.scheme}://{0.netloc}".format(urlsplit(cupcake))
            self.context.route(origin + "/**", local_build_route(LOCAL_BUILD, origin))
            if browser.browser_type.name == "chromium":
                self.context.grant_permissions(["local-network-access"])
        if access:
            self.context.add_init_script(TOKENS_SCRIPT % (json.dumps(access), json.dumps(refresh)))
        self.page = self.context.new_page()
        self.page.set_default_timeout(TIMEOUT_MS)
        self.base_url = base_url
        self.folder = folder
        self.screenshots = screenshots
        self.failures = []
        self.page.on("response", self._record_failure)

    def _record_failure(self, response):
        if response.status >= 400 and "/api/" in response.url:
            self.failures.append(f"{response.request.method} {response.url} {response.status}")

    def open(self, path, marker, *texts):
        """Open path, wait for marker and texts, and check that no API request failed on the way."""
        self.page.goto("about:blank")
        self.failures.clear()
        self.page.goto(f"{self.base_url}#/{path}")
        expect(self.page.locator(marker).first).to_be_visible()
        for text in texts:
            expect(self.page.get_by_text(text, exact=False).filter(visible=True).first).to_be_visible()
        self.page.wait_for_load_state("networkidle")
        assert not self.failures, f"/{path} had failed requests: {self.failures}"

    def screenshot(self, name, caption, busy_ok=False):
        """Save the screen for the manual once it has loaded and its notifications are closed."""
        notifications = self.page.locator(".toast-container ngb-toast")
        for close in notifications.locator(".btn-close").all():
            try:
                close.click(timeout=2000)
            except PlaywrightError:
                pass
        expect(notifications).to_have_count(0)
        settle(self.page, busy_ok)
        self.page.evaluate(SECRETS_BLANKED)
        self.screenshots(self.page, self.folder, name, caption)

    def close(self):
        self.context.close()

    def step(self, name, caption, keep_notifications=False, busy_ok=False):
        """Save one step of a workflow for the manual; notifications are closed unless the step is about them."""
        if keep_notifications:
            expect(self.page.locator(".toast-container ngb-toast.showing")).to_have_count(0)
            settle(self.page, busy_ok)
            self.page.evaluate(SECRETS_BLANKED)
            self.screenshots(self.page, self.folder, name, caption)
        else:
            self.screenshot(name, caption, busy_ok)

