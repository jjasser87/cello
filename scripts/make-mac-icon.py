#!/usr/bin/env python3
"""Build the macOS squircle app icon from the square Cello master.

macOS Dock / Finder expect a 1024 canvas with an 824×824 continuous-corner
body and transparent margins. A full-bleed opaque square shows as a hard
tile next to other Mac apps.

Usage (from repo root, needs Pillow):
  python3 scripts/make-mac-icon.py
"""

from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "build" / "icon.png"
PNG_OUT = ROOT / "build" / "icon-mac.png"
ICNS_OUT = ROOT / "build" / "icon.icns"

CANVAS = 1024
# Apple macOS icon grid: 824 body centered with 100 px padding.
BODY = 824
INSET = (CANVAS - BODY) // 2
# 4× mask, then downscale, for antialiased corners.
MASK_SCALE = 4

# Continuous-corner squircle approximating Apple's macOS production template
# (straight sides + 60% corner smoothing). Coordinates are on the 1024 canvas.
SQUIRCLE_PATH = [
    ("M", 512.0, 100.0),
    ("C", 640.4, 100.0, 704.6, 100.0, 763.8, 124.6),
    ("C", 823.0, 149.2, 874.8, 201.0, 899.4, 260.2),
    ("C", 924.0, 319.4, 924.0, 383.6, 924.0, 512.0),
    ("C", 924.0, 640.4, 924.0, 704.6, 899.4, 763.8),
    ("C", 874.8, 823.0, 823.0, 874.8, 763.8, 899.4),
    ("C", 704.6, 924.0, 640.4, 924.0, 512.0, 924.0),
    ("C", 383.6, 924.0, 319.4, 924.0, 260.2, 899.4),
    ("C", 201.0, 874.8, 149.2, 823.0, 124.6, 763.8),
    ("C", 100.0, 704.6, 100.0, 640.4, 100.0, 512.0),
    ("C", 100.0, 383.6, 100.0, 319.4, 124.6, 260.2),
    ("C", 149.2, 201.0, 201.0, 149.2, 260.2, 124.6),
    ("C", 319.4, 100.0, 383.6, 100.0, 512.0, 100.0),
]

# PNG-backed ICNS types used by modern macOS (size is pixels on a side).
ICNS_PNG_TYPES = (
    (b"icp4", 16),
    (b"icp5", 32),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic07", 128),
    (b"ic13", 256),
    (b"ic08", 256),
    (b"ic14", 512),
    (b"ic09", 512),
    (b"ic10", 1024),
)


def cubic(p0, p1, p2, p3, steps: int = 24):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def squircle_polygon(scale: float):
    points = []
    cursor = (0.0, 0.0)
    for cmd in SQUIRCLE_PATH:
        if cmd[0] == "M":
            cursor = (cmd[1] * scale, cmd[2] * scale)
            points.append(cursor)
        elif cmd[0] == "C":
            p1 = (cmd[1] * scale, cmd[2] * scale)
            p2 = (cmd[3] * scale, cmd[4] * scale)
            p3 = (cmd[5] * scale, cmd[6] * scale)
            sampled = cubic(cursor, p1, p2, p3)
            points.extend(sampled[1:])
            cursor = p3
    return points


def macos_mask() -> Image.Image:
    hi = CANVAS * MASK_SCALE
    mask = Image.new("L", (hi, hi), 0)
    ImageDraw.Draw(mask).polygon(squircle_polygon(MASK_SCALE), fill=255)
    return mask.resize((CANVAS, CANVAS), Image.Resampling.LANCZOS)


def build_mac_png() -> Image.Image:
    source = Image.open(SOURCE).convert("RGBA")
    if source.size != (CANVAS, CANVAS):
        source = source.resize((CANVAS, CANVAS), Image.Resampling.LANCZOS)
    body = source.resize((BODY, BODY), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    canvas.paste(body, (INSET, INSET))
    canvas.putalpha(macos_mask())
    return canvas


def png_bytes(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def write_icns(master: Image.Image, dest: Path) -> None:
    chunks = []
    for ostype, size in ICNS_PNG_TYPES:
        frame = master if size == CANVAS else master.resize((size, size), Image.Resampling.LANCZOS)
        payload = png_bytes(frame)
        chunks.append(ostype + struct.pack(">I", 8 + len(payload)) + payload)
    body = b"".join(chunks)
    dest.write_bytes(b"icns" + struct.pack(">I", 8 + len(body)) + body)


def main() -> None:
    if not SOURCE.is_file():
        raise SystemExit(f"missing source icon: {SOURCE}")
    master = build_mac_png()
    master.save(PNG_OUT, format="PNG", optimize=True)
    write_icns(master, ICNS_OUT)
    print(f"wrote {PNG_OUT.relative_to(ROOT)} ({PNG_OUT.stat().st_size} bytes)")
    print(f"wrote {ICNS_OUT.relative_to(ROOT)} ({ICNS_OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
