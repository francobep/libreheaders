#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreHeaders authors
"""Regenerates the PNG icons in extension/icons.

The icons are drawn by this script rather than kept as opaque artwork, so
their origin is as checkable as the rest of the project. It is the only tool
here that needs a third-party package (Pillow), and it only runs when the
icon design changes; the generated files are committed.
"""

from pathlib import Path

from PIL import Image, ImageDraw

ICONS = Path(__file__).resolve().parent.parent / "extension" / "icons"
SIZES = (16, 32, 48, 128)
SCALE = 8  # draw large, then downsample for smooth edges
TILE = (15, 157, 138, 255)
# (top, right edge, opacity) of each line, as fractions of the icon size
LINES = ((0.27, 0.76, 255), (0.45, 0.62, 215), (0.63, 0.70, 215))
# The browser stores ask for a 128 px icon with transparent padding around the
# artwork: 96 px wide for a square shape. The smaller sizes fill their canvas.
FULL_WIDTH = 0.88  # how much of the canvas the tile spans when drawn at full size
ARTWORK_WIDTH = {128: 96 / 128}


def draw_icon(size: int) -> Image.Image:
    """A rounded tile with three header lines, the first one emphasised."""
    big = size * SCALE
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    shrink = ARTWORK_WIDTH.get(size, FULL_WIDTH) / FULL_WIDTH

    def at(fraction: float) -> float:
        """A position given as a fraction of the full-size drawing, shrunk towards the centre."""
        return big * (0.5 + (fraction - 0.5) * shrink)

    draw.rounded_rectangle((at(0.06), at(0.06), at(0.94), at(0.94)), radius=big * 0.2 * shrink, fill=TILE)
    bar = big * 0.11 * shrink
    for top, right, alpha in LINES:
        draw.rounded_rectangle(
            (at(0.24), at(top), at(right), at(top) + bar), radius=bar / 2, fill=(255, 255, 255, alpha)
        )
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    ICONS.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        draw_icon(size).save(ICONS / f"icon-{size}.png", optimize=True)
        print(f"wrote extension/icons/icon-{size}.png")


if __name__ == "__main__":
    main()
