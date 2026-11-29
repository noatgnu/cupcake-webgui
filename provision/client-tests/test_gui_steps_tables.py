"""
Working in a Cupcake Vanilla metadata table, step by step in a browser.

Each test starts from a table filled from the example SDRF file. With CUPCAKE_SCREENSHOTS_DIR set, every step is saved
under steps-vanilla/. The tables are deleted afterwards. Needs CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import csv
import re
import time
from urllib.parse import urlsplit

import pytest
from example_sdrf import EXAMPLE_SDRF, ROWS, STUDY
from playwright.sync_api import expect
from steps_support import browser, confirm_with, modal, owner_vanilla, retype  # noqa: F401
from support import created, lab, results, unique  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]


@pytest.fixture
def study_table(lab, api_url):
    """A table of the lab owner's, filled from the example SDRF file, deleted afterwards."""
    owner = lab["owner"]
    table = created(owner.post(api_url + "metadata-tables/", json={"name": unique(STUDY), "sample_count": len(ROWS)},
                               timeout=30), "table")
    with EXAMPLE_SDRF.open("rb") as handle:
        imported = owner.post(api_url + "metadata-management/import_sdrf_file/",
                              data={"metadata_table_id": table["id"], "replace_existing": "true"},
                              files={"file": (EXAMPLE_SDRF.name, handle, "text/tab-separated-values")}, timeout=300)
    assert imported.status_code in (200, 201), f"importing the example failed: {imported.status_code} {imported.text[:300]}"
    yield owner.get(api_url + f"metadata-tables/{table['id']}/", timeout=30).json()
    owner.delete(api_url + f"metadata-tables/{table['id']}/", timeout=60)


def columns_named(table, name):
    """The table's columns with that name."""
    return [column for column in table["columns"] if column["name"] == name]


def test_editing_values_in_a_table(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details, app-metadata-table-details",
             study_table["name"])
    expect(tab.page.get_by_text("squamous cell carcinoma").filter(visible=True).first).to_be_visible()
    tab.step("table-edit-01-table", "A table filled from an SDRF file: one row per sample, one column per field")

    tab.page.locator("[title='Click to edit characteristics[age] for sample 1']").first.click()
    dialog = modal(tab)
    expect(dialog.get_by_role("spinbutton", name="Years")).to_have_value("62")
    retype(dialog.get_by_role("spinbutton", name="Years"), "63")
    tab.step("table-edit-02-value", "Changing one sample's value; an age has its own editor for years, months and days")
    dialog.get_by_role("button", name=re.compile("Save Value")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    expect(tab.page.get_by_text("63Y").filter(visible=True).first).to_be_visible()
    tab.step("table-edit-03-changed", "The sample's new value; the other samples keep the column's value")

    saved = owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json()
    age = columns_named(saved, "characteristics[age]")
    assert age and re.search("63Y", str(age[0])), f"the new value was not saved: {age}"


def test_adding_filling_hiding_and_removing_a_column(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    templates = [item for item in results(owner.get(api_url + "column-templates/",
                                                    params={"search": "developmental stage", "limit": 10}, timeout=30))
                 if item.get("column_name") == "characteristics[developmental stage]"]
    assert templates, "there is no developmental stage column template"
    templates.sort(key=lambda item: item.get("source_schema") != "human")
    column = "characteristics[developmental stage]"
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])

    tab.page.get_by_role("button", name=re.compile("Add Column")).first.click()
    dialog = modal(tab)
    dialog.locator("input[placeholder='Search column templates (min 3 characters)...']").fill("developmental stage")
    choices = dialog.locator("select[size='5']")
    expect(choices.locator(f"option[value='{templates[0]['id']}']")).to_have_count(1)
    expect(choices.locator("option", has_text=re.compile(r" · \S+ schema"))).not_to_have_count(0)
    choices.select_option(str(templates[0]["id"]))
    expect(dialog.locator("#columnName")).to_have_value(column)
    tab.step("table-column-01-add", "Adding a column from a column template, found by searching its name")
    dialog.get_by_role("button", name=re.compile("Add Column")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

    tab.page.get_by_role("button", name=re.compile("List")).first.click()
    tab.page.locator("input[placeholder='Filter columns...']").fill("developmental")
    expect(tab.page.locator("tbody.cdk-drop-list tr")).to_have_count(1)
    tab.step("table-column-02-list", "The column list: each column's badges and actions")
    tab.page.locator(f"button[aria-label='View details for {column}']").click()
    details = tab.page.locator("tr.column-details")
    expect(details).to_contain_text(column)
    tab.step("table-column-02b-details", "A column's details, shown under its row")
    tab.page.locator(f"button[aria-label='View details for {column}']").click()
    expect(details).to_have_count(0)
    tab.page.locator(f"button[aria-label='Edit default value for {column}']").click()
    dialog = modal(tab)
    retype(dialog.locator("#metadataValue"), "adult")
    tab.step("table-column-03-value", "Setting the column's value for every sample")
    dialog.get_by_role("button", name=re.compile("Save Value")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

    tab.page.locator(f"button[aria-label='View history for {column}']").click()
    dialog = modal(tab)
    expect(dialog.get_by_text("adult").first).to_be_visible()
    tab.step("table-column-04-history", "The column's history: who changed it, when, and from what")
    dialog.locator(".modal-footer button").last.click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

    tab.page.locator(f"button[aria-label='Hide {column}']").click()
    expect(tab.page.locator(f"button[aria-label='Show {column}']")).to_be_visible()
    tab.step("table-column-05-hidden", "A hidden column stays in the table but is not shown")
    saved = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(), column)
    assert saved and saved[0]["value"] == "adult" and saved[0]["hidden"], f"the column was not saved: {saved}"
    assert saved[0]["ontology_type"] == "ms_unique_vocabularies" and saved[0]["custom_ontology_filters"] == {
        "ms_unique_vocabularies": {"term_type": "developmental stage"}}, f"the column lost its template's ontology: {saved}"
    assert saved[0]["template"] == templates[0]["id"], f"the column is not linked to its template: {saved[0]['template']}"

    tab.page.locator(f"button[aria-label='Show {column}']").click()
    tab.page.get_by_role("button", name=re.compile("Table")).first.click()
    confirm_with(tab, tab.page.locator(f"button[title='Remove {column} column']").first, "table-column-06-remove",
                 "Removing a column asks for confirmation")
    gone = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(), column)
    assert not gone, "the column was not removed"


def test_correcting_a_value_everywhere_with_search_and_replace(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    wrong, right = "squamous epitheliel cells", "squamous epithelial cells"
    assert columns_named(study_table, "characteristics[cell type]")[0]["value"] == wrong
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    tab.page.get_by_role("button", name=re.compile("Replace")).first.click()
    dialog = modal(tab)
    expect(dialog.locator("#oldValue")).to_have_class(re.compile(r"\bng-pristine\b"))
    dialog.locator("#oldValue").fill(wrong)
    dialog.locator("#newValue").fill(right)
    dialog.locator("#columnSelect").select_option(label="characteristics[cell type]")
    dialog.locator("#updatePools").check()
    tab.step("table-replace-01", "Correcting a misspelt value in one column, and in the sample pools too")
    dialog.get_by_role("button", name=re.compile("Replace All")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    expect(tab.page.get_by_text(right).filter(visible=True).first).to_be_visible()
    tab.step("table-replace-02-done", "The corrected value in the table")
    saved = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(),
                          "characteristics[cell type]")
    assert saved[0]["value"] == right, f"the value was not replaced: {saved}"



def test_auto_filling_a_column(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    column = "comment[fraction identifier]"
    before = columns_named(study_table, column)[0]
    assert before["value"] == "not applicable" or (not before["value"] and before["not_applicable"]), before
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    tab.page.get_by_role("button", name=re.compile("List")).first.click()
    tab.page.locator("input[placeholder='Filter columns...']").fill("fraction")
    tab.page.locator(f"button[aria-label='Auto-fill values for {column}']").click()
    dialog = modal(tab)
    expect(dialog.locator("#template")).to_have_class(re.compile(r"\bng-pristine\b"))
    retype(dialog.locator("#template"), "1")
    apply = dialog.get_by_role("button", name=re.compile(f"Apply to {len(ROWS)} samples"))
    expect(apply).to_be_enabled()
    apply.scroll_into_view_if_needed()
    tab.step("table-autofill-01", "Auto-filling a column for every sample from a template; Apply is below the samples")
    apply.click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    tab.step("table-autofill-02-done", "The column filled for every sample", keep_notifications=True)
    saved = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(), column)
    filled = {int(item["samples"]): item["value"] for item in saved[0]["modifiers"]}
    assert filled == {index: "1" for index in range(1, len(ROWS) + 1)}, f"not every sample was filled: {filled}"


def test_pooling_samples(owner_vanilla, study_table, api_url, lab):
    tab, owner = owner_vanilla, lab["owner"]
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    tab.page.get_by_role("button", name=re.compile("Create Pool")).first.click()
    dialog = modal(tab)
    expect(dialog.locator("#poolName")).to_have_class(re.compile(r"\bng-pristine\b"))
    dialog.locator("#poolName").fill("T-HEp3 reference")
    dialog.locator("#isReference").check()
    for name in ("T-HEp3 #1", "T-HEp3 #2"):
        dialog.locator("tr", has_text=name).locator("input[type='checkbox']").check()
    tab.step("table-pool-01-new", "Naming the pool and ticking the samples it is made from")
    dialog.get_by_role("button", name=re.compile("Pooled & Independent")).click()
    expect(dialog.locator("#pooledAndIndependentSamples")).to_have_value(re.compile(r"^3,\s*4$"))
    tab.step("table-pool-01b-assigned", "The samples assigned as pooled and independent: they are also run on their own")
    dialog.get_by_role("button", name=re.compile("Create Pool")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

    pools = [pool for pool in results(owner.get(api_url + "sample-pools/", params={
        "metadata_table": study_table["id"], "limit": 10}, timeout=30)) if pool["pool_name"] == "T-HEp3 reference"]
    assert pools, "the pool was not created"
    values = {column["name"]: column["value"] for column in pools[0]["metadata_columns"]}
    assert values["characteristics[pooled sample]"] == "SN=T-HEp3 #1;SN=T-HEp3 #2", values
    assert values["characteristics[organism]"] == "homo sapiens", values
    assert values["characteristics[biological replicate]"] == "pooled", values
    assert values["comment[data file]"] == "", values

    pool_file = "180615_554_AN_Tref.raw"
    tab.page.locator("[title='Click to edit comment[data file] for pool T-HEp3 reference']").first.click()
    dialog = modal(tab)
    retype(dialog.locator("#metadataValue"), pool_file)
    tab.step("table-pool-02-own-run", "Giving the pool its own data file; values its samples share are filled in")
    dialog.get_by_role("button", name=re.compile("Save Value")).click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    edited = owner.get(api_url + f"sample-pools/{pools[0]['id']}/", timeout=30).json()
    saved_file = [column for column in edited["metadata_columns"] if column["name"] == "comment[data file]"]
    assert saved_file and saved_file[0]["value"] == pool_file, f"the pool's data file was not saved: {saved_file}"
    tab.page.get_by_text("T-HEp3 reference").first.scroll_into_view_if_needed()
    tab.step("table-pool-03-pools", "The pool in the Sample Pool table: pooled where its samples differ")

    exported = list(csv.reader(exported_sdrf(owner, api_url, study_table).splitlines(), delimiter="\t"))
    header = exported[0]
    pool_rows = [row for row in exported[1:] if row[header.index("source name")] == "T-HEp3 reference"]
    assert len(pool_rows) == 1, f"expected one pool row: {pool_rows}"
    pool_row = dict(zip(header, pool_rows[0]))
    assert pool_row["characteristics[pooled sample]"] == "SN=T-HEp3 #1;SN=T-HEp3 #2", pool_row
    assert pool_row["characteristics[biological replicate]"] == "pooled", pool_row
    assert pool_row["comment[data file]"] == pool_file, pool_row
    members = [row for row in exported[1:] if row[header.index("source name")] in ("T-HEp3 #1", "T-HEp3 #2")]
    assert {row[header.index("characteristics[pooled sample]")] for row in members} == {"not pooled"}, members


def exported_sdrf(owner, api_url, table):
    """The table's SDRF file from the background export the app uses, with its pools."""
    queued = owner.post(api_url + "async-export/sdrf_file/", json={
        "metadata_table_id": table["id"], "metadata_column_ids": [column["id"] for column in table["columns"]],
        "sample_number": table["sample_count"], "include_pools": True}, timeout=30)
    assert queued.status_code in (200, 201, 202), f"queuing the export failed: {queued.status_code} {queued.text[:200]}"
    task_id = queued.json()["task_id"]
    for _ in range(120):
        task = owner.get(api_url + f"async-tasks/{task_id}/", timeout=30).json()
        if task["status"] in ("SUCCESS", "FAILURE"):
            break
        time.sleep(1)
    assert task["status"] == "SUCCESS", f"the export failed: {task}"
    link = urlsplit(owner.get(api_url + f"async-tasks/{task_id}/download_url/", timeout=30).json()["download_url"])
    downloaded = owner.get(api_url.split("/api/v1/")[0] + link.path + "?" + link.query, timeout=60)
    assert downloaded.status_code == 200, f"downloading the export failed: {downloaded.status_code}"
    return downloaded.content.decode("utf-8")

