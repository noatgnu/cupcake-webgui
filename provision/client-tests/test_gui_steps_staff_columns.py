import pytest
from example_sdrf import ROWS, STUDY
from playwright.sync_api import expect
from steps_support import admin_cupcake, browser, modal  # noqa: F401
from support import created, unique

pytestmark = [pytest.mark.login, pytest.mark.writes]

STAFF_COLUMNS = (
    "comment[instrument]",
    "comment[dissociation method]",
    "comment[collision energy]",
    "comment[precursor mass tolerance]",
    "comment[fragment mass tolerance]",
)


@pytest.fixture
def template(api, api_url):
    schemas = {item["name"]: item for item in api.get(api_url + "metadata-table-templates/available_schemas/",
                                                      timeout=30).json()}
    made = created(api.post(api_url + "metadata-table-templates/create_from_schema/", json={
        "name": unique(f"{STUDY} template"), "schema_ids": [schemas["ms-proteomics"]["id"], schemas["human"]["id"]]},
        timeout=300), "template")
    yield made
    api.delete(api_url + f"metadata-table-templates/{made['id']}/", timeout=60)


def staff_column_ids(api, api_url, template_id):
    columns = api.get(api_url + f"metadata-table-templates/{template_id}/", timeout=30).json()["user_columns"]
    by_name = {column["name"]: column["id"] for column in columns}
    missing = [name for name in STAFF_COLUMNS if name not in by_name]
    assert not missing, f"the template has no {missing}"
    return [by_name[name] for name in STAFF_COLUMNS]


def test_marking_staff_only_columns_and_choosing_what_an_import_fills(admin_cupcake, template, api, api_url):
    tab = admin_cupcake
    ids = staff_column_ids(api, api_url, template["id"])

    tab.open("jobs/templates", "ccv-metadata-table-templates")
    tab.page.locator("#templateSearch").fill(template["name"])
    row = tab.page.locator("tr", has_text=template["name"])
    expect(row).to_have_count(1)
    row.locator("button[title='Edit template']").click()
    dialog = modal(tab)
    for column_id in ids:
        dialog.locator(f"tr[data-column-id='{column_id}'] input[type='checkbox']").check()
    mark = dialog.locator("button[title='Mark selected as Staff Only']")
    expect(dialog.get_by_text(f"{len(ids)} column(s) selected")).to_be_visible()
    mark.scroll_into_view_if_needed()
    tab.step("staff-columns-01-template-select", "Selecting the columns the core facility fills in, with Mark Staff "
                                                 "Only above the template's columns")
    mark.click()
    first = dialog.locator(f"tr[data-column-id='{ids[0]}']")
    expect(first.locator("[title='Staff Only']")).to_be_visible()
    first.scroll_into_view_if_needed()
    tab.step("staff-columns-02-template-marked", "Staff-only columns carry a shield; tables made from the template "
                                                 "copy the setting")
    columns = api.get(api_url + f"metadata-table-templates/{template['id']}/", timeout=30).json()["user_columns"]
    assert {column["id"] for column in columns if column.get("staff_only")} >= set(ids)
    dialog.locator(".modal-header .btn-close").click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

    job = created(api.post(api_url + "instrument-jobs/", json={"job_name": unique(STUDY), "job_type": "analysis",
                                                               "sample_number": len(ROWS)}, timeout=30), "job")
    try:
        table = api.post(api_url + f"instrument-jobs/{job['id']}/create_metadata_from_template/",
                         json={"template_id": template["id"], "sample_count": len(ROWS)}, timeout=300)
        assert table.status_code in (200, 201), f"creating the job's table failed: {table.status_code} {table.text[:300]}"
        submitted = api.post(api_url + f"instrument-jobs/{job['id']}/submit/", timeout=30)
        assert submitted.status_code == 200, f"submitting the job failed: {submitted.status_code} {submitted.text[:300]}"

        tab.open(f"jobs/{job['id']}", "app-job-detail", job["job_name"])
        editor = tab.page.locator("app-metadata-table-editor").first
        editor.locator("label[for='filterStaff']").click()
        notifications = tab.page.locator(".toast-container ngb-toast")
        for close in notifications.locator(".btn-close").all():
            close.click()
        expect(notifications).to_have_count(0)
        import_button = editor.locator("button[title='Import']")
        import_button.evaluate("button => button.scrollIntoView({block: 'center'})")
        import_button.click()
        scope = editor.get_by_text("Columns to Import")
        expect(scope).to_be_visible()
        tab.step("staff-columns-03-import-scope", "Staff choose whether an import fills all columns or only the "
                                                  "submitter columns")
        tab.page.keyboard.press("Escape")
        expect(scope).to_be_hidden()
        editor.locator("button[title='Export']").click()
        annotation_tool = editor.locator("#includeAnnotationTool")
        expect(annotation_tool).to_be_visible()
        if not annotation_tool.is_checked():
            editor.locator("label[for='includeAnnotationTool']").click()
        expect(annotation_tool).to_be_checked()
        tab.step("sdrf-export-annotation-tool", "With Name Cupcake in the SDRF on, the exported file records Cupcake "
                                                "and its version in comment[sdrf annotation tool]")
    finally:
        api.delete(api_url + f"instrument-jobs/{job['id']}/", timeout=60)
