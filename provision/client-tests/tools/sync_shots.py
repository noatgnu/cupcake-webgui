"""
Copy a client test run's screenshots into one manual of cupcake-manual and update that manual's manifest.

    python tools/sync_shots.py <run folder> <manual> <pattern> --manual-repo <path to cupcake-manual>

<run folder> holds the run's manifest.json (the CUPCAKE_SCREENSHOTS_DIR or MASTER_SCREENSHOTS_DIR of the run);
<manual> is cupcake, cupcake-vanilla or cupcake-master; <pattern> is a regular expression matched against each
screenshot's file, such as '^(gui|steps)-vanilla/'. Screenshots already in the manual with the same file are replaced.
"""

import argparse
import json
import re
import shutil
from pathlib import Path

MANUALS = ("cupcake", "cupcake-vanilla", "cupcake-master")


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument("run", type=Path)
    parser.add_argument("manual", choices=MANUALS)
    parser.add_argument("pattern")
    parser.add_argument("--manual-repo", type=Path, required=True)
    args = parser.parse_args()
    pattern = re.compile(args.pattern)
    source = json.loads((args.run / "manifest.json").read_text())
    target = args.manual_repo / "screenshots" / args.manual
    manifest = json.loads((target / "manifest.json").read_text())
    chosen = [shot for shot in source["screenshots"] if pattern.search(shot["file"])]
    files = {shot["file"] for shot in chosen}
    manifest["screenshots"] = [shot for shot in manifest["screenshots"] if shot["file"] not in files] + chosen
    for shot in chosen:
        (target / shot["file"]).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(args.run / shot["file"], target / shot["file"])
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{len(chosen)} screenshots copied into {target}")


if __name__ == "__main__":
    main()
