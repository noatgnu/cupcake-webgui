"""
Instrument jobs after their submission, step by step in a browser.

A user carries on with a draft job and notes a submitted one; staff editing a submitted job is part of the submission
test in test_gui_steps.py. With CUPCAKE_SCREENSHOTS_DIR set, every step is saved under steps-cupcake/. The jobs are
deleted afterwards. Needs CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import re

import pytest
from example_sdrf import CELL_LINE, EXAMPLE_SDRF, ROWS, SAMPLES, STUDY
from playwright.sync_api import expect
from steps_support import admin_cupcake, browser, modal, owner_cupcake  # noqa: F401
from support import created, lab, results, unique  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]


@pytest.fixture
def make_job(lab, api, api_url):
    """Create jobs for the lab owner, submitted when asked, and delete them afterwards."""
    owner = lab["owner"]
    made = []

    def make(name, submit=False):
        job = created(owner.post(api_url + "instrument-jobs/", json={"job_name": name, "job_type": "analysis",
                                                                     "sample_number": len(SAMPLES)}, timeout=30), "job")
        if submit:
            submitted = owner.post(api_url + f"instrument-jobs/{job['id']}/submit/", timeout=30)
            assert submitted.status_code == 200, f"submitting the job failed: {submitted.status_code} {submitted.text}"
        made.append(job)
        return job

    yield make
    for job in made:
        api.delete(api_url + f"instrument-jobs/{job['id']}/", timeout=60)


def test_carrying_on_with_a_draft_job(owner_cupcake, make_job):
    tab = owner_cupcake
    name = unique(STUDY)
    make_job(name)
    tab.open("jobs", "app-job-list")
    tab.page.locator("input[placeholder='Search jobs...']").fill(name)
    tab.page.get_by_text(name).filter(visible=True).first.click()
    tab.step("job-09-draft", "A draft job in your jobs, with Continue Editing Draft")
    tab.page.locator("button[title='Continue Editing Draft']").first.click()
    expect(tab.page.locator("app-job-submission")).to_be_visible()
    expect(tab.page.locator("#jobName, input[placeholder='Enter job title']").first).to_have_value(name)
    tab.step("job-10-continue", "The submission opens where the draft was left")


def test_noting_a_submitted_job(owner_cupcake, lab, make_job, api_url):
    tab, owner = owner_cupcake, lab["owner"]
    job = make_job(unique(f"{CELL_LINE} knockdown"), submit=True)
    tab.open(f"jobs/{job['id']}", "app-job-detail", job["job_name"])
    tab.step("job-11-detail", "A job's page: its information, staff, metadata table, timeline and annotations")
    tab.page.locator("app-job-annotations").get_by_role("button", name=re.compile(r"\bAdd$")).first.click()
    dialog = modal(tab)
    dialog.locator("#textAnnotation").fill(f"{SAMPLES[0]} to {SAMPLES[-1]} shipped on dry ice")
    tab.step("job-12-note", "Adding a note to the job; files, recordings and calculations can be added too")
    dialog.locator(".modal-footer .btn-primary").last.click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    expect(tab.page.get_by_text(f"{SAMPLES[0]} to {SAMPLES[-1]} shipped").first).to_be_visible()
    tab.step("job-13-noted", "The note among the job's annotations")
    notes = [item for item in results(owner.get(api_url + "instrument-job-annotations/",
                                                params={"instrument_job": job["id"], "limit": 10}, timeout=30))
             if item.get("instrument_job") == job["id"]]
    assert notes, "the note was not saved"


def source_names(table):
    """Each sample's source name in a table, from the column's value and its per-sample modifiers."""
    column = next(item for item in table["columns"] if item["name"] == "source name")
    names = [column.get("value") or "" for _ in range(table["sample_count"])]
    for modifier in column.get("modifiers") or []:
        for part in str(modifier["samples"]).split(","):
            start, _, end = part.strip().partition("-")
            for index in range(int(start), int(end or start) + 1):
                names[index - 1] = modifier["value"]
    return names


@pytest.fixture
def draft_with_table(lab, api, api_url, make_job):
    """A draft job of the owner's with a metadata table filled from the example SDRF file."""
    owner = lab["owner"]
    schemas = {item["name"]: item for item in api.get(api_url + "metadata-table-templates/available_schemas/",
                                                      timeout=30).json()}
    template = created(owner.post(api_url + "metadata-table-templates/create_from_schema/", json={
        "name": unique(f"{STUDY} template"), "schema_ids": [schemas["ms-proteomics"]["id"], schemas["human"]["id"]]},
        timeout=300), "template")
    job = make_job(unique(STUDY))
    table = owner.post(api_url + f"instrument-jobs/{job['id']}/create_metadata_from_template/",
                       json={"template_id": template["id"], "sample_count": len(ROWS)}, timeout=300)
    assert table.status_code in (200, 201), f"creating the job's table failed: {table.status_code} {table.text[:300]}"
    table_id = table.json()["metadata_table"]["id"]
    with EXAMPLE_SDRF.open("rb") as handle:
        imported = owner.post(api_url + "metadata-management/import_sdrf_file/",
                              data={"metadata_table_id": table_id, "replace_existing": "true"},
                              files={"file": (EXAMPLE_SDRF.name, handle, "text/tab-separated-values")}, timeout=300)
    assert imported.status_code in (200, 201), f"importing the example failed: {imported.status_code} {imported.text[:300]}"
    owner.patch(api_url + f"instrument-jobs/{job['id']}/", json={"sample_number": len(ROWS)}, timeout=30)
    yield job, table_id
    owner.delete(api_url + f"metadata-table-templates/{template['id']}/", timeout=60)


def test_drafting_a_job_and_changing_its_samples(owner_cupcake, draft_with_table, lab, api_url):
    tab, owner = owner_cupcake, lab["owner"]
    job, table_id = draft_with_table
    count = len(ROWS)

    def table():
        return owner.get(api_url + f"metadata-tables/{table_id}/", timeout=30).json()

    names = source_names(table())

    tab.open(f"jobs/submit?jobId={job['id']}&step=3", "app-step-three-samples")
    tab.page.locator("#sampleNumber").fill(str(count + 2))
    tab.step("job-14-more-samples", "Two more samples for a draft job whose metadata table is already started")
    tab.page.locator("app-step-three-samples button.btn-primary").click()
    expect(tab.page.locator("app-step-three-samples")).to_have_count(0)
    assert table()["sample_count"] == count + 2, "the table did not grow with the samples"

    tab.open(f"jobs/submit?jobId={job['id']}&step=3", "app-step-three-samples")
    tab.page.locator("#sampleNumber").fill(str(count - 1))
    tab.page.locator("app-step-three-samples button.btn-primary").click()
    dialog = tab.page.locator("ngb-modal-window").last
    expect(dialog.get_by_text("Remove samples").first).to_be_visible()
    tab.step("job-15-remove", "Fewer samples: choosing which three to remove from the table", busy_ok=True)
    for index in (2, count + 1, count + 2):
        dialog.locator(f"input[data-sample='{index}']").check()
    expect(dialog.locator(".btn-danger")).to_be_enabled()
    tab.step("job-16-chosen", "Three samples chosen; the others keep their values", busy_ok=True)
    dialog.locator(".btn-danger").click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    expect(tab.page.locator("app-step-three-samples")).to_have_count(0)
    after = table()
    assert after["sample_count"] == count - 1, f"the table has {after['sample_count']} samples"
    assert source_names(after) == names[:1] + names[2:], "the remaining samples did not keep their names in order"

    tab.open(f"jobs/submit?jobId={job['id']}&step=5", "app-step-five-review-submit")
    tab.page.locator(".collapse-steps").click()
    expect(tab.page.locator(".job-panel-left.collapsed")).to_be_visible()
    tab.step("job-17-collapsed", "The steps hidden to give the metadata table more room", busy_ok=True)
    tab.page.locator(".collapse-steps").click()
    expect(tab.page.locator(".job-panel-left.collapsed")).to_have_count(0)



def test_project_session_metadata_suggestions(admin_cupcake, api, api_url, cleanup):
    tab = admin_cupcake

    def create(resource, payload):
        item = created(api.post(api_url + resource, json=payload, timeout=30), resource)
        cleanup(f"{resource}{item['id']}/")
        return item

    project = create("projects/", {"project_name": "HEp-3 dormancy study"})
    session = create("sessions/", {"name": "HEp-3 Dormancy Run 1", "projects": [project["id"]]})
    annotation = create("session-annotations/", {
        "session": session["id"],
        "annotation_data": {"annotation_type": "text", "annotation": "Sample preparation observations"},
    })
    column_name = "characteristics[organism]"
    value = "Homo sapiens"
    annotation_column = api.post(
        api_url + f"session-annotations/{annotation['id']}/add_metadata_column/",
        json={"name": column_name, "type": "characteristics", "value": value},
        timeout=30,
    )
    assert annotation_column.status_code == 201, annotation_column.text

    table = create("metadata-tables/", {"name": "HEp-3 sample metadata", "sample_count": 1})
    column_response = api.post(
        api_url + f"metadata-tables/{table['id']}/add_column/",
        json={"column_data": {"name": column_name, "type": "characteristics"}},
        timeout=30,
    )
    assert column_response.ok, column_response.text
    column_id = column_response.json()["column"]["id"]
    job = create("instrument-jobs/", {
        "job_name": "HEp-3 dormancy analysis",
        "job_type": "analysis",
        "metadata_table": table["id"],
        "project": project["id"],
    })

    tab.open(f"jobs/{job['id']}", "app-job-detail", job["job_name"])
    expect(tab.page.get_by_text(project["project_name"], exact=True)).to_be_visible()
    tab.step("job-project-assignment", "The job belongs to the project that contains the session.")
    tab.page.get_by_title("Edit default value", exact=True).click()
    dialog = modal(tab)
    expect(dialog.get_by_role("heading", name="Project Session Annotations")).to_be_visible()
    suggestion = dialog.get_by_role("button", name=value, exact=True)
    expect(suggestion).to_be_visible()
    tab.step("job-project-suggestions", "The metadata editor offers the organism value from a session annotation in the same project.")
    suggestion.click()
    expect(dialog.locator('[formcontrolname="value"]').filter(visible=True).first).to_have_value(value)
    dialog.get_by_role("button", name="Save Value").click()
    expect(dialog).to_have_count(0)
    saved_value = tab.page.locator("app-metadata-table-editor .metadata-cell").get_by_text(value, exact=True)
    expect(saved_value).to_be_visible()
    saved_value.scroll_into_view_if_needed()
    saved = api.get(api_url + f"metadata-columns/{column_id}/", timeout=30)
    assert saved.ok, saved.text
    assert saved.json()["value"] == value
    tab.step("job-project-suggestion-saved", "The job metadata table shows the organism value after saving.")
