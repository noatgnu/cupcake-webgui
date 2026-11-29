"""
A Cupcake Vanilla metadata table's settings, step by step in a browser: column settings, validation, share links, the
table's details and deleting it.

Each test starts from a table filled from the example SDRF file. With CUPCAKE_SCREENSHOTS_DIR set, every step is saved
under steps-vanilla/. The tables are deleted afterwards. Needs CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import re

import pytest
from browser_support import Screen
from playwright.sync_api import expect
from steps_support import browser, confirm_with, modal, owner_vanilla, retype  # noqa: F401
from support import lab  # noqa: F401
from test_gui_steps_tables import columns_named, study_table  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]


def open_table(tab, table):
    tab.open(f"metadata-tables/{table['id']}", "ccv-metadata-table-details", table["name"])


def test_changing_a_columns_settings(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    column = "characteristics[disease]"
    open_table(tab, study_table)
    tab.page.get_by_role("button", name=re.compile("List")).first.click()
    tab.page.locator("input[placeholder='Filter columns...']").fill("disease")
    tab.page.locator(f"button[aria-label='Edit settings for {column}']").click()
    dialog = modal(tab)
    expect(dialog.locator("#columnName")).to_have_value(column)
    dialog.locator("label[for='advancedMode']").click()
    dialog.locator("#mandatory").check()
    tab.step("table-settings-01-column", "A column's settings: required, hidden, read-only, staff only and its ontology")
    dialog.get_by_role("button", name=re.compile("Update Column")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    expect(tab.page.locator("tbody.cdk-drop-list tr").get_by_text("Required")).to_be_visible()
    tab.step("table-settings-02-required", "The column marked Required")
    saved = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(), column)
    assert saved and saved[0]["mandatory"], f"the column was not made required: {saved}"


def test_validating_a_table(owner_vanilla, study_table):
    tab = owner_vanilla
    tab.open("metadata-tables", "app-metadata-tables", "Metadata Tables")
    tab.page.locator("#tableSearch").fill(study_table["name"])
    row = tab.page.locator("tbody tr", has_text=study_table["name"])
    expect(row).to_have_count(1)
    row.locator("button[title='Validate table']").click()
    dialog = modal(tab)
    expect(dialog.locator(".schema-item").first).to_be_visible()

    def schema(name):
        return dialog.locator(".schema-item").filter(
            has=tab.page.locator(".fw-medium", has_text=re.compile(rf"^\s*{name}\s*$", re.I))).first

    expect(schema(r"ms[- ]proteomics").locator("input[type='checkbox']")).to_be_checked()
    schema("human").click()
    expect(schema("human").locator("input[type='checkbox']")).to_be_checked()
    tab.step("table-validate-01-schemas", "Choosing the schemas to check the table against")
    dialog.get_by_role("button", name=re.compile(r"Validate \(\d")).click()
    results = tab.page.locator("ngb-modal-window", has_text=re.compile("error|valid", re.I)).last
    expect(results.locator(".card-title.text-danger, .alert-success").first).to_be_visible(timeout=180000)
    tab.step("table-validate-02-results", "The validation results: each error and warning, with its column and samples")
    expect(results).not_to_contain_text("not found in registry")
    expect(results).not_to_contain_text("Invalid Date")


def test_sharing_a_table_by_link(owner_vanilla, study_table, browser, vanilla_url, screenshots):  # noqa: F811
    tab = owner_vanilla
    open_table(tab, study_table)
    tab.page.get_by_role("button", name=re.compile("Share")).first.click()
    tab.page.get_by_role("button", name=re.compile("Generate Share Link")).click()
    link = tab.page.locator("input[readonly].font-monospace")
    expect(link).to_have_value(re.compile(r"#/shared/"))
    tab.step("table-share-01-link", "A share link: anyone with it can view the table without signing in")
    url = link.input_value()

    visitor = Screen(browser, vanilla_url, "steps-vanilla", screenshots)
    try:
        visitor.page.goto(url)
        expect(visitor.page.locator("app-shared-table")).to_be_visible()
        expect(visitor.page.get_by_text("squamous cell carcinoma").first).to_be_visible(timeout=30000)
        visitor.step("table-share-02-visitor", "The table as someone opening the link sees it, without signing in")

        tab.page.get_by_role("button", name=re.compile("Share")).first.click()
        confirm_with(tab, tab.page.locator("button[title='Revoke link']"), "table-share-03-revoke",
                     "Revoking the link asks for confirmation; the link stops working")
        visitor.page.goto("about:blank")
        visitor.page.goto(url)
        expect(visitor.page.locator("app-shared-table").get_by_text(re.compile("not found|invalid|revoked|expired", re.I))
               .first).to_be_visible(timeout=30000)
    finally:
        visitor.close()


def test_changing_a_tables_details_and_deleting_it(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    open_table(tab, study_table)
    tab.page.locator("button[title='Edit Table']").click()
    dialog = modal(tab)
    expect(dialog.locator("#tableName")).to_have_value(study_table["name"])
    retype(dialog.locator("#tableDescription"), "Dormant and proliferating HEp-3 cells, label free, LTQ Orbitrap Velos")
    retype(dialog.locator("#version"), "1.1")
    tab.step("table-details-01-edit", "Changing the table's description and version")
    dialog.locator(".modal-footer .btn-primary").last.click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    saved = owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json()
    assert saved["version"] == "1.1", f"the table was not changed: {saved.get('version')}"

    tab.page.locator("button[aria-label='More actions']").click()
    confirm_with(tab, tab.page.get_by_text("Delete Table").filter(visible=True).first, "table-details-02-delete",
                 "Deleting the table asks for confirmation; its columns, values and pools go with it")
    expect(tab.page.locator("app-metadata-tables")).to_be_visible(timeout=30000)
    gone = owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30)
    assert gone.status_code == 404, f"the table was not deleted: {gone.status_code}"
