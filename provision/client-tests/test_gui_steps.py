"""
Everyday tasks in Cupcake and Cupcake Vanilla, carried out step by step in a browser as a user would.

Each test goes through one task from its first click to its result, checks what the appliance did, and
with CUPCAKE_SCREENSHOTS_DIR set saves every step in order for the user manual under steps-vanilla/ and
steps-cupcake/, named <task>-<number>-<step>. Anything a test creates is removed afterwards. Needs
CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import csv
import re
from pathlib import Path

import pytest
from example_sdrf import ENZYMES, INSTRUMENT, LABEL, PRECURSOR_TOLERANCE
from playwright.sync_api import expect
from steps_support import admin_cupcake, admin_vanilla, browser, fill, modal, owner_cupcake, owner_vanilla, retype  # noqa: F401
from support import created, lab, results, unique  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]

SDRF = (
    "source name\tcharacteristics[organism]\tcharacteristics[organism part]\tcharacteristics[disease]\tassay name\t"
    "technology type\tcomment[data file]\n"
    "liver-1\thomo sapiens\tliver\tnormal\trun 1\tproteomic profiling by mass spectrometry\tliver-1.raw\n"
    "liver-2\thomo sapiens\tliver\thepatocellular carcinoma\trun 2\tproteomic profiling by mass spectrometry\tliver-2.raw\n"
    "kidney-1\thomo sapiens\tkidney\tnormal\trun 3\tproteomic profiling by mass spectrometry\tkidney-1.raw\n"
)
STRAINS = "id,name,synonyms\nLAB:0001,K-12 MG1655,MG1655\nLAB:0002,BL21(DE3),BL21\nLAB:0003,DH5 alpha,DH5a\n"


def test_creating_a_metadata_table_and_filling_it_from_an_sdrf_file(owner_vanilla, lab, api_url):
    tab, owner = owner_vanilla, lab["owner"]
    name = unique("liver and kidney study")
    try:
        tab.open("metadata-tables", "app-metadata-tables", "Metadata Tables")
        tab.step("table-01-list", "The list of metadata tables, with New Table at the top")

        tab.page.get_by_role("button", name="New Table").first.click()
        dialog = modal(tab)
        expect(dialog.get_by_text("Loading lab groups")).to_have_count(0)
        fill(dialog.locator("#tableName"), name)
        fill(dialog.locator("#sampleCount"), "3")
        tab.step("table-02-new-table", "Naming the new table and giving its number of samples")
        dialog.locator("button[type='submit'], .modal-footer .btn-primary").last.click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        row = tab.page.locator("tbody tr", has_text=name)
        expect(row).to_have_count(1)
        tab.step("table-03-created", "The new table in the list", keep_notifications=True)

        row.locator("button[title='View table']").click()
        expect(tab.page.get_by_text(name).filter(visible=True).first).to_be_visible()
        tab.step("table-04-empty-table", "The new table, ready for its samples")

        tab.page.get_by_role("button", name="Import").first.click()
        expect(tab.page.get_by_text("Import SDRF File").filter(visible=True)).to_be_visible()
        tab.step("table-05-import-menu", "Choosing Import SDRF File from the Import menu")
        tab.page.keyboard.press("Escape")
        tab.page.locator("input[type='file'][accept='.txt,.tsv']").set_input_files(
            {"name": "liver-and-kidney.sdrf.tsv", "mimeType": "text/tab-separated-values", "buffer": SDRF.encode()}
        )
        confirm = modal(tab)
        expect(confirm.get_by_text("Import SDRF data into table")).to_be_visible()
        tab.step("table-06-confirm-import", "Confirming the import of the SDRF file into the table")
        confirm.get_by_role("button", name="Confirm").click()
        expect(tab.page.get_by_text("hepatocellular carcinoma").filter(visible=True).first).to_be_visible(timeout=120000)
        tab.step("table-07-imported", "The samples and columns read from the SDRF file")

        tab.page.get_by_role("button", name="Export").first.click()
        expect(tab.page.get_by_text("Export as SDRF").filter(visible=True)).to_be_visible()
        annotation_tool = tab.page.locator("#includeAnnotationTool")
        if not annotation_tool.is_checked():
            tab.page.locator("label[for='includeAnnotationTool']").click()
        expect(annotation_tool).to_be_checked()
        tab.step("table-08-export-menu", "Exporting the table as SDRF or Excel, with Cupcake named in the SDRF file")
        with tab.page.expect_download(timeout=120000) as download:
            tab.page.get_by_text("Export as SDRF").filter(visible=True).click()
        with open(download.value.path(), encoding="utf-8") as handle:
            exported = handle.read()
        assert "hepatocellular carcinoma" in exported and "kidney-1" in exported, "the exported SDRF lost samples"
        assert "comment[sdrf annotation tool]" in exported.splitlines()[0], "the exported SDRF does not name Cupcake"
    finally:
        for table in results(owner.get(api_url + "metadata-tables/", params={"search": name, "limit": 10}, timeout=30)):
            if table.get("name") == name:
                owner.delete(api_url + f"metadata-tables/{table['id']}/", timeout=60)


def test_creating_a_custom_vocabulary_and_importing_its_terms(admin_vanilla, api, api_url):
    tab = admin_vanilla
    label = unique("lab strains")
    try:
        tab.open("vocabularies", "ccv-vocabulary-manager", "Vocabularies")
        tab.step("vocabulary-01-list", "The vocabularies available for metadata columns")

        tab.page.get_by_role("button", name="New vocabulary").click()
        dialog = modal(tab)
        dialog.locator("#vocabularyKind").fill("strain")
        dialog.locator("#vocabularyDescription").fill("Bacterial strains kept in the lab")
        fill(dialog.locator("#vocabularyLabel"), label)
        expect(dialog.get_by_role("button", name="Create")).to_be_enabled()
        tab.step("vocabulary-02-new", "Describing a new custom vocabulary")
        dialog.get_by_role("button", name="Create").click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)

        tab.page.locator("#vocabularySearch").fill(label)
        row = tab.page.locator("tbody tr", has_text=label)
        expect(row).to_have_count(1)
        tab.step("vocabulary-03-created", "The new vocabulary in the list, still without terms", keep_notifications=True)

        row.locator("button[title='Import terms']").click()
        dialog = modal(tab)
        dialog.locator("#vocabularyFile").set_input_files({"name": "strains.csv", "mimeType": "text/csv", "buffer": STRAINS.encode()})
        expect(dialog.locator("#nameColumn")).to_have_value("name")
        expect(dialog.locator("#idColumn")).to_have_value("id")
        expect(dialog.locator("#synonymsColumn")).to_have_value("synonyms")
        tab.step("vocabulary-04-import", "Choosing which file columns hold the names, ids and synonyms")
        dialog.get_by_role("button", name="Import").click()
        expect(row.locator("td").nth(3)).to_have_text("3", timeout=120000)
        tab.step("vocabulary-05-imported", "The vocabulary after its terms were imported")
        if tab.page.locator("ngb-modal-window").count():
            modal(tab).get_by_role("button", name="Close").click()

        row.locator("button[title='Browse terms']").click()
        dialog = modal(tab)
        expect(dialog.get_by_text("BL21(DE3)")).to_be_visible()
        tab.step("vocabulary-06-terms", "Browsing and editing the terms of the vocabulary")
        dialog.locator(".btn-close").click()

        row.locator("button[title='Delete']").click()
        confirm = modal(tab)
        tab.step("vocabulary-07-delete", "Deleting a vocabulary that no column uses")
        confirm.locator(".modal-footer .btn-danger, .modal-footer .btn-primary").last.click()
        expect(row).to_have_count(0)
    finally:
        for vocabulary in results(api.get(api_url + "vocabularies/", params={"search": label, "limit": 10}, timeout=30)):
            if vocabulary.get("label") == label:
                api.delete(api_url + f"vocabularies/{vocabulary['key']}/", timeout=60)


def test_writing_a_protocol_and_running_it_as_a_session(owner_cupcake, lab, api_url):
    tab, owner = owner_cupcake, lab["owner"]
    title = unique("Rab10 expression and purification")
    session_name = unique("Rab10 Overnight Culture")
    try:
        tab.open("protocols", "app-protocol-list")
        tab.step("protocol-01-list", "Your protocols, with Create Protocol at the top")

        tab.page.get_by_role("button", name="Create Protocol").first.click()
        dialog = modal(tab)
        dialog.locator("#protocolDescription").fill("Expression, phosphorylation, purification and quality control of Rab10 (1-181).")
        fill(dialog.locator("#protocolTitle"), title)
        tab.step("protocol-02-new", "Naming and describing a new protocol")
        dialog.get_by_role("button", name=re.compile("Create Protocol")).click()
        expect(tab.page.locator("app-protocol-editor")).to_be_visible()
        tab.step("protocol-03-editor", "The protocol editor, ready for sections and steps", keep_notifications=True)

        tab.page.locator(".card-header", has_text="Sections").locator("button.btn-primary").click()
        section_title = tab.page.locator("#sectionDescription")
        expect(section_title).to_be_visible()
        section_title.fill("Overnight culture")
        section_form = tab.page.locator("form", has=section_title)
        section_form.locator("app-duration-input input").nth(2).fill("30")
        tab.step("protocol-04-section", "Adding a section and giving it a title and duration")
        section_form.locator("button.btn-success").click()
        expect(tab.page.locator(".list-group-item, .section-item", has_text="Overnight culture").first).to_be_visible()

        tab.page.get_by_role("button", name=re.compile("Add Step")).first.click()
        dialog = modal(tab)
        dialog.locator(".ql-editor").fill("Transfer the selected colony into 300 mL LB broth medium.")
        tab.step("protocol-05-step", "Writing a step of the section")
        dialog.get_by_role("button", name=re.compile("Create Step")).click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        expect(tab.page.get_by_text("Transfer the selected colony").filter(visible=True).first).to_be_visible()
        tab.step("protocol-06-written", "The protocol with its section and step")

        tab.page.get_by_role("button", name=re.compile("Start Session")).first.click()
        dialog = modal(tab)
        fill(dialog.locator("#sessionName"), session_name)
        tab.step("protocol-07-new-session", "Starting a session from the protocol")
        dialog.get_by_role("button", name=re.compile("Create & Start Session")).click()
        expect(tab.page.locator("app-session-list")).to_be_visible()
        tab.page.get_by_text(session_name).filter(visible=True).first.click()
        tab.step("protocol-08-sessions", "The new session in your sessions, with Open Session beside it", keep_notifications=True)
        made = [row for row in results(owner.get(api_url + "sessions/", params={"search": session_name, "limit": 10}, timeout=30))
                if row.get("name") == session_name]
        assert made and made[0]["enabled"] is False, f"a new session should start private: {made}"
        tab.page.locator("button[title='Open Session']").first.click()
        expect(tab.page.locator("app-session-detail")).to_be_visible()
        expect(tab.page.get_by_text("Transfer the selected colony").filter(visible=True).first).to_be_visible()
        tab.step("protocol-09-session", "The session, showing the first step to carry out")

        tab.page.get_by_role("button", name=re.compile(r"\bAdd\s*$")).filter(visible=True).first.click()
        dialog = modal(tab)
        dialog.locator("#textAnnotation").fill("Selected an isolated colony. Labelled the flask Rab10-01.")
        tab.step("protocol-10-note", "Writing a note on the step")
        dialog.locator(".modal-footer button.btn-primary").last.click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        expect(tab.page.get_by_text("Selected an isolated colony").filter(visible=True).first).to_be_visible()
        tab.step("protocol-11-noted", "The note saved on the step for everyone in the session")
    finally:
        for session in results(owner.get(api_url + "sessions/", params={"search": session_name, "limit": 10}, timeout=30)):
            if session.get("name") == session_name:
                owner.delete(api_url + f"sessions/{session['id']}/", timeout=60)
        for protocol in results(owner.get(api_url + "protocols/", params={"search": title, "limit": 10}, timeout=30)):
            if protocol.get("protocol_title") == title:
                owner.delete(api_url + f"protocols/{protocol['id']}/", timeout=60)


def test_naming_a_step_reagent_in_the_step_with_templates(owner_cupcake, lab, api_url):
    tab, owner = owner_cupcake, lab["owner"]
    title = unique("Rab10 reagent templates")
    reagent_name = unique("LB broth medium")
    session_name = unique("Rab10 template run")
    try:
        tab.open("protocols", "app-protocol-list")
        tab.page.get_by_role("button", name="Create Protocol").first.click()
        dialog = modal(tab)
        fill(dialog.locator("#protocolTitle"), title)
        dialog.get_by_role("button", name=re.compile("Create Protocol")).click()
        expect(tab.page.locator("app-protocol-editor")).to_be_visible()
        tab.page.locator(".card-header", has_text="Sections").locator("button.btn-primary").click()
        section_title = tab.page.locator("#sectionDescription")
        section_title.fill("Overnight culture")
        tab.page.locator("form", has=section_title).locator("button.btn-success").click()
        expect(tab.page.get_by_role("heading", name=re.compile("Steps: Overnight culture"))).to_be_visible()
        tab.page.wait_for_load_state("networkidle")
        tab.page.get_by_role("button", name=re.compile("Add Step")).first.click()
        dialog = modal(tab)
        dialog.locator(".ql-editor").fill("Transfer the selected colony")
        dialog.get_by_role("button", name=re.compile("Create Step")).click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        expect(tab.page.get_by_text("Transfer the selected colony").filter(visible=True).first).to_be_visible()
        tab.page.wait_for_load_state("networkidle")

        tab.page.locator("button[title='Add Reagent']").first.click()
        dialog = modal(tab)
        fill(dialog.locator("#reagentName"), reagent_name)
        dialog.locator(".modal-title").click()
        dialog.locator("#reagentUnit").select_option("mL")
        fill(dialog.locator("#quantity"), "300")
        dialog.locator("#scalable").check()
        fill(dialog.locator("#scalableFactor"), "2")
        tab.step("template-01-reagent", "Adding a reagent to the step: 300 mL of LB broth medium, scalable by a factor of 2")
        dialog.locator(".modal-footer .btn-primary").click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        expect(tab.page.get_by_text(reagent_name).filter(visible=True).first).to_be_visible()

        for close in tab.page.locator(".toast-container ngb-toast .btn-close").all():
            close.click()
        expect(tab.page.locator(".toast-container ngb-toast")).to_have_count(0)
        tab.page.locator("button[title='Insert Template']").first.click()
        expect(tab.page.locator(".dropdown-header", has_text="Insert Template")).to_be_visible()
        tab.step("template-02-insert-menu", "Insert Template beside the reagent copies one of its templates",
                 keep_notifications=True)
        tab.page.keyboard.press("Escape")

        tab.page.locator("button[title='Edit Step']").first.click()
        dialog = modal(tab)
        editor = dialog.locator(".ql-editor")
        def move_to_end():
            editor.evaluate("""node => {
                node.focus();
                const range = document.createRange();
                range.selectNodeContents(node);
                range.collapse(false);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
            }""")

        editor.fill("Transfer the selected colony into")
        move_to_end()
        tab.page.keyboard.type(" %broth")
        suggestions = dialog.locator(".dropdown-menu.show", has_text=reagent_name)
        expect(suggestions).to_be_visible()
        tab.step("template-03-suggest", "Typing a space, % and part of a reagent's name suggests its templates")
        suggestions.locator("button.dropdown-item", has_text=".quantity%").first.click()
        expect(suggestions).to_be_hidden()
        expect(editor).to_contain_text(".quantity%")
        expect(editor).not_to_contain_text("%broth")
        expect(editor).to_be_focused()
        tab.page.keyboard.type(" ")
        expect(editor).to_contain_text(".quantity% ")
        reagent_row = dialog.locator("tr", has_text=reagent_name)
        for button, text_after in (("bi-rulers", " "), ("bi-tag", " ("), ("bi-calculator", " "),
                                   ("bi-rulers", " for a double batch).")):
            move_to_end()
            reagent_row.locator(f"button:has(i.{button})").click()
            move_to_end()
            tab.page.keyboard.type(text_after)
        expect(editor).to_contain_text(".scaled_quantity%")
        tab.step("template-04-written", "The rest written with the insert buttons of Step Reagents")
        dialog.get_by_role("button", name="Preview").click()
        expect(dialog.get_by_text(f"Transfer the selected colony into 300 mL {reagent_name} (600 mL").first).to_be_visible()
        tab.step("template-05-preview", "Preview shows the step with its templates filled in")
        dialog.get_by_role("button", name=re.compile("Save Changes")).click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        expect(tab.page.get_by_text(f"Transfer the selected colony into 300 mL {reagent_name}").filter(visible=True).first).to_be_visible()
        tab.step("template-06-filled", "The protocol shows the reagent's quantity, unit and name in the step")

        tab.page.get_by_role("button", name=re.compile("Start Session")).first.click()
        dialog = modal(tab)
        fill(dialog.locator("#sessionName"), session_name)
        dialog.get_by_role("button", name=re.compile("Create & Start Session")).click()
        expect(tab.page.locator("app-session-list")).to_be_visible()
        tab.page.get_by_text(session_name).filter(visible=True).first.click()
        tab.page.locator("button[title='Open Session']").first.click()
        expect(tab.page.locator("app-session-detail")).to_be_visible()
        expect(tab.page.get_by_text(f"Transfer the selected colony into 300 mL {reagent_name}").filter(visible=True).first).to_be_visible()
        tab.step("template-07-session", "The filled-in step in a session")
    finally:
        for session in results(owner.get(api_url + "sessions/", params={"search": session_name, "limit": 10}, timeout=30)):
            if session.get("name") == session_name:
                owner.delete(api_url + f"sessions/{session['id']}/", timeout=60)
        for protocol in results(owner.get(api_url + "protocols/", params={"search": title, "limit": 10}, timeout=30)):
            if protocol.get("protocol_title") == title:
                owner.delete(api_url + f"protocols/{protocol['id']}/", timeout=60)
        for reagent in results(owner.get(api_url + "reagents/", params={"search": reagent_name, "limit": 10}, timeout=30)):
            if reagent.get("name") == reagent_name:
                owner.delete(api_url + f"reagents/{reagent['id']}/", timeout=60)


EXAMPLE_SDRF = Path(__file__).parent / "examples" / "PXD019185_PXD018883.sdrf.tsv"
PER_SAMPLE_COLUMNS = {"source name", "assay name", "comment[data file]"}
STAFF_ONLY_COLUMNS = {"comment[instrument]", "comment[data file]", "comment[fraction identifier]", "comment[technical replicate]"}


def example_sdrf_columns():
    """The columns of the example SDRF file, named and typed as the SDRF import does, with its first sample's values."""
    with EXAMPLE_SDRF.open(newline="") as handle:
        rows = csv.reader(handle, delimiter="\t")
        headers, first = next(rows), next(rows)
    columns = []
    for header, value in zip(headers, first):
        name = header.strip().lower()
        if "[" in name and "]" in name:
            kind = name.split("[")[0].strip()
        else:
            kind = "source_name" if name == "source name" else "special"
        column = {"name": name, "type": kind, "staff_only": name in STAFF_ONLY_COLUMNS}
        if name not in PER_SAMPLE_COLUMNS:
            column["value"] = value.strip()
        columns.append(column)
    return columns


@pytest.fixture
def job_setup(lab, api_url, cleanup):
    """A lab group the session owner manages, with a metadata table template made from an example SDRF file."""
    owner = lab["owner"]
    group = created(owner.post(api_url + "lab-groups/", json={"name": unique("proteomics core")}, timeout=30), "lab group")
    cleanup(f"lab-groups/{group['id']}/", owner)
    template = created(
        owner.post(
            api_url + "metadata-table-templates/",
            json={"name": unique("proteomics samples"), "lab_group": group["id"]},
            timeout=30,
        ),
        "table template",
    )
    cleanup(f"metadata-table-templates/{template['id']}/", owner)
    for column in example_sdrf_columns():
        added = owner.post(api_url + f"metadata-table-templates/{template['id']}/add_column/", json={"column_data": column}, timeout=30)
        assert added.status_code == 200, f"adding {column['name']} to the template failed: {added.status_code} {added.text[:200]}"
    return {"group": group, "template": template}


def save_and_continue(tab, heading):
    tab.page.get_by_role("button", name=re.compile("Save & Continue")).filter(visible=True).first.click()
    expect(tab.page.get_by_role("heading", name=re.compile(heading))).to_be_visible()


def test_submitting_an_instrument_job_through_the_wizard(owner_cupcake, lab, job_setup, api_url):
    tab, owner = owner_cupcake, lab["owner"]
    job_title = unique("liver phosphoproteome")
    project_title = unique("liver atlas")
    try:
        tab.open("jobs/submit", "app-job-submission", "Job Title and Project")
        fill(tab.page.locator("#jobTitle"), job_title)
        fill(tab.page.locator("#projectTitle"), project_title)
        tab.page.locator("#projectDescription").fill("Phosphopeptide enrichment of liver biopsies")
        tab.step("job-01-title", "Naming the job and the project it belongs to")
        tab.page.get_by_role("button", name="Create Draft Job").click()
        expect(tab.page.get_by_role("heading", name=re.compile("Lab Group and Staff"))).to_be_visible()

        group_name = job_setup["group"]["name"]
        tab.page.locator("#labGroup").click()
        tab.page.locator("#labGroup").press_sequentially(group_name[-8:])
        tab.page.locator(".list-group-item, .dropdown-item, li", has_text=group_name).filter(visible=True).first.click()
        tab.step("job-02-lab-group", "Choosing the lab group and the staff who will run the job")
        save_and_continue(tab, "Sample Count")

        fill(tab.page.locator("#sampleNumber"), "3")
        tab.step("job-03-samples", "Giving the number of samples")
        save_and_continue(tab, "Select Metadata Template")

        template_name = job_setup["template"]["name"]
        tab.page.locator("#templateSearch").fill(template_name[-8:])
        choice = tab.page.locator(".template-list button", has_text=template_name)
        expect(choice).to_have_count(1)
        choice.click()
        expect(choice).to_have_class(re.compile(r"\bactive\b"))
        tab.step("job-04-template", "Searching for and choosing the metadata template for the samples")
        save_and_continue(tab, "Review & Submit")
        tab.step("job-05-review", "Reviewing the job before submitting it")

        create_table = tab.page.get_by_role("button", name="Create Metadata Table")
        if create_table.count() and create_table.is_visible():
            create_table.click()
            expect(create_table).to_have_count(0)
            tab.step("job-06-ready", "The job's metadata table created, ready to submit")
        tab.page.get_by_role("button", name="Submit Job").filter(visible=True).last.click()
        jobs = []
        for _ in range(20):
            jobs = [job for job in results(owner.get(api_url + "instrument-jobs/", params={"search": job_title, "limit": 10}, timeout=30))
                    if job.get("job_name") == job_title]
            if jobs and jobs[0].get("status") != "draft":
                break
            tab.page.wait_for_timeout(500)
        assert jobs and jobs[0].get("status") == "submitted", f"the job was not submitted: {jobs}"
        tab.step("job-07-submitted", "The job after it was submitted", keep_notifications=True)
        table_title = tab.page.get_by_text(f"{job_title} - Metadata").filter(visible=True).last
        table_title.evaluate("element => element.scrollIntoView({block: 'start'})")
        tab.page.locator("label[for='filterStaff']").filter(visible=True).first.click()
        expect(tab.page.locator("th", has_text="comment[instrument]").filter(visible=True)).to_have_count(1)
        expect(tab.page.locator("th", has_text="characteristics[organism]").filter(visible=True)).to_have_count(0)
        table_title.evaluate("element => element.scrollIntoView({block: 'start'})")
        tab.step("job-08-staff-columns", "The submitted job's metadata table showing only the columns staff fill in")

        tab.open(f"jobs/{jobs[0]['id']}", "app-job-detail", job_title)
        tab.page.get_by_role("button", name=re.compile("Edit Job Details")).first.click()
        dialog = modal(tab)
        expect(dialog.locator("#jobName")).to_have_value(job_title)
        retype(dialog.locator("#method"), f"{LABEL}, {ENZYMES[0]} and {ENZYMES[1]}, {PRECURSOR_TOLERANCE} precursor tolerance")
        retype(dialog.locator("#location"), f"{INSTRUMENT}, room 2.14")
        tab.step("job-14-staff-edit", "The group's staff change a submitted job's details, such as the method and where "
                                      "it runs")
        with tab.page.expect_response(lambda response: "/instrument-jobs/" in response.url
                                      and response.request.method == "PATCH") as saved_job:
            dialog.locator(".modal-footer .btn-primary").last.click()
        assert saved_job.value.ok, f"saving the job failed: {saved_job.value.status} {saved_job.value.text()[:300]}"
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        saved = owner.get(api_url + f"instrument-jobs/{jobs[0]['id']}/", timeout=30).json()
        assert saved.get("location") == f"{INSTRUMENT}, room 2.14", f"the location was not saved: {saved.get('location')}"
    finally:
        for job in results(owner.get(api_url + "instrument-jobs/", params={"search": job_title, "limit": 10}, timeout=30)):
            if job.get("job_name") == job_title:
                owner.delete(api_url + f"instrument-jobs/{job['id']}/", timeout=60)
                if job.get("metadata_table"):
                    owner.delete(api_url + f"metadata-tables/{job['metadata_table']}/", timeout=60)
        for project in results(owner.get(api_url + "projects/", params={"search": project_title, "limit": 10}, timeout=30)):
            if project.get("project_name") == project_title:
                owner.delete(api_url + f"projects/{project['id']}/", timeout=60)

