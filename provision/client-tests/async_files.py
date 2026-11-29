"""Exporting and importing metadata tables through the background tasks the apps use."""

import time
from urllib.parse import urlsplit


def wait_for_task(user, api_url, task_id, attempts=180):
    """The task once it has finished, successfully or not."""
    task = {}
    for _ in range(attempts):
        task = user.get(api_url + f"async-tasks/{task_id}/", timeout=30).json()
        if task.get("status") in ("SUCCESS", "FAILURE"):
            return task
        time.sleep(1)
    raise AssertionError(f"the task did not finish: {task}")


def task_file(user, api_url, task_id):
    """The file a finished task produced, fetched through the API's own address."""
    link = urlsplit(user.get(api_url + f"async-tasks/{task_id}/download_url/", timeout=30).json()["download_url"])
    downloaded = user.get(api_url.split("/api/v1/")[0] + link.path + "?" + link.query, timeout=60)
    assert downloaded.status_code == 200, f"downloading the file failed: {downloaded.status_code}"
    return downloaded.content


def exported(user, api_url, table, kind, lab_group_ids=None):
    """The table exported as "sdrf" or "excel", with its pools, offering the given lab groups' favourites."""
    path = "async-export/sdrf_file/" if kind == "sdrf" else "async-export/excel_template/"
    queued = user.post(api_url + path, json={
        "metadata_table_id": table["id"], "metadata_column_ids": [column["id"] for column in table["columns"]],
        "sample_number": table["sample_count"], "include_pools": True, "export_format": kind,
        **({"lab_group_ids": lab_group_ids} if lab_group_ids is not None else {})}, timeout=30)
    assert queued.status_code in (200, 201, 202), f"queuing the export failed: {queued.status_code} {queued.text[:200]}"
    task = wait_for_task(user, api_url, queued.json()["task_id"])
    assert task["status"] == "SUCCESS", f"the export failed: {task}"
    return task_file(user, api_url, task["id"])


def exported_sdrf(user, api_url, table):
    """The table's SDRF file from the background export the app uses, with its pools."""
    return exported(user, api_url, table, "sdrf").decode("utf-8")


def import_excel(user, api_url, table_id, content, filename="metadata.xlsx"):
    """Import an Excel file into the table through the background import, returning the finished task."""
    queued = user.post(api_url + "async-import/excel_file/", data={"metadata_table_id": table_id},
                       files={"file": (filename, content,
                                       "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
                       timeout=60)
    assert queued.status_code in (200, 201, 202), f"queuing the import failed: {queued.status_code} {queued.text[:300]}"
    return wait_for_task(user, api_url, queued.json()["task_id"])
