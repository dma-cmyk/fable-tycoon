#!/usr/bin/env python3
"""Engraving filters for the shipped isometric city tiles (pilot only, by design).

The 396 tiles in `public/assets/tiles/cities` were rendered in the old glossy style: soft
shading, specular highlights and saturated hues that do not sit next to the hand-tinted
terrain stamps. Regenerating 396 miniatures would cost a fortune in image quota, so this
tool applies a cheap deterministic filter instead.

Four candidates were prepared for the approval sheet:

  a  ink only     keep the source colour; add a keyline and a light hatch
  b  plate        snap every pixel to its STYLE.md family tint (keeping 25 % of the source
                  for local variety), turn specular highlights into paper, add ink
  c  watercolour   paper reserve: only coloured pixels take paint, stone stays paper, with a
                  firm ink pass (the recommended look)
  d  ink wash     one family per miniature, monochrome ink draughtsmanship

`--candidate` picks one; `--sheet` renders the comparison sheets. Nothing is written to
`public/` unless `--apply` is passed, so the pilot cannot leak into the build by accident.

Every run is deterministic: the noise and the hatching phase use fixed seeds, so a later
staged run for all 396 tiles reproduces exactly what the approver saw.
"""
from __future__ import annotations

import argparse
import shutil
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
CITIES = ROOT / "public/assets/tiles/cities"
SMALL = CITIES / "small"
SOURCE = ROOT / "art/source/tiles/cities"
TMP = ROOT / ".tmp/engrave-cities"
# Ten cities that cover the shape families on the board: capitals with towers, harbour
# towns, a canal city, a temple city and a desert city.
SAMPLE_IDS = [
    "tokyo", "paris", "london", "istanbul", "cairo",
    "new-york", "venice", "delhi", "sydney", "rio-de-janeiro",
]

PAPER = np.array([243, 233, 210], dtype=np.float32)
# The reserve colour of the watercolour variant. It sits *inside* an icon, on top of the
# station's parchment pedestal, so it has to be a shade deeper than the UI paper
# (#f3e9d2) or the whole miniatures dissolves into the label tags around it.
PLATE = np.array([232, 217, 184], dtype=np.float32)
INK = np.array([43, 33, 24], dtype=np.float32)
# The six hand-tint families from STYLE.md. Hue picks the family, so a red bus stays
# terracotta and water stays teal while the whole set shares one palette.
FAMILIES = {
    "mustard": np.array([217, 166, 46], dtype=np.float32),
    "green": np.array([125, 154, 85], dtype=np.float32),
    "terracotta": np.array([196, 98, 63], dtype=np.float32),
    "rose": np.array([201, 138, 138], dtype=np.float32),
    "teal": np.array([95, 155, 150], dtype=np.float32),
    "ochre": np.array([198, 135, 63], dtype=np.float32),
}
HUE_ANCHORS = {
    0: "terracotta", 30: "ochre", 50: "mustard", 90: "green",
    150: "teal", 200: "teal", 260: "rose", 320: "rose", 350: "terracotta",
}
ANCHOR_KEYS = np.array(sorted(HUE_ANCHORS), dtype=np.float32)
FAMILY_NAMES = list(FAMILIES)
FAMILY_RGB = np.stack([FAMILIES[n] for n in FAMILY_NAMES])
HUE_TABLE = np.array([FAMILY_NAMES.index(HUE_ANCHORS[int(k)]) for k in ANCHOR_KEYS], dtype=np.int16)


@dataclass(frozen=True)
class Variant:
    """One filter recipe.

    `mode` picks the colour strategy:
      ink    keep the source colour and add line work only
      plate  snap every pixel to its STYLE family tint (all pixels get paint)
      wc     watercolour: paint only genuinely coloured pixels, leave stone as paper
      wash   one family per miniature, monochrome ink draughtsmanship

    `sat_lo`/`sat_hi` gate where `wc` starts and reaches full paint. `ink`/`floor` lay ink
    into the shadows; `hatch`/`period` are the burin comb (period in 256px-tile pixels).
    """

    label: str
    mode: str
    keep: float
    sat_lo: float
    sat_hi: float
    strength: float
    shade: float
    ink: float
    floor: float
    hatch: float
    period: float
    inner: float
    grain: float
    retain: float


VARIANTS: dict[str, Variant] = {
    # Control: keep the hue, add line work. Shows that ink alone does not fix the clash.
    "a": Variant("ink only", "ink", keep=1.0, sat_lo=0.0, sat_hi=1.0, strength=0.0, shade=1.0,
                 ink=0.9, floor=0.42, hatch=0.2, period=9.0, inner=0.3, grain=0.0, retain=0.0),
    # Every pixel takes paint, including pale stone: the muddy outcome the pilot rejected.
    "b": Variant("full plate", "plate", keep=0.25, sat_lo=0.0, sat_hi=1.0, strength=1.0, shade=1.0,
                 ink=1.6, floor=0.55, hatch=0.24, period=9.0, inner=0.34, grain=0.02, retain=0.0),
    # Recommended: watercolour reserve (paper shows through stone) with a firm ink pass.
    "c": Variant("watercolour", "wc", keep=0.0, sat_lo=0.15, sat_hi=0.55, strength=1.0, shade=0.9,
                 ink=2.0, floor=0.28, hatch=0.1, period=10.0, inner=0.12, grain=0.02, retain=0.55),
    # Ink draughtsmanship: one family per miniature, no multi-colour.
    "d": Variant("ink wash", "wash", keep=0.0, sat_lo=0.0, sat_hi=1.0, strength=0.0, shade=1.0,
                 ink=1.6, floor=0.62, hatch=0.3, period=10.0, inner=0.34, grain=0.04, retain=0.0),
}
DEFAULT_VARIANT = "c"


def hsv_parts(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Hue in degrees and saturation for an (h, w, 3) float array."""
    mx = rgb.max(axis=2)
    mn = rgb.min(axis=2)
    sat = (mx - mn) / np.maximum(mx, 1.0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    d = np.maximum(mx - mn, 1e-3)
    hue = np.zeros_like(mx)
    hue = np.where(mx == r, ((g - b) / d) % 6, hue)
    hue = np.where(mx == g, (b - r) / d + 2, hue)
    hue = np.where(mx == b, (r - g) / d + 4, hue)
    return (hue * 60) % 360, sat


def family_index(hue: np.ndarray) -> np.ndarray:
    """Nearest hand-tint family for every pixel (wrapping around 360 degrees)."""
    return HUE_TABLE[np.abs(((hue[..., None] - ANCHOR_KEYS[None, None, :]) + 180) % 360 - 180).argmin(axis=2)]


def ink_lines(
    colour: np.ndarray,
    alpha: np.ndarray,
    soft: np.ndarray,
    tone: np.ndarray,
    hatch: float,
    period: float,
    inner: float,
    edge_gain: float,
) -> np.ndarray:
    """Edge keyline, interior sobel lines and a shadow comb, all in one ink colour."""
    h, w = alpha.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    # A slightly wandering diagonal comb reads as a burin stroke; a strict 45 degree grid
    # would look like a screen-tone pattern instead. `period` is in 256px-tile pixels so
    # the comb survives the downscale to the shipped 64px small tile.
    phase = (xx + yy) / period + 0.7 * np.sin(yy * 0.11)
    comb = np.clip(1 - np.abs((phase % 1.0) - 0.5) * 3.2, 0, 1)
    shade = np.clip((0.58 - tone) * 2.0, 0, 1)
    amount = comb * shade * hatch
    colour = colour * (1 - amount[..., None]) + INK * amount[..., None]

    solid = alpha > 110
    edge = np.zeros_like(solid)
    edge[1:, :] |= solid[1:, :] & ~solid[:-1, :]
    edge[:-1, :] |= solid[:-1, :] & ~solid[1:, :]
    edge[:, 1:] |= solid[:, 1:] & ~solid[:, :-1]
    edge[:, :-1] |= solid[:, :-1] & ~solid[:, 1:]
    edge = ndimage.binary_dilation(edge, iterations=1)
    grad = np.hypot(ndimage.sobel(soft, 0), ndimage.sobel(soft, 1))
    sobel = (grad > 125) & solid
    weight = np.clip(edge * edge_gain + sobel * inner, 0, 1)
    return colour * (1 - weight[..., None]) + INK * weight[..., None]


def engrave(im: Image.Image, variant: str = DEFAULT_VARIANT) -> Image.Image:
    v = VARIANTS[variant]
    rgba = np.asarray(im.convert("RGBA")).astype(np.float32)
    rgb, alpha = rgba[..., :3], rgba[..., 3]
    h, w = alpha.shape
    luma = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    soft = np.asarray(
        Image.fromarray(np.clip(luma, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
    ).astype(np.float32)
    flat = np.asarray(
        Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.0))
    ).astype(np.float32)
    hue, sat = hsv_parts(flat)
    family = family_index(hue)
    tint = FAMILY_RGB[family]
    tone = np.clip((soft - 20) / 210, 0, 1)

    if v.mode == "wash":
        # One family for the whole miniature: the wash belongs to the town, not to each
        # roof, which is what keeps a 40px icon readable as a single stamp.
        solid = alpha > 110
        weights = np.where(solid, sat, 0).reshape(-1)
        counts = np.bincount(family.reshape(-1), weights=weights, minlength=len(FAMILY_NAMES))
        if counts.sum() <= 0:
            counts = np.bincount(family.reshape(-1), minlength=len(FAMILY_NAMES))
        wash_rgb = FAMILY_RGB[int(counts.argmax())]
        wash_amt = 0.42 * (0.55 + 0.45 * (1 - tone))
        colour = PAPER[None, None, :] * (1 - wash_amt[..., None]) + wash_rgb * wash_amt[..., None]
    elif v.mode == "wc":
        # Watercolour reserve: only pixels that are genuinely coloured receive paint, so
        # cream stone stays paper and the icon keeps the picture-book brightness. The
        # drawing's own tone then modulates the paint as a soft multiply.
        gate = np.clip((sat - v.sat_lo) / max(v.sat_hi - v.sat_lo, 1e-3), 0, 1) ** 0.8
        amount = gate * v.strength
        colour = PLATE[None, None, :] * (1 - amount[..., None]) + tint * amount[..., None]
        colour = colour * (v.shade + (1 - v.shade) * tone + 0.12 * tone)[..., None]
        if v.retain > 0:
            # Legibility: keep a share of the source colour so landmark hues (red roofs,
            # green parks, blue water) survive the paper reserve, then darken the midtones a
            # touch so the miniature does not dissolve into the green land.
            colour = colour * (1 - v.retain) + flat * v.retain
            colour = colour * (0.97 - 0.10 * np.clip(1 - tone, 0, 1))[..., None]
    else:
        # Flat family plate: every pixel snaps to the STYLE tint for its hue, with a
        # quarter of the source kept for local variety. Specular gloss (near-white) turns
        # into paper instead of a white highlight.
        colour = tint * (1 - v.keep) + flat * v.keep
        if v.mode == "ink":
            colour = rgb * 0.85 + luma[..., None] * 0.15
            colour = colour * np.array([1.02, 1.0, 0.95], dtype=np.float32)
        hl = np.clip((tone - 0.92) * 8, 0, 1)[..., None]
        colour = colour * (1 - hl) + PAPER[None, None, :] * hl

    ink_amt = np.clip((v.floor - tone) * v.ink, 0, 1) ** 0.9
    colour = colour * (1 - ink_amt[..., None]) + INK * ink_amt[..., None]
    colour = ink_lines(colour, alpha, soft, tone, v.hatch, v.period, v.inner, 1.1 if v.mode == "wc" else 0.94)

    if v.grain > 0:
        rng = np.random.default_rng(20261129)
        grain = ndimage.uniform_filter(rng.normal(0, 1, (h, w)).astype(np.float32), size=3) * 3.0
        colour = colour * (1 + v.grain * grain[..., None])

    rng = np.random.default_rng(20261129)
    colour = colour + rng.normal(0, 2.0, (h, w, 1))
    return Image.fromarray(np.dstack([np.clip(colour, 0, 255), alpha]).astype(np.uint8), "RGBA")


def write_pair(city_id: str, out_dir: Path, small_dir: Path, keep_small: bool, variant: str) -> None:
    src = (SOURCE if (SOURCE / f"{city_id}.webp").exists() else CITIES) / f"{city_id}.webp"
    if not src.exists():
        print("missing", city_id)
        return
    out_dir.mkdir(parents=True, exist_ok=True)
    engrave(Image.open(src), variant).save(out_dir / f"{city_id}.webp", "WEBP", quality=88, method=6)
    if keep_small and (SMALL / f"{city_id}.webp").exists():
        small_dir.mkdir(parents=True, exist_ok=True)
        # Engrave the full 256px original and only then shrink to the shipped 64. Filtering
        # the 64px file upscaled to 256 blurred the ink lines away, and the small tile is
        # exactly what play zoom draws — the station read as a pale ghost.
        small_dir.mkdir(parents=True, exist_ok=True)
        engrave(Image.open(src), variant).resize((64, 64), Image.LANCZOS).save(
            small_dir / f"{city_id}.webp", "WEBP", quality=88, method=6
        )


def paste_tile(out: Image.Image, path: Path, x: int, y: int, cell: int) -> None:
    """Composite one tile on paper at `cell` px, preserving its alpha silhouette."""
    if not path.exists():
        return
    tile = Image.open(path).convert("RGBA").resize((cell, cell), Image.LANCZOS)
    bg = Image.new("RGBA", (cell, cell), tuple(PAPER.astype(int)) + (255,))
    bg.alpha_composite(tile)
    out.paste(bg.convert("RGB"), (x, y))


def label_font(size: int):
    from PIL import ImageFont

    for path in ("/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def sheet(variant: str) -> None:
    """Before/after for one candidate at the two sizes the game actually draws."""
    from PIL import ImageDraw

    big, small, pad = 128, 60, 10
    width = len(SAMPLE_IDS) * (big + pad) + pad
    height = pad + 2 * (big + pad) + small + 2 * pad
    out = Image.new("RGB", (width, height), tuple(PAPER.astype(int)))
    for i, city_id in enumerate(SAMPLE_IDS):
        ox = pad + i * (big + pad)
        paste_tile(out, CITIES / f"{city_id}.webp", ox, pad, big)
        paste_tile(out, TMP / variant / f"{city_id}.webp", ox, pad + big + pad, big)
        paste_tile(out, SMALL / f"{city_id}.webp", ox + (big - small) // 2, pad + 2 * (big + pad), small)
        paste_tile(
            out,
            TMP / variant / "small" / f"{city_id}.webp",
            ox + (big - small) // 2 + small + 6,
            pad + 2 * (big + pad),
            small,
        )
    draw = ImageDraw.Draw(out)
    font = label_font(13)
    draw.text((pad, 0), f"BEFORE (top) / {variant.upper()} {VARIANTS[variant].label} (middle) / small 64px (bottom)", fill=(43, 33, 24), font=font)
    TMP.mkdir(parents=True, exist_ok=True)
    out.save(TMP / f"sample-{variant}.png")
    print("sheet", TMP / f"sample-{variant}.png")


def candidates_sheet() -> None:
    """All four candidates in one labelled contact sheet: what the approver decides on.

    Row 1 is the shipped art; rows 2-5 are a-d at 60 px, the size a phone draws for a
    station tile. A second sheet repeats the recommended candidate at 128 px.
    """
    from PIL import ImageDraw

    font = label_font(13)
    cell, pad, head = 60, 6, 26
    rows = ["before", *VARIANTS]
    width = pad + len(SAMPLE_IDS) * (cell + pad)
    height = pad + len(rows) * (cell + head + pad)
    out = Image.new("RGB", (width, height), tuple(PAPER.astype(int)))
    draw = ImageDraw.Draw(out)
    for r, row in enumerate(rows):
        y = pad + r * (cell + head + pad)
        label = "BEFORE (shipped)" if row == "before" else f"{row.upper()}  {VARIANTS[row].label}"
        draw.text((pad, y + 6), label, fill=(43, 33, 24), font=font)
        for i, city_id in enumerate(SAMPLE_IDS):
            src = CITIES if row == "before" else TMP / row
            paste_tile(out, src / f"{city_id}.webp", pad + i * (cell + pad), y + head, cell)
    out.save(TMP / "candidates-60.png")
    print("sheet", TMP / "candidates-60.png")

    big, gap = 128, 10
    ids = SAMPLE_IDS[:6]
    detail = ["before", DEFAULT_VARIANT]
    dout = Image.new("RGB", (len(ids) * (big + gap) + gap, len(detail) * (big + 24) + gap), tuple(PAPER.astype(int)))
    ddraw = ImageDraw.Draw(dout)
    for r, row in enumerate(detail):
        y = gap + r * (big + 24)
        label = "BEFORE (shipped)" if row == "before" else f"{row.upper()}  {VARIANTS[row].label} (recommended)"
        ddraw.text((gap, y), label, fill=(43, 33, 24), font=font)
        for i, city_id in enumerate(ids):
            src = CITIES if row == "before" else TMP / row
            paste_tile(dout, src / f"{city_id}.webp", gap + i * (big + gap), y + 20, big)
    dout.save(TMP / "candidates-detail.png")
    print("sheet", TMP / "candidates-detail.png")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", nargs="*", default=None)
    ap.add_argument("--candidate", choices=sorted(VARIANTS), default=DEFAULT_VARIANT)
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--apply", action="store_true", help="write to public/ (staged run only)")
    ap.add_argument("--sheet", action="store_true")
    ap.add_argument("--retain", type=float, default=None, help="override C's source-colour retention (0-1)")
    args = ap.parse_args()
    variant = args.candidate
    if args.retain is not None:
        import dataclasses
        VARIANTS["c"] = dataclasses.replace(VARIANTS["c"], retain=args.retain)
    if args.all:
        ids = [p.stem for p in sorted(CITIES.glob("*.webp"))]
        dest = CITIES if args.apply else TMP / variant
        if args.apply:
            SOURCE.mkdir(parents=True, exist_ok=True)
            (SOURCE / "small").mkdir(parents=True, exist_ok=True)
            for city_id in ids:
                if not (SOURCE / f"{city_id}.webp").exists():
                    shutil.copy2(CITIES / f"{city_id}.webp", SOURCE / f"{city_id}.webp")
                if (SMALL / f"{city_id}.webp").exists() and not (SOURCE / "small" / f"{city_id}.webp").exists():
                    shutil.copy2(SMALL / f"{city_id}.webp", SOURCE / "small" / f"{city_id}.webp")
        for city_id in ids:
            write_pair(city_id, dest, (SMALL if args.apply else TMP / variant / "small"), True, variant)
    elif args.sample is not None or args.sheet:
        ids = args.sample or SAMPLE_IDS
        for city_id in ids:
            write_pair(city_id, TMP / variant, TMP / variant / "small", True, variant)
        sheet(variant)
        if args.sheet:
            candidates_sheet()


if __name__ == "__main__":
    main()