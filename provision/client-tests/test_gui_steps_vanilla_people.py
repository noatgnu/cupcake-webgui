"""
People and administration in Cupcake Vanilla, step by step in a browser: lab groups, profile, device tokens, user
accounts and site settings.

With CUPCAKE_SCREENSHOTS_DIR set, every step is saved under steps-vanilla/. Everything created is deleted and the site
settings are put back afterwards. Needs CUPCAKE_ALLOW_WRITES=1 and Chromium for Playwright.
"""

import re
import secrets

import pytest
from browser_support import Screen
from playwright.sync_api import expect
from steps_support import admin_vanilla, browser, confirm_with, fill, modal, owner_vanilla, retype  # noqa: F401
from support import lab, results, unique  # noqa: F401

pytestmark = [pytest.mark.login, pytest.mark.writes]


def delete_groups_named(api, api_url, name):
    for group in results(api.get(api_url + "lab-groups/", params={"search": name, "limit": 10}, timeout=30)):
        if group.get("name") == name:
            api.delete(api_url + f"lab-groups/{group['id']}/", timeout=60)


def create_group(tab, name, description):
    tab.open("lab-groups", "ccc-lab-groups, app-lab-groups")
    tab.page.get_by_role("button", name=re.compile("Create")).first.click()
    fill(tab.page.locator("#groupName"), name)
    tab.page.locator("#groupDescription").fill(description)
    return tab.page.locator("form").get_by_role("button", name=re.compile("Create Group"))


def open_members(tab, name):
    tab.page.locator("#groupSearch").fill(name)
    row = tab.page.locator("tr", has_text=name)
    expect(row).to_have_count(1)
    row.locator("button[title='View members']").click()
    expect(tab.page.locator("#groupMembersModalTitle")).to_be_visible()


def test_staff_creating_a_lab_group_and_adding_a_member(admin_vanilla, lab, api, api_url):
    tab, colleague = admin_vanilla, lab["editor"]
    name = unique("Proteomics core")
    try:
        submit = create_group(tab, name, "Mass spectrometry for the institute")
        tab.step("vanilla-group-01-new", "Creating a lab group: its name and description")
        submit.click()
        open_members(tab, name)
        tab.step("vanilla-group-02-members", "A lab group's members, with Add Member for staff")
        tab.page.get_by_role("button", name=re.compile("Add Member")).first.click()
        tab.page.locator("#memberSearch").fill(colleague.user["username"])
        choice = tab.page.locator("label.list-group-item", has_text=colleague.user["username"])
        expect(choice).to_have_count(1)
        choice.locator("input[type='radio']").check()
        tab.step("vanilla-group-03-add", "Staff find a user and add them to the group directly, without an invitation")
        tab.page.locator(".card-body").get_by_role("button", name=re.compile("Add Member")).click()
        expect(tab.page.get_by_text(re.compile(r"Current Members \(2\)"))).to_be_visible()
        tab.step("vanilla-group-04-added", "The new member in the group", keep_notifications=True)
        groups = [group for group in results(api.get(api_url + "lab-groups/", params={"search": name, "limit": 10},
                                                     timeout=30)) if group.get("name") == name]
        members = results(api.get(api_url + f"lab-groups/{groups[0]['id']}/members/", params={"limit": 10}, timeout=30))
        assert any(member.get("username") == colleague.user["username"] for member in members), members
    finally:
        delete_groups_named(api, api_url, name)


def test_inviting_a_colleague_who_accepts(owner_vanilla, lab, api, browser, vanilla_url, screenshots, api_url):  # noqa: F811
    tab, colleague = owner_vanilla, lab["editor"]
    name = unique("Imaging core")
    invitee = Screen(browser, vanilla_url, "steps-vanilla", screenshots, colleague.access_token, colleague.refresh_token)
    try:
        create_group(tab, name, "Light microscopy").click()
        open_members(tab, name)
        tab.page.get_by_role("button", name=re.compile("Invite")).first.click()
        fill(tab.page.locator("#inviteEmail"), colleague.user["email"])
        tab.page.locator("#inviteMessage").fill("Join us for the HEp-3 imaging runs")
        tab.step("vanilla-group-05-invite", "Inviting a colleague by email address; staff add members directly")
        tab.page.get_by_role("button", name=re.compile("Send Invite")).click()
        expect(tab.page.get_by_text(re.compile(r"Pending Invitations \(1\)"))).to_be_visible()

        invitee.open("lab-groups", "ccc-lab-groups, app-lab-groups", name)
        invitee.step("vanilla-group-06-invited", "The invitation, as the invited colleague sees it")
        invitee.page.locator(".list-group-item", has_text=name).get_by_role("button", name=re.compile("Accept")).click()
        expect(invitee.page.locator(".list-group-item", has_text=name).get_by_role("button", name=re.compile("Accept"))
               ).to_have_count(0)
        groups = [group for group in results(api.get(api_url + "lab-groups/", params={"search": name, "limit": 10},
                                                     timeout=30)) if group.get("name") == name]
        members = results(api.get(api_url + f"lab-groups/{groups[0]['id']}/members/", params={"limit": 10}, timeout=30))
        assert any(member.get("username") == colleague.user["username"] for member in members), members
    finally:
        invitee.close()
        delete_groups_named(api, api_url, name)


def test_changing_your_profile(owner_vanilla, lab, api_url):
    tab, owner = owner_vanilla, lab["owner"]
    tab.open("users/profile", "ccc-user-profile, app-user-profile")
    retype(tab.page.locator("#firstName"), "Rosalind")
    retype(tab.page.locator("#lastName"), "Franklin")
    password = tab.page.locator("input[placeholder='Enter your current password to confirm changes']")
    if password.count():
        password.first.fill(owner.password)
    tab.step("vanilla-profile-01-name", "Changing your name; email, password and appearance have their own tabs")
    tab.page.locator("form").get_by_role("button", name=re.compile("Save|Update")).first.click()
    expect(tab.page.locator(".alert-success").first).to_be_visible()
    expect(tab.page.get_by_text("Current password is required")).to_have_count(0)
    tab.step("vanilla-profile-02-saved", "The change saved")
    me = owner.get(api_url + "auth/profile/", timeout=30).json()
    assert me["user"]["first_name"] == "Rosalind" and me["user"]["last_name"] == "Franklin", me


def test_creating_rotating_and_deleting_a_device_token(owner_vanilla):
    tab = owner_vanilla
    label = unique("Lab display badge")
    tab.open("user/devices", "app-user-devices-page")
    tab.page.get_by_role("button", name=re.compile("New|Create|Add")).first.click()
    dialog = modal(tab)
    fill(dialog.locator("input[placeholder='e.g. Lab display badge']"), label)
    tab.step("vanilla-device-01-new", "Naming a device token for an instrument or display")
    dialog.get_by_role("button", name="Create", exact=True).click()
    expect(dialog.locator("code[data-secret]")).to_be_visible()
    tab.step("vanilla-device-02-created", "The new token, shown once: copy it into the device now")
    dialog.get_by_role("button", name="Done").click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    row = tab.page.locator("tr", has_text=label).first
    expect(row).to_be_visible()
    confirm_with(tab, row.locator("button[title='Rotate token']"), "vanilla-device-03-rotate",
                 "Rotating a token replaces it; the device needs the new one")
    rotated = tab.page.locator("ngb-modal-window").last
    expect(rotated.locator("code[data-secret]")).to_be_visible()
    rotated.get_by_role("button", name="Done").click()
    expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
    confirm_with(tab, row.locator("button[title='Delete']"), "vanilla-device-04-delete",
                 "Deleting a token asks for confirmation; devices using it stop working")
    expect(tab.page.locator("tr", has_text=label)).to_have_count(0)


def test_staff_creating_a_user_account(admin_vanilla, api, api_url):
    tab = admin_vanilla
    username = f"ct-vanillamade-{secrets.token_hex(4)}"
    password = f"{secrets.token_urlsafe(12)}Aa1!"
    try:
        tab.open("admin/users", "ccc-user-management, app-user-management")
        tab.page.get_by_role("button", name=re.compile("Create User|Add User|New User")).first.click()
        expect(tab.page.locator("#createUsername")).to_have_class(re.compile(r"\bng-untouched\b"))
        fill(tab.page.locator("#createUsername"), username)
        fill(tab.page.locator("#createEmail"), f"{username}@example.org")
        fill(tab.page.locator("#createFirstName"), "Marie")
        fill(tab.page.locator("#createLastName"), "Curie")
        fill(tab.page.locator("#createPassword"), password)
        fill(tab.page.locator("#createPasswordConfirm"), password)
        tab.step("vanilla-user-01-new", "Creating an account: name, email address, password and roles")
        expect(tab.page.locator("#createIsActive")).to_be_checked()
        tab.page.locator("ngb-modal-window .modal-footer .btn-primary").last.click()
        expect(tab.page.locator("ngb-modal-window")).to_have_count(0)
        tab.page.locator("#search").fill(username)
        expect(tab.page.get_by_text(username).first).to_be_visible()
        tab.step("vanilla-user-02-listed", "The account in the list, with its status and actions")
        made = [user for user in results(api.get(api_url + "users/", params={"search": username, "limit": 10},
                                                 timeout=30)) if user.get("username") == username]
        assert made and made[0].get("is_active") and not made[0].get("is_staff"), f"the account was not created: {made}"
    finally:
        for user in results(api.get(api_url + "users/", params={"search": username, "limit": 10}, timeout=30)):
            if user.get("username") == username:
                api.delete(api_url + f"users/{user['id']}/", timeout=60)


def test_changing_site_settings(admin_vanilla, api, api_url):
    tab = admin_vanilla
    config = api.get(api_url + "site-config/current/", timeout=30).json()
    try:
        tab.open("admin/site-config", "ccc-site-config, app-site-config")
        tab.step("vanilla-site-01-settings", "Site settings: the name, logo, colour, sign-in and transcription model")
        retype(tab.page.locator("#site_name"), "HEp-3 Metadata")
        tab.step("vanilla-site-02-changed", "Changing the site's name")
        tab.page.locator("button[type='submit'][form='configForm']").click()
        expect(tab.page.get_by_text("Site configuration updated successfully!")).to_be_visible()
        saved = api.get(api_url + "site-config/current/", timeout=30).json()
        assert saved.get("site_name") == "HEp-3 Metadata", f"the setting was not saved: {saved.get('site_name')}"
    finally:
        api.put(api_url + "site-config/update_config/", json={"site_name": config.get("site_name")}, timeout=30)
