"""
Give an instance on a cupcake-master the full Cupcake app and a Cupcake Vanilla host named <instance>-vanilla.local,
as the client tests expect, and wait for the update. The module flags are sent for masters older than the single
frontend choice; newer masters ignore them.

    python tools/configure_instance.py <master URL> <instance> --credentials <cupcake-k3s-credentials.txt>
"""

import argparse

from master import signed_in, wait_for_tasks


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument("base")
    parser.add_argument("slug")
    parser.add_argument("--credentials", required=True)
    args = parser.parse_args()
    session, headers = signed_in(args.base, args.credentials)
    config = session.patch(f"{args.base}/api/instances/{args.slug}/config/", json={
        "frontend_variant": "full", "enable_macaron": True, "enable_mint_chocolate": True,
        "enable_salted_caramel": True, "enable_red_velvet": True}, headers=headers, timeout=60)
    print("config", config.status_code, config.text[:200])
    domain = session.post(f"{args.base}/api/domains/", json={"hostname": f"{args.slug}-vanilla.local",
                                                            "instance": args.slug, "frontend": "metadata",
                                                            "access": "local"}, headers=headers, timeout=60)
    print("domain", domain.status_code, domain.text[:200])
    print(wait_for_tasks(session, args.base, args.slug)[:200])


if __name__ == "__main__":
    main()
