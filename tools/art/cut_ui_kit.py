#!/usr/bin/env python3
"""Cut the UI ornament / engraving sheets into public/assets/ui.

Sheets are generated on a magenta chroma key (#FF00FF) by
`python3 tools/art/gen_codex.py --jobs tools/art/ui_jobs.json`.
Every cell is one isolated object; a connected component is assigned to the
cell whose area holds its centroid, so multi-part drawings (sparkles + rays)
stay together as long as they sit inside their cell.

Outputs are small webp with a soft keyed alpha and a despilled rim; the corner
flourish and the ribbon end are also emitted in their mirrored / rotated forms
so CSS can use one cut per corner without transform tricks.

Run: .tmp/venv/bin/python tools/art/cut_ui_kit.py [sheet ...]
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "art/raw"
OUT = ROOT / "public/assets/ui"

# sheet -> (cols, rows, [(name, max_dim), ...] row-major)
PLAN = {
    "ui_kit_icons": (
        4,
        3,
        [
            ("ink-dice", 128),
            ("ink-cards", 128),
            ("ink-townhouse", 128),
            ("ink-flag", 128),
            ("ink-globe", 128),
            ("ink-sparkles", 128),
            ("ink-coins", 112),
            ("ink-sun", 112),
            ("ink-target", 112),
            ("ink-scroll", 128),
            ("ink-chat", 112),
            ("ink-compass", 112),
        ],
    ),
    "ui_kit_ornaments": (
        3,
        3,
        [
            ("orn-corner-tl", 180),
            ("orn-wax-seal", 140),
            ("orn-stamp-sun", 128),
            ("orn-ribbon-end", 200),
            ("orn-stamp-frame", 320),
            ("orn-divider", 360),
            ("orn-ticket", 220),
            ("orn-compass", 128),
            ("orn-laurel", 140),
        ],
    ),
}


def key_alpha(rgb: np.ndarray) -> np.ndarray:
    """Magenta key: magenta is the only channel pair where red+blue dominate green."""
    r, g, b = (rgb[..., i].astype(np.float32) for i in range(3))
    dom = np.minimum(r, b) - g
    lo, hi = 30.0, 100.0
    return np.clip((hi - dom) / (hi - lo), 0, 1)


def despill(rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    out = rgb.astype(np.float32)
    edge = ndimage.binary_dilation(alpha < 0.98, iterations=2) & (alpha > 0.02)
    r, g, b = out[..., 0], out[..., 1], out[..., 2]
    # The key lightens both red and blue; cap them near green on the rim.
    r[edge] = np.minimum(r[edge], g[edge] + 24)
    b[edge] = np.minimum(b[edge], g[edge] + 18)
    return out.clip(0, 255).astype(np.uint8)


def cut_sheet(sheet: str) -> None:
    cols, rows, cells = PLAN[sheet]
    path = RAW / f"{sheet}.png"
    if not path.exists():
        print(f"skip {sheet}: no sheet")
        return
    img = np.array(Image.open(path).convert("RGB"))
    alpha = key_alpha(img)
    solid = alpha > 0.55
    labels, count = ndimage.label(solid)
    h, w = solid.shape
    cell_w, cell_h = w / cols, h / rows
    sizes = ndimage.sum(solid, labels, range(1, count + 1))
    coms = ndimage.center_of_mass(solid, labels, range(1, count + 1))
    min_size = cell_w * cell_h * 0.0008
    masks = [np.zeros_like(solid) for _ in cells]
    for label_id, (size, (cy, cx)) in enumerate(zip(sizes, coms), start=1):
        if size < min_size:
            continue
        idx = min(rows - 1, int(cy // cell_h)) * cols + min(cols - 1, int(cx // cell_w))
        if idx < len(masks):
            masks[idx] |= labels == label_id
    rgb = despill(img, alpha)
    OUT.mkdir(parents=True, exist_ok=True)
    for (name, max_dim), mask in zip(cells, masks):
        if not mask.any():
            print(f"  !! {sheet}/{name}: empty")
            continue
        grown = ndimage.binary_dilation(mask, iterations=3)
        a = np.where(grown, alpha, 0)
        a[a < 0.10] = 0
        ys, xs = np.nonzero(a)
        y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        pad = 3
        y0, x0 = max(0, y0 - pad), max(0, x0 - pad)
        y1, x1 = min(h, y1 + pad), min(w, x1 + pad)
        rgba = np.dstack([rgb, (a * 255).astype(np.uint8)])[y0:y1, x0:x1]
        im = Image.fromarray(rgba, "RGBA")
        if max(im.size) > max_dim:
            scale = max_dim / max(im.size)
            im = im.resize((max(1, round(im.width * scale)), max(1, round(im.height * scale))), Image.LANCZOS)
        save(im, name)
        if name == "orn-corner-tl":
            save(im.transpose(Image.FLIP_LEFT_RIGHT), "orn-corner-tr")
            save(im.transpose(Image.FLIP_TOP_BOTTOM), "orn-corner-bl")
            save(im.transpose(Image.ROTATE_180), "orn-corner-br")
        if name == "orn-ribbon-end":
            save(im.transpose(Image.FLIP_LEFT_RIGHT), "orn-ribbon-end-left")


def save(im: Image.Image, name: str) -> None:
    im.save(OUT / f"{name}.webp", "WEBP", quality=92, method=6)
    print(f"  {name}: {im.width}x{im.height} {(OUT / f'{name}.webp').stat().st_size // 1024}KB")


def main() -> None:
    wanted = set(sys.argv[1:])
    for sheet in PLAN:
        if not wanted or sheet in wanted:
            cut_sheet(sheet)


if __name__ == "__main__":
    main()