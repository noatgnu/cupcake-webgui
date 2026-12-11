"""Helpers and the shared lab-work setup used by the tests that act as several real users."""

import uuid

import pytest

REFUSED = (403, 404)


def unique(label):
    """A name that cannot clash with data already on the appliance."""
    return f"client test {label} {uuid.uuid4().hex[:8]}"


def created(response, what):
    """The JSON body of a successful create, or a failure that says what could not be created."""
    assert response.status_code in (200, 201), f"creating {what} failed: {response.status_code} {response.text[:300]}"
    return response.json()


def refused(response, what):
    """Assert the appliance refused the request, by denying it or by not revealing the object."""
    assert response.status_code in REFUSED, f"{what} should be refused, got {response.status_code}"


def results(response):
    """The rows of a paginated or plain list response."""
    body = response.json()
    return body["results"] if isinstance(body, dict) and "results" in body else body


RAB10_PROTOCOL = "Expression and purification of Rab10 (1-181)"
RAB10_SECTION = "Overnight culture"
RAB10_STEP = "Transfer the selected colony into 300 mL LB broth medium."
RAB10_SESSION = "Rab10 Overnight Culture"


@pytest.fixture(scope="module")
def lab(api, api_url, make_user, cleanup):
    """A protocol with one timed step, used in a session shared by its owner with an editor and a viewer."""
    owner, editor, viewer, outsider = (make_user(role) for role in ("owner", "editor", "viewer", "outsider"))

    protocol = created(owner.post(api_url + "protocols/", json={"protocol_title": unique(RAB10_PROTOCOL)}, timeout=30), "protocol")
    cleanup(f"protocols/{protocol['id']}/")
    section = created(
        owner.post(
            api_url + "sections/",
            json={"protocol": protocol["id"], "section_description": RAB10_SECTION, "section_duration": 600},
            timeout=30,
        ),
        "section",
    )
    step = created(
        owner.post(
            api_url + "steps/",
            json={
                "protocol": protocol["id"],
                "step_section": section["id"],
                "step_description": RAB10_STEP,
                "step_duration": 600,
            },
            timeout=30,
        ),
        "step",
    )
    session = created(
        owner.post(api_url + "sessions/", json={"name": unique(RAB10_SESSION), "protocols": [protocol["id"]]}, timeout=30),
        "session",
    )
    cleanup(f"sessions/{session['id']}/")
    shared = owner.patch(
        api_url + f"sessions/{session['id']}/",
        json={"editors": [editor.user["id"]], "viewers": [viewer.user["id"]]},
        timeout=30,
    )
    assert shared.status_code == 200, f"sharing the session failed: {shared.status_code} {shared.text[:300]}"
    session = shared.json()

    return {
        "owner": owner,
        "editor": editor,
        "viewer": viewer,
        "outsider": outsider,
        "protocol": protocol,
        "step": step,
        "session": session,
    }


def ws_url(cupcake_url, path, token):
    return cupcake_url.replace("http", "ws", 1) + f"ws/{path}?token={token}"


def share_a_lab_group(owner, colleague, api_url, name="Shared lab"):
    """A lab group the owner creates and the colleague joins by accepting its invitation."""
    group = created(owner.post(api_url + "lab-groups/", json={"name": unique(name)}, timeout=30), "lab group")
    owner.post(api_url + f"lab-groups/{group['id']}/invite_user/", json={"invited_email": colleague.user["email"]},
               timeout=30)
    invitation = next(item for item in results(owner.get(api_url + "lab-group-invitations/",
                                                         params={"lab_group": group["id"], "limit": 10}, timeout=30))
                      if item.get("lab_group") == group["id"])
    colleague.post(api_url + f"lab-group-invitations/{invitation['id']}/accept_invitation/", timeout=30)
    return group
