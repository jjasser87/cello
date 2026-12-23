#!/usr/bin/env python3
"""Build the macOS app icon from the square Cello master.

macOS 26 draws its own curved tile. A pre-masked squircle with transparent
corners is treated as a legacy icon and placed on a gray plate. Ship the
opaque square master instead: the black background and cello mark cover the
full 1024 canvas, and the system rounds the outer tile.

Usage (from repo root, needs Pillow):
  python3 scripts/make-mac-icon.py
"""

from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "build" / "icon.png"
PNG_OUT = ROOT / "build" / "icon-mac.png"
ICNS_OUT = ROOT / "build" / "icon.icns"

CANVAS = 1024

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


def build_mac_png() -> Image.Image:
    source = Image.open(SOURCE).convert("RGBA")
    if source.size != (CANVAS, CANVAS):
        source = source.resize((CANVAS, CANVAS), Image.Resampling.LANCZOS)
    # Keep every pixel opaque so macOS treats the art as a full tile.
    opaque = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 255))
    opaque.paste(source, mask=source.split()[-1])
    return opaque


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
