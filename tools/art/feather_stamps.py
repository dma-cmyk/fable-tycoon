#!/usr/bin/env python3
"""Gives every terrain stamp an irregular, feathered vignette edge.

The stamps were cut from one generated sheet with rectangular crops, so their content
ended on a straight line (a full-width band at the bottom, full-height columns at the
sides). On the map that reads as a pasted rectangle. This tool multiplies each stamp's
alpha by a deterministic vignette:

  * a distance-to-edge field with a wider fade at the bottom (the illustrations sit on
    their base), plus
  * two octaves of value noise so the boundary wanders instead of following the rectangle,
  * a smoothstep ramp so there is no hard cut line at any zoom.

`--sheet` composites all stamps on the four land colours (temperate, arid, cold, coast)
so the edge can be judged against the real backgrounds.

Nothing is overwritten unless `--apply` is passed; the originals are copied to
`art/source/stamps/` first.
"""
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
STAMPS = ROOT / "public/assets/stamps"
SOURCE = ROOT / "art/source/stamps"
TMP = ROOT / ".tmp/stamp-edges"
PAPER = (243, 233, 210)

# The four backgrounds the map actually paints under a stamp.
BACKGROUNDS = {
    "temperate": (194, 206, 140),
    "arid": (227, 209, 162),
    "cold": (232, 227, 212),
    "coast": "coast",
}


def value_noise(u: np.ndarray, v: np.ndarray, seed: int) -> np.ndarray:
    """Cheap smooth noise from a hashed lattice, range about [-1, 1]."""
    rng = np.random.default_rng(seed)
    grid = rng.normal(0, 1, (17, 17)).astype(np.float32)
    x = np.clip(u * 16, 0, 15.999)
    y = np.clip(v * 16, 0, 15.999)
    x0 = x.astype(np.int32)
    y0 = y.astype(np.int32)
    fx = x - x0
    fy = y - y0
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)
    g = grid
    a = g[y0, x0] * (1 - fx) + g[y0, x0 + 1] * fx
    b = g[y0 + 1, x0] * (1 - fx) + g[y0 + 1, x0 + 1] * fx
    return a * (1 - fy) + b * fy


def vignette(w: int, h: int, seed: int, edge0: float = 0.11) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / max(w - 1, 1)
    v = yy / max(h - 1, 1)
    # The illustrations sit on their base, so the bottom fade is the widest.
    d = np.minimum(np.minimum(v, u), 1 - u)
    d = np.minimum(d, (1 - v) * 1.35)
    n = value_noise(u, v, seed) * 0.075 + value_noise(u * 3, v * 3, seed + 7) * 0.03
    edge = edge0 + n
    a = np.clip((d - edge) / 0.06, 0, 1)
    return a * a * (3 - 2 * a)


def feather(im: Image.Image, seed: int, edge0: float = 0.11) -> Image.Image:
    rgba = np.asarray(im.convert("RGBA")).astype(np.float32)
    h, w = rgba.shape[:2]
    rgba[..., 3] *= vignette(w, h, seed, edge0)
    return Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA")


def orchard_from_forest(im: Image.Image) -> Image.Image:
    """Turns the green canopy into a cherry/orchard cluster (dusty rose + cream blossom)."""
    rgba = np.asarray(im.convert("RGBA")).astype(np.float32)
    rgb = rgba[..., :3]
    mx = rgb.max(axis=2)
    mn = rgb.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1)
    g = rgb[..., 1]
    r = rgb[..., 0]
    b = rgb[..., 2]
    foliage = (g > r) & (g > b) & (sat > 0.18) & (mx > 60)
    # Keep the luminance, replace the hue with a blossom pink that goes cream in the lights.
    luma = (0.299 * r + 0.587 * g + 0.114 * b)[..., None]
    pink = np.array([214, 150, 150], dtype=np.float32)
    cream = np.array([248, 226, 210], dtype=np.float32)
    light = np.clip((luma - 110) / 120, 0, 1)
    target = pink * (1 - light) + cream * light
    mix = np.where(foliage[..., None], 0.78, 0.0)
    rgba[..., :3] = rgb * (1 - mix) + target * mix
    return Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA")


def apply(apply_to_public: bool) -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    out = STAMPS if apply_to_public else TMP / "feathered"
    out.mkdir(parents=True, exist_ok=True)
    if apply_to_public:
        SOURCE.mkdir(parents=True, exist_ok=True)
    names = sorted(p.stem for p in STAMPS.glob("*.webp"))
    for i, name in enumerate(names):
        # `orchard` is generated from the original forest below; never re-feather a
        # generated file, or a second run would fade it twice.
        if name == "orchard":
            continue
        src = STAMPS / f"{name}.webp"
        if apply_to_public and not (SOURCE / f"{name}.webp").exists():
            shutil.copy2(src, SOURCE / f"{name}.webp")
        im = Image.open(SOURCE / f"{name}.webp" if apply_to_public else src).convert("RGBA")
        # The four city fallbacks keep the old art's cream backplate; a deeper vignette is
        # what dissolves that panel, while the landscape stamps only need the cut line gone.
        im = feather(im, seed=1290 + i, edge0=0.17 if name in {"town", "metropolis", "port_town", "station"} else 0.11)
        if name == "forest":
            orchard = feather(orchard_from_forest(Image.open(SOURCE / "forest.webp" if apply_to_public else src)), 1297)
            orchard.save(out / "orchard.webp", "WEBP", quality=88, method=6)
        im.save(out / f"{name}.webp", "WEBP", quality=88, method=6)
    print("wrote", len(names) + 1, "stamps ->", out)


def sheet() -> None:
    names = sorted(p.stem for p in (TMP / "feathered").glob("*.webp"))
    cell, pad, head = 150, 6, 16
    cols = len(BACKGROUNDS)
    W = pad + cols * (cell + pad)
    H = pad + len(names) * (cell + head + pad)
    out = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(out)
    font = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", 12)
    for c, (bg_name, bg) in enumerate(BACKGROUNDS.items()):
        draw.text((pad + c * (cell + pad), 2), bg_name, fill=(43, 33, 24), font=font)
    for r, name in enumerate(names):
        y = pad + r * (cell + head + pad)
        draw.text((2, y + head + 4), name, fill=(43, 33, 24), font=font)
        for c, (_, bg) in enumerate(BACKGROUNDS.items()):
            x = pad + c * (cell + pad)
            if bg == "coast":
                tile = Image.new("RGBA", (cell, cell), (79, 158, 156, 255))
                land = Image.new("RGBA", (cell, cell), (194, 206, 140, 255))
                mask = Image.new("L", (cell, cell), 0)
                md = ImageDraw.Draw(mask)
                md.ellipse((-cell * 0.15, -cell * 0.2, cell * 0.95, cell * 1.1), fill=255)
                tile.paste(land, (0, 0), mask)
                bg_img = tile
            else:
                bg_img = Image.new("RGBA", (cell, cell), tuple(bg) + (255,))
            im = Image.open(TMP / "feathered" / f"{name}.webp").convert("RGBA")
            im.thumbnail((cell, cell))
            bg_img.alpha_composite(im, ((cell - im.width) // 2, (cell - im.height) // 2))
            out.paste(bg_img.convert("RGB"), (x, y + head))
    out.save(TMP / "stamp-edges-sheet.png")
    print("sheet", TMP / "stamp-edges-sheet.png", out.size)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--sheet", action="store_true")
    args = ap.parse_args()
    apply(args.apply)
    if args.sheet:
        sheet()


if __name__ == "__main__":
    main()