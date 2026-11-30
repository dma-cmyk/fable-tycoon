#!/usr/bin/env python3
"""Cut a generated card-art sheet (3x2 on chroma #00FF00) into card webp files.

Usage: .tmp/venv/bin/python tools/art/cut_cards.py [sheet_id ...] [--contact]
Reads tools/art/card_jobs.json + tools/art/card_art.json, writes
public/assets/cards/<card id>.webp (512x384, transparent, < 60 KB) and marks the card adopted.

Every card is placed on the same 512x384 canvas with the same margin, so a hand, a shop row and
the F13 cut-in all show art at one scale. Empty grid cells are ignored, so a sheet of three
cards cuts the same way as a full sheet of six.

`--contact` also renders art/cards_contact.png (all cut cards on one sheet for review).
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
JOBS = ROOT / "tools/art/card_jobs.json"
MANIFEST = ROOT / "tools/art/card_art.json"
RAW = ROOT / "art/raw"
OUT = ROOT / "public/assets/cards"

CANVAS = (512, 512)
FIT = (410, 410)
COLS, ROWS = 3, 2
MAX_BYTES = 60 * 1024


def key_alpha(rgb: np.ndarray, bg: str) -> np.ndarray:
    r, g, b = (rgb[..., i].astype(np.float32) for i in range(3))
    dom = g - np.maximum(r, b) if bg == "green" else np.minimum(r, b) - g
    lo, hi = 25.0, 90.0
    return np.clip((hi - dom) / (hi - lo), 0, 1)


def despill(rgb: np.ndarray, alpha: np.ndarray, bg: str) -> np.ndarray:
    out = rgb.astype(np.float32)
    edge = ndimage.binary_dilation(alpha < 0.98, iterations=3) & (alpha > 0)
    r, g, b = out[..., 0], out[..., 1], out[..., 2]
    if bg == "green":
        cap = np.maximum(r, b)
        g[edge] = np.minimum(g[edge], cap[edge])
    else:
        r[edge] = np.minimum(r[edge], g[edge] + (r[edge] - b[edge]).clip(0))
        b[edge] = np.minimum(b[edge], g[edge] + 10)
    return out.clip(0, 255).astype(np.uint8)


def cell_masks(alpha: np.ndarray, wanted: int) -> list[np.ndarray]:
    solid = alpha > 0.5
    labels, count = ndimage.label(solid)
    h, w = solid.shape
    cell_w, cell_h = w / COLS, h / ROWS
    masks = [np.zeros_like(solid) for _ in range(wanted)]
    if count == 0:
        return masks
    sizes = ndimage.sum(solid, labels, range(1, count + 1))
    coms = ndimage.center_of_mass(solid, labels, range(1, count + 1))
    min_size = cell_w * cell_h * 0.0015
    for index, (size, (cy, cx)) in enumerate(zip(sizes, coms)):
        if size < min_size:
            continue
        col = min(COLS - 1, max(0, int(cx // cell_w)))
        row = min(ROWS - 1, max(0, int(cy // cell_h)))
        slot = row * COLS + col
        if slot < wanted:
            masks[slot] |= labels == index + 1
    return masks


def fit_on_canvas(rgba: np.ndarray) -> Image.Image:
    ys, xs = np.nonzero(rgba[..., 3] > 4)
    if len(ys) == 0:
        raise ValueError("empty")
    art = Image.fromarray(rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1], "RGBA")
    scale = min(FIT[0] / art.width, FIT[1] / art.height)
    art = art.resize((max(1, round(art.width * scale)), max(1, round(art.height * scale))), Image.LANCZOS)
    canvas = Image.new("RGBA", CANVAS, (0, 0, 0, 0))
    canvas.alpha_composite(art, ((CANVAS[0] - art.width) // 2, (CANVAS[1] - art.height) // 2))
    return canvas


def save_webp(img: Image.Image, path: Path) -> int:
    for quality in (90, 86, 82, 78, 74):
        img.save(path, "WEBP", quality=quality, method=4)
        size = path.stat().st_size
        if size <= MAX_BYTES:
            return size
    return path.stat().st_size


def cut_sheet(sheet: dict, manifest: dict, jobs: dict) -> list[str]:
    png = RAW / f"{sheet['id']}.png"
    if not png.exists():
        print(f"pending {sheet['id']} (no {png.relative_to(ROOT)})")
        return []
    img = np.array(Image.open(png).convert("RGB"))
    bg = sheet.get("bg", manifest.get("sheets", {}).get(sheet["id"], {}).get("bg", "green"))
    alpha = key_alpha(img, bg)
    rgb = despill(img, alpha, bg)
    wanted = len(sheet["cells"])
    masks = cell_masks(alpha, wanted)
    OUT.mkdir(parents=True, exist_ok=True)
    cut = []
    thread = manifest.get("sheets", {}).get(sheet["id"], {}).get("thread_id")
    for index, (cell, mask) in enumerate(zip(sheet["cells"], masks), 1):
        name = cell["id"]
        if not mask.any():
            print(f"  !! {sheet['id']}/{name}: empty cell")
            continue
        grown = ndimage.binary_dilation(mask, iterations=4)
        a = np.where(grown, alpha, 0)
        a[a < 0.12] = 0
        rgba = np.dstack([rgb, (a * 255).astype(np.uint8)])
        canvas = fit_on_canvas(rgba)
        path = OUT / f"{name}.webp"
        size = save_webp(canvas, path)
        card = manifest.setdefault("cards", {}).setdefault(name, {})
        card.update({
            "sheet": sheet["id"],
            "cell": index,
            "thread_id": thread,
            "adopted": True,
            "art": f"public/assets/cards/{name}.webp",
            "bytes": size,
            "bg": bg,
        })
        cut.append(name)
        print(f"  {name}: {size // 1024} KB  <- {sheet['id']} cell {index}")
    return cut


def contact_sheet(ids: list[str]) -> None:
    cards = [(cid, Image.open(OUT / f"{cid}.webp").convert("RGBA")) for cid in ids]
    if not cards:
        return
    cols = 5
    cw, ch = 192, 192
    label_h = 20
    rows = (len(cards) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * cw, rows * (ch + label_h)), (236, 227, 207))
    draw = ImageDraw.Draw(sheet)
    for index, (cid, art) in enumerate(cards):
        thumb = art.resize((cw, ch), Image.LANCZOS)
        paper = Image.new("RGBA", (cw, ch), (247, 239, 221, 255))
        paper.alpha_composite(thumb)
        x, y = (index % cols) * cw, (index // cols) * (ch + label_h)
        sheet.paste(paper.convert("RGB"), (x, y))
        draw.rectangle([x, y, x + cw - 1, y + ch - 1], outline=(36, 26, 18))
        draw.text((x + 6, y + ch + 3), cid, fill=(36, 26, 18))
    path = ROOT / "art/cards_contact.png"
    sheet.save(path)
    print(f"contact: {path.relative_to(ROOT)} ({len(cards)} cards)")


def main() -> int:
    wants_contact = "--contact" in sys.argv[1:]
    wanted = {a for a in sys.argv[1:] if not a.startswith("--")}
    jobs = json.loads(JOBS.read_text())
    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {"sheets": {}, "cards": {}}
    cut: list[str] = []
    for sheet in jobs["sheets"]:
        if wanted and sheet["id"] not in wanted:
            continue
        cut.extend(cut_sheet(sheet, manifest, jobs))
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n")
    if wants_contact:
        contact_sheet([c["id"] for c in jobs["sheets"] for c in c["cells"]
                       if (OUT / f"{c['id']}.webp").exists()])
    missing = [c["id"] for s in jobs["sheets"] for c in s["cells"] if not (OUT / f"{c['id']}.webp").exists()]
    if missing:
        print(f"missing art: {', '.join(missing)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())