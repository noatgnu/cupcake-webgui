"""
Installing a plugin on an appliance from its package, step by step: uploading the package on the Plugins page, seeing
what it adds, installing it, opening its page, stopping and starting it, and uninstalling it.

Uses the device temperature plugin's package, given by CUPCAKE_PLUGIN_PACKAGE (skipped without it). With
CUPCAKE_SCREENSHOTS_DIR set, every step is saved under steps-cupcake/. Needs CUPCAKE_ALLOW_WRITES=1.
"""

import os
from pathlib import Path

import pytest
from playwright.sync_api import expect
from steps_support import admin_cupcake, browser, confirm_with  # noqa: F401
from support import results

pytestmark = [pytest.mark.login, pytest.mark.writes, pytest.mark.appliance]

PLUGIN = "device-temperature"


def registered(api, api_url):
    """The device temperature plugin as the backend knows it, or None."""
    return next((item for item in results(api.get(api_url + "plugins/", params={"limit": 10}, timeout=30))
                 if item.get("name") == PLUGIN), None)


def uninstall(api, api_url):
    if registered(api, api_url) or PLUGIN in str(api.get(api_url + "appliance/plugin-list/", timeout=60).json()):
        api.post(api_url + "appliance/plugin-uninstall/", json={"name": PLUGIN}, timeout=120)


@pytest.fixture
def package(api, api_url):
    """The plugin's package, with the plugin uninstalled before and after the test."""
    path = Path(os.environ.get("CUPCAKE_PLUGIN_PACKAGE", ""))
    if not path.is_file():
        pytest.skip("set CUPCAKE_PLUGIN_PACKAGE to the device temperature plugin's .tar.gz")
    uninstall(api, api_url)
    yield path
    uninstall(api, api_url)


def test_installing_a_plugin_from_its_package(admin_cupcake, package, api, api_url):  # noqa: F811
    tab = admin_cupcake
    tab.open("admin/plugins", "app-plugin-admin", "Install from file")
    tab.step("plugin-01-page", "The Plugins page: installing a plugin from its package, and the plugins installed")

    tab.page.locator("input[type='file'][accept*='.tar.gz']").set_input_files(str(package))
    preview = tab.page.locator(".upload .preview")
    expect(preview.get_by_text("Device temperature", exact=True)).to_be_visible(timeout=60000)
    expect(preview.locator(".adds")).to_contain_text("Pages: Device temperature")
    tab.step("plugin-02-preview", "What the package adds, before it is installed")

    preview.locator("button.install").click()
    row = tab.page.locator(f"tr[data-plugin='{PLUGIN}']")
    expect(row.locator(".service")).to_contain_text("Running", timeout=180000)
    expect(row.locator(".status")).to_contain_text("running", timeout=60000)
    tab.step("plugin-03-installed", "The plugin installed, registered with the backend and running")
    plugin = registered(api, api_url)
    assert plugin, "the plugin was not registered with the backend"
    reading = api.get(api_url + f"plugins/{plugin['id']}/call/", params={"endpoint": "/api/current"}, timeout=60)
    assert reading.status_code == 200, f"the backend could not call the plugin: {reading.status_code} {reading.text[:200]}"
    assert "°C" in str(reading.json()), f"the plugin read no temperature: {reading.json()}"

    row.locator("a.open").click()
    expect(tab.page.get_by_text("°C").first).to_be_visible(timeout=60000)
    tab.page.wait_for_timeout(60000)
    tab.step("plugin-04-opened", "The plugin's page: the appliance's temperature now, over the last minutes, and alerts",
             busy_ok=True)

    tab.open("admin/plugins", "app-plugin-admin", "Device temperature")
    row.locator("button.stop").click()
    expect(row.locator(".service")).to_contain_text("Stopped", timeout=60000)
    tab.step("plugin-05-stopped", "A stopped plugin, with Start to run it again")
    row.locator("button.start").click()
    expect(row.locator(".service")).to_contain_text("Running", timeout=60000)

    confirm_with(tab, row.locator("button.uninstall"), "plugin-06-uninstall",
                 "Uninstalling a plugin asks first; its service, files and registration are removed")
    expect(row).to_have_count(0, timeout=120000)
    tab.step("plugin-07-uninstalled", "The plugin is gone from the list")
    assert not registered(api, api_url), "the plugin is still registered after uninstalling"
