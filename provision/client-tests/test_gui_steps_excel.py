"""
Editing a metadata table in a spreadsheet editor, step by step: exporting it from Cupcake Vanilla as an Excel workbook,
changing it in Collabora Online (picking a value from a cell's dropdown and typing another), and importing it back.

Needs the office containers from office-compose.yml (Collabora Online and a WOPI host for its files) on this machine;
without them the test is skipped. With CUPCAKE_SCREENSHOTS_DIR set, every step is saved under steps-vanilla/. Needs
CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import io
import re
import time

import pytest
import requests
from async_files import wait_for_task
from browser_support import Screen
from openpyxl import load_workbook
from playwright.sync_api import expect
from steps_support import browser, owner_vanilla  # noqa: F401
from support import lab  # noqa: F401
from test_excel_round_trip import column_letter, favourite_organisms, marked  # noqa: F401
from test_gui_steps_tables import columns_named, study_table  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]

OFFICE_URL = "http://localhost:8765/"
WORKBOOK = "hep3-metadata.xlsx"


@pytest.fixture
def office(browser, screenshots):  # noqa: F811
    """A tab on the WOPI host that opens files in Collabora Online; skipped when the containers are not running."""
    try:
        requests.get(OFFICE_URL + "files/none", timeout=5)
    except requests.RequestException:
        pytest.skip("the office containers are not running (docker compose -f office-compose.yml up -d)")
    tab = Screen(browser, OFFICE_URL, "steps-vanilla", screenshots)
    yield tab
    tab.close()


def saved_workbook():
    return load_workbook(io.BytesIO(requests.get(OFFICE_URL + f"files/{WORKBOOK}", timeout=30).content))


def go_to_cell(editor, cell):
    """Select a cell through the editor's Name Box."""
    box = editor.get_by_role("combobox", name="Name Box")
    box.click()
    box.fill(cell)
    box.press("Enter")
    expect(box).to_have_value(cell)


def test_editing_a_table_in_a_spreadsheet_and_importing_it(owner_vanilla, office, study_table, favourite_organisms,
                                                           lab, api_url):
    tab, owner = owner_vanilla, lab["owner"]
    group, favourites = favourite_organisms
    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    tab.page.get_by_role("button", name=re.compile("Export")).first.click()
    tab.page.get_by_text("Export as Excel").filter(visible=True).click()
    options = tab.page.locator("ngb-modal-window").last
    expect(options).to_be_visible()
    options.locator("#labGroups_selected").check()
    options.locator("label", has_text=group["name"]).locator("xpath=..").locator("input[type='checkbox']").check()
    tab.step("excel-01-options", "Exporting the table as an Excel workbook, with the favourites of a chosen lab group "
                                 "as well as your own and the site's")
    with tab.page.expect_download(timeout=180000) as download:
        options.locator(".modal-footer .btn-primary").last.click()
    with open(download.value.path(), "rb") as handle:
        exported = handle.read()
    workbook = load_workbook(io.BytesIO(exported))
    main = workbook["main"]
    organism = column_letter(main, "characteristics[organism]")
    age = column_letter(main, "characteristics[age]")
    assert requests.put(OFFICE_URL + f"files/{WORKBOOK}", data=exported, timeout=30).status_code == 201

    office.page.goto(OFFICE_URL + f"editor/{WORKBOOK}")
    editor = office.page.frame_locator("#office")
    editor.get_by_role("button", name="Skip").click(timeout=90000)
    go_to_cell(editor, "A1")
    office.step("excel-02-opened", "The workbook in a spreadsheet editor: one row per sample, one column per field",
                busy_ok=True)

    choices = editor.locator(".autofilter.ui-treeview-cell-text-content")
    chosen = {4: marked(favourites["lab group"], "lab group"), 5: marked(favourites["global"], "global"),
              6: marked(favourites["personal"], "personal")}
    for row, choice in chosen.items():
        go_to_cell(editor, f"{organism}{row}")
        office.page.keyboard.press("Alt+ArrowDown")
        expect(choices.filter(has_text=choice)).to_have_count(1)
        if row == 4:
            office.step("excel-03-dropdown", "A cell's dropdown: favourites shown by their names, yours [*], your lab "
                                             "group's [**] and the site's [***]", busy_ok=True)
        choices.filter(has_text=choice).click()
        office.page.wait_for_timeout(800)
    office.step("excel-04-chosen", "Samples 3, 4 and 5 given a lab group's, the site's and your own favourite",
                busy_ok=True)

    go_to_cell(editor, f"{age}2")
    office.page.keyboard.type("63Y")
    office.page.keyboard.press("Enter")
    office.step("excel-05-typed", "Typing a value into a cell without a dropdown, such as sample 1's age",
                busy_ok=True)
    office.page.keyboard.press("Control+s")
    for _ in range(60):
        sheet = saved_workbook()["main"]
        if all(str(sheet[f"{organism}{row}"].value) == choice for row, choice in chosen.items()) and \
                str(sheet[f"{age}2"].value) == "63Y":
            break
        time.sleep(1)
    else:
        raise AssertionError("the edited workbook was not saved")
    edited = requests.get(OFFICE_URL + f"files/{WORKBOOK}", timeout=30).content

    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    tab.page.get_by_role("button", name=re.compile("Import")).first.click()
    expect(tab.page.get_by_text("Import Excel Template").filter(visible=True)).to_be_visible()
    tab.step("excel-06-import-menu", "Importing the edited workbook with Import Excel Template")
    tab.page.keyboard.press("Escape")
    tasks_before = {task["id"] for task in owner.get(api_url + "async-tasks/", params={"limit": 10}, timeout=30)
                    .json()["results"]}
    tab.page.locator("input[type='file'][accept='.xlsx,.xls']").set_input_files(
        {"name": WORKBOOK, "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
         "buffer": edited})
    question = tab.page.locator("ngb-modal-window").last
    expect(question.get_by_text(re.compile("Import Excel data", re.I))).to_be_visible()
    tab.step("excel-07-confirm", "Confirming the import into the table")
    question.locator(".modal-footer button").last.click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    task = None
    for _ in range(60):
        new = [item for item in owner.get(api_url + "async-tasks/", params={"limit": 10}, timeout=30).json()["results"]
               if item["id"] not in tasks_before]
        if new:
            task = wait_for_task(owner, api_url, new[0]["id"])
            break
        time.sleep(1)
    assert task and task["status"] == "SUCCESS", f"the import failed: {task}"

    tab.open(f"metadata-tables/{study_table['id']}", "ccv-metadata-table-details", study_table["name"])
    expect(tab.page.get_by_text("rattus norvegicus").first).to_be_visible()
    tab.step("excel-08-imported", "The table with the values changed in the spreadsheet: each favourite stored as its "
                                  "value, such as mus musculus for mouse")
    saved = owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json()
    organisms = columns_named(saved, "characteristics[organism]")[0]
    ages = columns_named(saved, "characteristics[age]")[0]
    for name in ("mus musculus", "rattus norvegicus"):
        assert name in str(organisms["modifiers"]), organisms
    assert not {"human", "mouse", "rat"} & {item["value"] for item in organisms["modifiers"]}, organisms
    assert "63Y" in str(ages["modifiers"]) or ages["value"] == "63Y", ages
