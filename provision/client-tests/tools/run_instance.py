"""
Run the client tests against an instance on a cupcake-master, signed in as the instance's admin.

    python tools/run_instance.py <master URL> <instance> --credentials <cupcake-k3s-credentials.txt> \
        --node <k3s node address> --work <folder> [--reset-admin] [--label <version>] [tests ...]

With --reset-admin the instance's admin password is reset first; the new password is read once from the instance's
page, so the run needs it unless the password is still waiting to be shown there. The cluster's certificate authority
is saved in <folder>, the screenshots go to <folder>/cupcake-shots, and <instance>.local and <instance>-vanilla.local
are resolved to the node. Without tests, test_gui.py and test_gui_steps.py are run. Other options, such as -s or -k,
are passed to pytest. Writes test data, which the tests delete afterwards; the appliance-only screens are skipped.
"""

import argparse
import html
import os
import re
import time
from pathlib import Path

from master import signed_in, wait_for_tasks

CLIENT_TESTS = Path(__file__).resolve().parent.parent
PASSWORD = re.compile(r'<code class="user-select-all"[^>]*>([^<]+)</code>')


def admin_password(session, base, slug, attempts):
    """The instance's admin password from its page, waiting for a reset to finish."""
    for _ in range(attempts):
        found = PASSWORD.search(session.get(f"{base}/instances/{slug}/", timeout=60).text)
        if found:
            return html.unescape(found.group(1))
        time.sleep(15)
    raise SystemExit("the instance's admin password has already been shown; run again with --reset-admin")


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument("base")
    parser.add_argument("slug")
    parser.add_argument("tests", nargs="*", default=["test_gui.py", "test_gui_steps.py"])
    parser.add_argument("--credentials", required=True)
    parser.add_argument("--node", required=True, help="address the instance's host names resolve to")
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--reset-admin", action="store_true")
    parser.add_argument("--label", default="")
    args, pytest_options = parser.parse_known_args()
    args.work.mkdir(parents=True, exist_ok=True)
    session, headers = signed_in(args.base, args.credentials)
    if args.reset_admin:
        session.post(f"{args.base}/instances/{args.slug}/reset-admin/",
                     headers={**headers, "Referer": f"{args.base}/instances/{args.slug}/"}, timeout=60)
        time.sleep(10)
    wait_for_tasks(session, args.base, args.slug)
    print(time.strftime("%H:%M"), "instance tasks finished", flush=True)
    ca = args.work / "cupcake-k3s-ca.crt"
    ca.write_bytes(session.get(f"{args.base}/trust/cupcake-ca.crt", timeout=60).content)
    password = admin_password(session, args.base, args.slug, 40 if args.reset_admin else 1)
    env = {
        **os.environ,
        "CUPCAKE_HOST": f"{args.slug}.local",
        "CUPCAKE_URL": f"https://{args.slug}.local/",
        "CUPCAKE_VANILLA_URL": f"https://{args.slug}-vanilla.local/",
        "CUPCAKE_RESOLVE": args.node,
        "CUPCAKE_CA_FILE": str(ca),
        "CUPCAKE_APPLIANCE": "0",
        "CUPCAKE_ALLOW_WRITES": "1",
        "CUPCAKE_USERNAME": "admin",
        "CUPCAKE_PASSWORD": password,
        "CUPCAKE_SCREENSHOTS_DIR": str(args.work / "cupcake-shots"),
        "CUPCAKE_SCREENSHOTS_LABEL": args.label,
    }
    venv = env.pop("VIRTUAL_ENV", None)
    if venv:
        env["PATH"] = os.pathsep.join(part for part in env["PATH"].split(os.pathsep) if not part.startswith(venv))
    os.chdir(CLIENT_TESTS)
    print(time.strftime("%H:%M"), "running", " ".join(args.tests), flush=True)
    os.execvpe("poetry", ["poetry", "run", "pytest", "-q", "-p", "no:cacheprovider", "-rfEs", *pytest_options, *args.tests],
               env)


if __name__ == "__main__":
    main()
