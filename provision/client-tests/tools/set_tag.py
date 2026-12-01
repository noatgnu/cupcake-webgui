"""
Deploy an image tag, for both the backend and the frontend, to an instance on a cupcake-master and wait for the update.

    python tools/set_tag.py <master URL> <instance> <tag> --credentials <cupcake-k3s-credentials.txt>
"""

import argparse
import time

from master import signed_in, wait_for_tasks


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument("base")
    parser.add_argument("slug")
    parser.add_argument("tag")
    parser.add_argument("--credentials", required=True)
    args = parser.parse_args()
    session, headers = signed_in(args.base, args.credentials)
    response = session.patch(f"{args.base}/api/instances/{args.slug}/image-tag/",
                             json={"image_tag": args.tag, "frontend_image_tag": args.tag}, headers=headers, timeout=60)
    print(time.strftime("%H:%M"), response.status_code, response.text[:160], flush=True)
    if response.status_code != 200:
        raise SystemExit("the instance was not updated; it must be active")
    time.sleep(15)
    print(time.strftime("%H:%M"), wait_for_tasks(session, args.base, args.slug)[:200], flush=True)


if __name__ == "__main__":
    main()
