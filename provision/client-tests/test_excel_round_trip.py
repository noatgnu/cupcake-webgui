"""
Exporting a metadata table as an Excel workbook and importing an edited one, checked with openpyxl.

The table is filled from the example SDRF file, and the owner keeps favourite organisms, which the workbook offers in
its dropdowns. Needs CUPCAKE_ALLOW_WRITES=1.
"""

import io

import pytest
from async_files import exported, import_excel
from example_sdrf import ROWS
from openpyxl import load_workbook
from support import created, lab, results, unique  # noqa: F401
from test_gui_steps_tables import columns_named, study_table  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]

FAVOURITES = {"personal": ("human", "homo sapiens", "[*]"), "lab group": ("mouse", "mus musculus", "[**]"),
              "global": ("rat", "rattus norvegicus", "[***]")}


@pytest.fixture
def favourite_organisms(lab, api, api_url):
    """
    Favourite organisms at each level, each shown by a name other than its value: the owner's own, one for a lab group
    the owner belongs to, and a global one. Returns the lab group and the favourites; all are deleted afterwards.
    """
    owner = lab["owner"]
    group = created(owner.post(api_url + "lab-groups/", json={"name": unique("Proteomics core")}, timeout=30),
                    "lab group")
    scope = {"personal": {"user": owner.user["id"]}, "lab group": {"lab_group": group["id"]}, "global": {"is_global": True}}
    made = {}
    for level, (display, value, _) in FAVOURITES.items():
        maker = api if level == "global" else owner
        made[level] = created(maker.post(api_url + "favourite-options/", json={
            "name": "organism", "type": "characteristics[organism]", "value": value, "display_value": display,
            **scope[level]}, timeout=30), "favourite")
    yield group, made
    for level, favourite in made.items():
        (api if level == "global" else owner).delete(api_url + f"favourite-options/{favourite['id']}/", timeout=30)
    owner.delete(api_url + f"lab-groups/{group['id']}/", timeout=30)


def marked(favourite, level):
    """How the workbook shows a favourite in its dropdown: its id, its display name and its level's mark."""
    display, _, mark = FAVOURITES[level]
    return f"[{favourite['id']}] {display}{mark}"


def headers_of(sheet):
    return [cell.value for cell in sheet[1]]


def dropdown_for(sheet, column_letter):
    """
    The choices of the list dropdown covering the column's first data cell, or None: read from the range on another
    sheet the dropdown refers to, or from the dropdown's own list.
    """
    for validation in sheet.data_validations.dataValidation:
        if validation.type == "list" and any(str(ref).startswith(f"{column_letter}2") for ref in validation.sqref.ranges):
            if "!" in validation.formula1:
                source, cells = validation.formula1.split("!")
                return [row[0].value for row in sheet.parent[source.strip("'")][cells.replace("$", "")]]
            return [choice.strip() for choice in validation.formula1.strip('"').split(",")]
    return None


def column_letter(sheet, header):
    return sheet.cell(row=1, column=headers_of(sheet).index(header) + 1).column_letter


def test_the_workbook_holds_the_samples_and_offers_favourites_at_every_level(lab, api_url, study_table,
                                                                           favourite_organisms):
    group, favourites = favourite_organisms
    workbook = load_workbook(io.BytesIO(exported(lab["owner"], api_url, study_table, "excel", [group["id"]])))
    assert {"main", "hidden", "id_metadata_column_map", "options"} <= set(workbook.sheetnames), workbook.sheetnames
    assert workbook["options"].sheet_state == "veryHidden", workbook["options"].sheet_state
    main = workbook["main"]
    visible = [column["name"] for column in study_table["columns"] if not column["hidden"]]
    assert set(visible) <= set(headers_of(main)), headers_of(main)
    samples = [row[0] for row in main.iter_rows(min_row=2, values_only=True)]
    assert samples[:len(ROWS)] == [row[0] for row in ROWS], samples
    assert not samples[len(ROWS)] or samples[len(ROWS)].startswith("Note"), samples[len(ROWS):]
    organism = dropdown_for(main, column_letter(main, "characteristics[organism]"))
    assert organism, "the organism column has no dropdown"
    for level, favourite in favourites.items():
        assert marked(favourite, level) in organism, (level, organism)


def test_favourites_chosen_by_their_display_name_are_imported_as_their_values(lab, api_url, study_table,
                                                                              favourite_organisms):
    owner = lab["owner"]
    group, favourites = favourite_organisms
    workbook = load_workbook(io.BytesIO(exported(owner, api_url, study_table, "excel", [group["id"]])))
    main = workbook["main"]
    column = column_letter(main, "characteristics[organism]")
    chosen = {3: "lab group", 4: "global", 5: "personal"}
    for sample, level in chosen.items():
        main[f"{column}{sample + 1}"] = marked(favourites[level], level)
    edited = io.BytesIO()
    workbook.save(edited)

    task = import_excel(owner, api_url, study_table["id"], edited.getvalue())
    assert task["status"] == "SUCCESS", f"the import failed: {task.get('error_message')}"
    organism = columns_named(owner.get(api_url + f"metadata-tables/{study_table['id']}/", timeout=30).json(),
                             "characteristics[organism]")[0]
    per_sample = {}
    for item in organism["modifiers"]:
        for part in str(item["samples"]).split(","):
            start, _, end = part.strip().partition("-")
            for index in range(int(start), int(end or start) + 1):
                per_sample[index] = item["value"]
    for sample, level in chosen.items():
        _, value, _ = FAVOURITES[level]
        assert per_sample.get(sample, organism["value"]) == value, (sample, level, per_sample, organism["value"])
    stored = {organism["value"], *per_sample.values()}
    assert not stored & {"human", "mouse", "rat"}, f"a display name was stored instead of a value: {stored}"

