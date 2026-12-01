"""Signing in to a cupcake-master and waiting for an instance's tasks, for the tools that drive one."""

import re
import time
from pathlib import Path

import requests


def credentials_from_file(path):
    """The cupcake-master email and password in a k3s node's cupcake-k3s-credentials.txt."""
    lines = Path(path).read_text().splitlines()
    start = next(index for index, line in enumerate(lines) if line.startswith("cupcake-master:"))
    fields = {}
    for line in lines[start + 1:]:
        if ":" not in line or not line.startswith("  "):
            break
        key, value = line.strip().split(":", 1)
        fields[key] = value.strip()
    return fields["email"], fields["password"]


def signed_in(base, credentials_file):
    """A session signed in to the cupcake-master at base, and the headers its form and API requests need."""
    email, password = credentials_from_file(credentials_file)
    session = requests.Session()
    session.verify = False
    page = session.get(f"{base}/accounts/login/", timeout=60).text
    token = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', page).group(1)
    session.post(f"{base}/accounts/login/", data={"login": email, "password": password, "csrfmiddlewaretoken": token},
                 headers={"Referer": f"{base}/accounts/login/"}, timeout=60)
    return session, {"X-CSRFToken": session.cookies.get("csrftoken"), "Referer": f"{base}/"}


def wait_for_tasks(session, base, slug):
    """Wait until none of the instance's tasks is queued or running; return the task list's text."""
    while True:
        page = session.get(f"{base}/instances/{slug}/partials/tasks/", timeout=60).text
        rows = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", page))
        if not re.search(r"(Running|Queued) ", rows):
            return rows
        time.sleep(30)
