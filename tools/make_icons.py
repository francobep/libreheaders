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
# The tile runs from a lighter shade at the top to a darker one at the bottom.
TOP = (24, 176, 155)
BOTTOM = (9, 128, 113)
WHITE = (255, 255, 255)
# The browser stores ask for a 128 px icon with transparent padding around the
# artwork: 96 px wide for a square shape. The smaller sizes fill their canvas.
FULL_WIDTH = 0.88  # how much of the canvas the tile spans when drawn at full size
ARTWORK_WIDTH = {128: 96 / 128}


def draw_tile(size: int) -> tuple[Image.Image, float]:
    """The rounded tile both sibling extensions share, and how much the artwork is shrunk."""
    big = size * SCALE
    shrink = ARTWORK_WIDTH.get(size, FULL_WIDTH) / FULL_WIDTH
    shade = Image.new("RGBA", (big, big))
    lines = ImageDraw.Draw(shade)
    for y in range(big):
        mix = y / (big - 1)
        colour = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * mix) for i in range(3))
        lines.line([(0, y), (big, y)], fill=(*colour, 255))
    low, high = big * (0.5 - 0.44 * shrink), big * (0.5 + 0.44 * shrink)
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((low, low, high, high), radius=big * 0.21 * shrink, fill=255)
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    image.paste(shade, (0, 0), mask)
    return image, shrink


# (top, right edge, opacity) of each line, as fractions of the icon size
LINES = ((0.275, 0.76, 255), (0.4475, 0.60, 225), (0.62, 0.69, 225))


def draw_icon(size: int) -> Image.Image:
    """Three header lines, the first one emphasised, on the tile."""
    image, shrink = draw_tile(size)
    big = image.width
    draw = ImageDraw.Draw(image)

    def at(fraction: float) -> float:
        """A position given as a fraction of the full-size drawing, shrunk towards the centre."""
        return big * (0.5 + (fraction - 0.5) * shrink)

    bar = big * 0.105 * shrink
    for top, right, alpha in LINES:
        draw.rounded_rectangle((at(0.24), at(top), at(right), at(top) + bar), radius=bar / 2, fill=(*WHITE, alpha))
    return image.resize((size, size), Image.LANCZOS)


def main() -> None:
    ICONS.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        draw_icon(size).save(ICONS / f"icon-{size}.png", optimize=True)
        print(f"wrote extension/icons/icon-{size}.png")


if __name__ == "__main__":
    main()
