"""
A contact sheet of screenshots, three to a row, for checking a run's steps at a glance.

    python tools/contact.py <folder> <sheet.png> <name> [<name> ...]

Each <name> is a screenshot in <folder> without its .png extension.
"""

import sys
from pathlib import Path

from PIL import Image

WIDTH, HEIGHT, COLUMNS = 560, 360, 3


def main():
    folder, out, names = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
    rows = (len(names) + COLUMNS - 1) // COLUMNS
    sheet = Image.new("RGB", (COLUMNS * (WIDTH + 8), rows * (HEIGHT + 8)), "white")
    for index, name in enumerate(names):
        image = Image.open(folder / f"{name}.png").convert("RGB")
        image = image.resize((WIDTH, int(image.height * WIDTH / image.width))).crop((0, 0, WIDTH, HEIGHT))
        sheet.paste(image, ((index % COLUMNS) * (WIDTH + 8), (index // COLUMNS) * (HEIGHT + 8)))
    sheet.save(out)


if __name__ == "__main__":
    main()
