#!/usr/bin/env python3
"""Colour-grade the existing raster art onto the cream/engraving UI.

The restyle keeps the shipped art and only regrades it: warm white point, muted
blues, cream highlights, a gentle ink contrast curve and paper grain.  Nothing is
redrawn, resampled or cropped; paths, pixel sizes and formats stay identical.

The grade is always applied to the pristine copies under ``art/source/`` (mirrored
from ``public/assets/``), never to the already-graded output, so the tool can run
any number of times and always produces the same bytes.

Usage
    python tools/art/harmonize.py --stage sample   # 6 sprites + 8 events into .tmp/artharmonize
    python tools/art/harmonize.py --stage all      # every graded set -> public/assets
    python tools/art/harmonize.py --stage all --only events
    python tools/art/harmonize.py --sheets         # before/after contact sheets
    python tools/art/harmonize.py --verify         # determinism, alpha, halos, sizes
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "art" / "source"
TARGET = ROOT / "public" / "assets"
TMP = ROOT / ".tmp" / "artharmonize"

# --------------------------------------------------------------------------- grade

# Tuned against .tmp/lookdev/STYLE.md (cream newsprint #f3e9d2 .. #efe2c4, ink
# #2b2118 .. #3a2a1c).  Every number is a fraction of the source value.
PARAMS: dict[str, float | tuple[float, float, float] | int] = {
    # Warm white balance.  Blue loses ~10%, red gains ~4.5%: the navy/ice cast of
    # the old art reads as grey-blue next to cream paper without this.
    "wb": (1.02, 1.0, 0.965),
    # Every channel is multiplied by this, so 255 becomes #FEF5E6 and nothing the
    # art paints can be whiter than the paper's lit cream.  Deliberately 2-3%
    # lighter than #f3e9d2 so highlights still separate from the UI background.
    "ceiling": (0.995, 0.960, 0.902),
    # Saturation: global, then a heavier cut inside the cyan/blue/purple arc.
    "sat": 0.84,
    "blue_sat": 0.56,
    # Blues are rotated toward sea turquoise before they are desaturated, so the
    # sky/water/hair stay a hand-tinted colour instead of turning grey.
    "blue_hue": 178.0,
    "blue_rot": 0.70,
    # How much of the cream white point is withheld from turquoise water/sky, so
    # they stay hand-tinted teal instead of turning grey-green.
    "blue_hold": 0.90,
    # Hard ceiling on saturation inside the blue arc: a fully saturated source sky
    # (#005AF6 in the title art) must not survive as vivid cyan.
    "blue_cap": 0.42,
    "blue_pale": 0.45,
    "blue_floor": 1.0,
    # Gentle ink S-curve (0 = off).  Darkens shadows, opens highlights.
    "contrast": 0.075,
    # Warm the deepest shadows toward ink brown instead of neutral black.
    "shadow_ink": 0.30,
    # Paper grain: multiplicative, tiled, fixed seed.
    "grain": 0.022,
    "grain_scale": 1.15,  # gaussian blur on the 256px tile; keeps webp cheap
    "mottle": 0.012,  # coarse unevenness, like a sheet that was never flat
    # Sprites only: bleed RGB into the transparent border (the cut left chroma
    # key green there) and darken the inner 1px rim by this much toward ink.
    "bleed_px": 3,
    "rim": 0.10,
}

CREAM = (243, 233, 210)  # #f3e9d2, the UI paper
INK = np.array([0.16, 0.13, 0.10], dtype=np.float32)  # ~#29211a
SEED = 20261129


@dataclass(frozen=True)
class Set:
    name: str
    rel: str
    quality: int
    alpha: bool


# Encoder settings mirror tools/art/cut_sprites.py / event_art.py, with method=6
# (slower, smaller) so the extra grain still fits in the original bytes.
SETS: tuple[Set, ...] = (
    Set("chars", "chars", 90, True),
    Set("npcs", "npcs", 86, True),
    Set("landmarks", "landmarks", 86, True),
    Set("vehicles", "vehicles", 86, True),
    Set("ui", "ui", 86, True),
    Set("realms", "realms", 84, False),
    Set("events", "events", 82, False),
)
SET_BY_NAME = {s.name: s for s in SETS}

# Files that must never be graded: restyle-era art that is already painted on paper
# cream (RestyleUI's paper tiles, EventArt's engraving-style event art).  Grading it
# would tint it twice.  The list lives next to this script so a plain re-run behaves
# the same as the run that produced the shipped art.
SKIP_FILE = ROOT / "tools" / "art" / "harmonize_skip.txt"
SKIP_STEMS: set[str] = {"paper-fibre", "paper-grain", "paper-mottle"}


def load_skips(*files: Path) -> int:
    """Union every ``stem`` listed in ``files`` into SKIP_STEMS; returns the new count."""
    added = 0
    for path in files:
        if path is None or not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            stem = line.split("#", 1)[0].strip()
            if stem and stem not in SKIP_STEMS:
                SKIP_STEMS.add(stem)
                added += 1
    return added


load_skips(SKIP_FILE)

SAMPLES_CHARS = ("wukong", "alice", "mermaid", "lamp_genie", "kappa", "heart_queen")
SAMPLES_EVENTS = (
    "ai",
    "metaverse-collapse",
    "space-moon-land",
    "season-midsummer-night",
    "season-single-day",
    "season-songkran",
    "city-olympics-boom",
    "final-bubble-burst",
)


# ----------------------------------------------------------------------- helpers


def _smoothstep(lo: float, hi: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - lo) / (hi - lo), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _luma(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


def _hue(rgb: np.ndarray) -> np.ndarray:
    """Hue in degrees (0..360); meaningless where the pixel is grey."""
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    delta = mx - mn
    safe = np.maximum(delta, 1e-6)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    return (
        np.where(
            mx == r,
            ((g - b) / safe) % 6.0,
            np.where(mx == g, (b - r) / safe + 2.0, (r - g) / safe + 4.0),
        )
        * 60.0
    )


def _sat(rgb: np.ndarray) -> np.ndarray:
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    return np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)


def _from_hsv(hue: np.ndarray, sat: np.ndarray, val: np.ndarray) -> np.ndarray:
    h = (hue % 360.0) / 60.0
    c = val * sat
    x = c * (1.0 - np.abs((h % 2.0) - 1.0))
    m = val - c
    zero = np.zeros_like(h)
    sectors = (
        (c, x, zero),
        (x, c, zero),
        (zero, c, x),
        (zero, x, c),
        (x, zero, c),
        (c, zero, x),
    )
    out = np.empty(hue.shape + (3,), np.float32)
    idx = np.floor(h).astype(np.int32) % 6
    for i, (r, g, b) in enumerate(sectors):
        m_i = idx == i
        out[..., 0] = np.where(m_i, r, out[..., 0])
        out[..., 1] = np.where(m_i, g, out[..., 1])
        out[..., 2] = np.where(m_i, b, out[..., 2])
    return out + m[..., None]


def _hue_weight(rgb: np.ndarray) -> np.ndarray:
    """1.0 across cyan/blue/indigo, fading to 0 by sea-green and magenta."""
    hue = _hue(rgb)
    weight = _smoothstep(150.0, 178.0, hue) * (1.0 - _smoothstep(258.0, 292.0, hue))
    # Grey pixels cannot look blue; scale down so neutrals are left alone.
    mx = rgb.max(axis=-1)
    delta = mx - rgb.min(axis=-1)
    sat = delta / np.maximum(mx, 1e-6)
    # Near-white pixels keep their cream white point; pale tints (hair, mist) are
    # blue enough to earn the turquoise hold.
    strength = np.clip((sat - 0.03) / 0.12, 0.0, 1.0)
    return weight * strength


def _grain_tile(size: int, seed: int, blur: float) -> np.ndarray:
    rng = np.random.default_rng(seed)
    big = rng.normal(0.0, 1.0, (size * 3, size * 3)).astype(np.float32)
    img = Image.fromarray(((big * 24.0) + 128.0).astype(np.uint8), "L")
    img = img.filter(ImageFilter.GaussianBlur(blur))
    arr = np.asarray(img, dtype=np.float32)[size : size * 2, size : size * 2]
    arr -= arr.mean()
    peak = float(np.abs(arr).max()) or 1.0
    return arr / peak


def _tile_to(tile: np.ndarray, h: int, w: int) -> np.ndarray:
    th, tw = tile.shape
    reps = (int(np.ceil(h / th)), int(np.ceil(w / tw)))
    return np.tile(tile, reps)[:h, :w]


_GRAN_CACHE: dict[tuple[int, int], np.ndarray] = {}


def _paper(h: int, w: int) -> np.ndarray:
    key = (h, w)
    tile = _GRAN_CACHE.get(key)
    if tile is None:
        fine = _grain_tile(256, SEED, float(PARAMS["grain_scale"])) * float(PARAMS["grain"])
        coarse = _grain_tile(64, SEED + 7, 6.0) * float(PARAMS["mottle"])
        tile = _tile_to(fine, h, w) + _tile_to(coarse, h, w)
        _GRAN_CACHE[key] = tile
    return tile


def _bleed(rgb: np.ndarray, alpha: np.ndarray, px: int) -> np.ndarray:
    """Extend edge colours outward into the transparent border.

    The cut-out sprites carry chroma-key green in every alpha=0 pixel; any
    bilinear scale then bleeds a green fringe.  Filling that region with the
    sprite's own (already inked) outline colour makes the fringe vanish.
    """
    out = rgb.copy()
    known = alpha > 8
    h, w = alpha.shape
    for _ in range(px):
        acc = np.zeros_like(out)
        cnt = np.zeros((h, w), np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ys = slice(max(dy, 0), h + min(dy, 0))
            yd = slice(max(-dy, 0), h + min(-dy, 0))
            xs = slice(max(dx, 0), w + min(dx, 0))
            xd = slice(max(-dx, 0), w + min(-dx, 0))
            acc[yd, xd] += out[ys, xs] * known[ys, xs][..., None]
            cnt[yd, xd] += known[ys, xs]
        newly = (~known) & (cnt > 0)
        if not newly.any():
            break
        out[newly] = acc[newly] / cnt[newly][..., None]
        known = known | newly
    return out


def _fill_border(rgb: np.ndarray, alpha: np.ndarray, px: int) -> np.ndarray:
    """Remove every trace of the chroma-key from the transparent border.

    ``_bleed`` only covers the few pixels a bilinear filter can reach; the rest of
    the cut-out background still holds pure green, which shows up if anything ever
    composites the sprite without premultiplying (older WebViews, canvas, a
    screenshot tool).  Fill the remaining area with the sprite's own colours,
    block-averaged from the visible art, so the whole border is neutral.
    """
    out = _bleed(rgb, alpha, px)
    unknown = alpha <= 8
    if not unknown.any():
        return out
    h, w = alpha.shape
    block = 16
    bh, bw = -(-h // block), -(-w // block)
    kh, kw = bh * block - h, bw * block - w
    pad_rgb = np.pad(out, ((0, kh), (0, kw), (0, 0)), mode="edge").astype(np.float32)
    pad_a = np.pad(alpha, ((0, kh), (0, kw)), mode="edge").astype(np.float32) / 255.0
    a_b = pad_a.reshape(bh, block, bw, block)
    r_b = pad_rgb.reshape(bh, block, bw, block, 3) * a_b[..., None]
    sum_a = a_b.sum(axis=(1, 3))
    known = sum_a > 1e-3
    coarse = np.where(known[..., None], r_b.sum(axis=(1, 3)) / np.maximum(sum_a, 1e-6)[..., None], 0.0)
    # Grow the coarse colours across empty blocks (4-neighbour, averaged).
    for _ in range(bh + bw):
        if known.all():
            break
        acc = np.zeros_like(coarse)
        cnt = np.zeros((bh, bw), np.float32)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ys = slice(max(dy, 0), bh + min(dy, 0))
            yd = slice(max(-dy, 0), bh + min(-dy, 0))
            xs = slice(max(dx, 0), bw + min(dx, 0))
            xd = slice(max(-dx, 0), bw + min(-dx, 0))
            m = known[ys, xs]
            acc[yd, xd] += coarse[ys, xs] * m[..., None]
            cnt[yd, xd] += m
        newly = (~known) & (cnt > 0)
        coarse[newly] = acc[newly] / cnt[newly][..., None]
        known = known | newly
    up = np.repeat(np.repeat(coarse, block, axis=0), block, axis=1)[:h, :w]
    out = np.where(unknown[..., None], np.clip(up, 0, 255), out)
    return out.astype(np.uint8)


def _rim(rgb: np.ndarray, alpha: np.ndarray, amount: float) -> np.ndarray:
    """Darken the innermost opaque ring by `amount` toward ink (alpha untouched)."""
    solid = alpha >= 250
    erode = solid.copy()
    h, w = solid.shape
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        shifted = np.zeros_like(solid)
        ys = slice(max(dy, 0), h + min(dy, 0))
        yd = slice(max(-dy, 0), h + min(-dy, 0))
        xs = slice(max(dx, 0), w + min(dx, 0))
        xd = slice(max(-dx, 0), w + min(-dx, 0))
        shifted[yd, xd] = solid[ys, xs]
        erode &= shifted
    band = solid & ~erode
    out = rgb.copy()
    out[band] = out[band] * (1.0 - amount) + INK * amount
    return out


def grade(rgb_u8: np.ndarray, alpha_u8: np.ndarray | None, params=None) -> np.ndarray:
    """Return the graded RGB (uint8), same HxWx3 shape.  Alpha is never touched."""
    p = PARAMS if params is None else params
    rgb = rgb_u8.astype(np.float32) / 255.0

    # 1. Blues: rotate hue toward sea turquoise, then desaturate (heaviest in the
    #    cyan/blue arc).  Greys have no hue and pass through untouched.
    hue = _hue(rgb)
    hue_w = _hue_weight(rgb)
    if float(p["blue_rot"]):
        target = float(p["blue_hue"])
        delta = (target - hue + 180.0) % 360.0 - 180.0
        hue = (hue + hue_w * float(p["blue_rot"]) * delta) % 360.0
    sat_mul = float(p["sat"]) - (float(p["sat"]) - float(p["blue_sat"])) * hue_w
    sat_new = np.clip(_sat(rgb) * sat_mul, 0.0, 1.0)
    cap = float(p.get("blue_cap", 1.0))
    if cap < 1.0:
        sat_new = sat_new + (np.minimum(sat_new, cap) - sat_new) * hue_w
    rgb = _from_hsv(hue, sat_new, rgb.max(axis=-1))

    # 2. Warm white balance, then the cream ceiling (white point).  Both are
    #    withheld from the turquoise arc: cutting blue there would turn water and
    #    pale-blue hair into grey-green.
    # The hold is for *pale* blues (hair, mist, distant haze) that would go grey.
    # A vivid source sky must still receive the full cream white point.
    pale = np.clip((float(p.get("blue_pale", 0.45)) - _sat(rgb)) / 0.35, 0.0, 1.0)
    hold = (_hue_weight(rgb) * float(p["blue_hold"]) * pale)[..., None]
    wb_full = np.asarray(p["wb"], dtype=np.float32)
    ceil_full = np.asarray(p["ceiling"], dtype=np.float32)
    wb = wb_full + hold * (1.0 - wb_full)
    ceil = ceil_full + hold * (1.0 - ceil_full)
    rgb = rgb * wb * ceil

    # 3. Ink contrast: an S-curve on luma, chroma ratios preserved.
    strength = float(p["contrast"])
    if strength:
        lum = np.clip(_luma(rgb), 0.0, 1.0)
        s = 2.0 * lum - 1.0
        curved = np.clip(lum + strength * s * (1.0 - np.abs(s)), 0.0, 1.0)
        scale = np.where(lum > 1e-4, curved / np.maximum(lum, 1e-4), 1.0)
        rgb = rgb * scale[..., None]

    # 4. Deep shadows drift toward ink brown rather than neutral black.
    shadow = float(p["shadow_ink"])
    if shadow:
        lum = np.clip(_luma(rgb), 0.0, 1.0)
        w = (1.0 - _smoothstep(0.0, 0.22, lum)) * shadow
        rgb = rgb * (1.0 - w[..., None]) + INK * w[..., None]

    # 5. Paper grain, tiled and seeded.
    h, w_px = rgb.shape[:2]
    rgb = rgb * (1.0 + _paper(h, w_px)[..., None])

    # 6. Guard against the classic blue->green drift: inside the turquoise arc the
    #    blue channel may not fall below green, so tinted whites read teal, never
    #    sage.  Weighted by the same arc so other hues are untouched.
    if float(p.get("blue_floor", 0.0)):
        w_arc = (hue_w * float(p["blue_floor"]))[..., None]
        floor = np.maximum(rgb[..., 2], rgb[..., 1] * 0.995)[..., None]
        rgb[..., 2:3] += (floor - rgb[..., 2:3]) * w_arc
    rgb = np.clip(rgb, 0.0, 1.0)

    out = (rgb * 255.0 + 0.5).astype(np.uint8)

    if alpha_u8 is not None:
        out = _fill_border(out, alpha_u8, int(p["bleed_px"]))
        out = _rim(out, alpha_u8, float(p["rim"]))
    return out


# ------------------------------------------------------------------------ encode


def encode(arr: np.ndarray, alpha: np.ndarray | None, quality: int) -> bytes:
    mode = "RGBA" if alpha is not None else "RGB"
    frame = np.dstack([arr, alpha]) if alpha is not None else arr
    img = Image.fromarray(frame, mode)
    from io import BytesIO

    buf = BytesIO()
    img.save(buf, "WEBP", quality=int(quality), method=6)
    return buf.getvalue()


def grade_file(src: Path, setdef: Set) -> tuple[bytes, dict]:
    im = Image.open(src)
    im.load()
    alpha = None
    if im.mode in ("RGBA", "LA", "PA"):
        rgba = np.asarray(im.convert("RGBA"), dtype=np.uint8)
        rgb_in, alpha = rgba[..., :3], rgba[..., 3]
    else:
        rgb_in = np.asarray(im.convert("RGB"), dtype=np.uint8)
    graded = grade(rgb_in, alpha)
    limit = src.stat().st_size
    quality = setdef.quality
    data = b""
    used = quality
    for step in (0, 4, 8, 12, 18):
        used = max(quality - step, 60)
        data = encode(graded, alpha, used)
        if len(data) <= limit * 1.005:
            break
    return data, {
        "quality": used,
        "before": limit,
        "after": len(data),
        "size": list(im.size),
        "alpha": alpha is not None,
        "sha_before": hashlib.sha256(src.read_bytes()).hexdigest()[:12],
        "sha_after": hashlib.sha256(data).hexdigest()[:12],
    }


# ------------------------------------------------------------------------ source


def ensure_source(only: Set | None = None) -> int:
    """Mirror the shipped originals into art/source exactly once."""
    copied = 0
    for setdef in SETS:
        if only is not None and setdef is not only:
            continue
        dst_dir = SOURCE / setdef.rel
        dst_dir.mkdir(parents=True, exist_ok=True)
        for src in sorted((TARGET / setdef.rel).glob("*.webp")):
            if src.stem in SKIP_STEMS:
                continue
            dst = dst_dir / src.name
            if dst.exists():
                continue
            shutil.copy2(src, dst)
            copied += 1
    return copied


def iter_sources(setdef: Set):
    for src in sorted((SOURCE / setdef.rel).glob("*.webp")):
        if src.stem in SKIP_STEMS:
            continue
        yield src, TARGET / setdef.rel / src.name


# -------------------------------------------------------------------------- runs


def run_sample() -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    ensure_source()
    rows = []
    sprites: list[tuple[str, Image.Image, Image.Image]] = []
    events: list[tuple[str, Image.Image, Image.Image]] = []
    for name in SAMPLES_CHARS:
        for suffix in ("", "_joy", "_sad"):
            src = SOURCE / "chars" / f"{name}{suffix}.webp"
            if not src.exists():
                continue
            data, meta = grade_file(src, SET_BY_NAME["chars"])
            out = TMP / f"sample_chars_{name}{suffix}.webp"
            out.write_bytes(data)
            rows.append({"file": f"chars/{name}{suffix}.webp", **meta})
            if not suffix:
                sprites.append(
                    (
                        name,
                        _fit(Image.open(src).convert("RGBA"), (230, 286)),
                        _fit(Image.open(out).convert("RGBA"), (230, 286)),
                    )
                )
    for name in SAMPLES_EVENTS:
        src = SOURCE / "events" / f"{name}.webp"
        if not src.exists():
            print(f"  (missing sample event {name})")
            continue
        data, meta = grade_file(src, SET_BY_NAME["events"])
        out = TMP / f"sample_events_{name}.webp"
        out.write_bytes(data)
        rows.append({"file": f"events/{name}.webp", **meta})
        events.append((name, _fit(Image.open(src), (360, 203)), _fit(Image.open(out), (360, 203))))
    (TMP / "sample_report.json").write_text(json.dumps(rows, indent=1), encoding="utf-8")
    _pair_sheet(sprites, TMP / "sheet_sample_sprites.png", 230, 286, 3)
    _pair_sheet(events, TMP / "sheet_sample_events.png", 360, 203, 2)
    # 3x silhouette zoom on paper: any green/chroma fringe from the cut shows here.
    edges = []
    for name in ("wukong", "alice", "mermaid"):
        src = Image.open(TMP / f"sample_chars_{name}.webp").convert("RGBA")
        org = Image.open(SOURCE / "chars" / f"{name}.webp").convert("RGBA")
        w, h = org.size
        box = (int(w * 0.28), int(h * 0.70), int(w * 0.28) + 96, int(h * 0.70) + 76)
        edges.append((f"{name} 3x", org.crop(box), src.crop(box)))
    _pair_sheet(edges, TMP / "sheet_sample_edges.png", 288, 228, 3, zoom=3.0)

    total_b = sum(r["before"] for r in rows)
    total_a = sum(r["after"] for r in rows)
    print(f"sample: {len(rows)} files  {total_b} -> {total_a} bytes ({(total_a/total_b-1)*100:+.1f}%)")
    for r in rows:
        if r["before"] != r["after"]:
            print(
                f"  {r['file']:52s} {r['before']:>7d} -> {r['after']:>7d} "
                f"({r['after']/r['before']-1:+.0%}) q{r['quality']}"
            )


def run_all(only: Set | None) -> None:
    ensure_source(only)
    summary = {}
    used_sets = (only,) if only is not None else SETS
    for setdef in used_sets:
        files = list(iter_sources(setdef))
        if not files:
            print(f"{setdef.name}: no sources in art/source/{setdef.rel}")
            continue
        before = after = 0
        downgraded = 0
        t0 = time.time()
        for i, (src, dst) in enumerate(files, 1):
            data, meta = grade_file(src, setdef)
            dst.write_bytes(data)
            before += meta["before"]
            after += meta["after"]
            if meta["quality"] != setdef.quality:
                downgraded += 1
            if i % 40 == 0 or i == len(files):
                print(f"  {setdef.name}: {i}/{len(files)}", flush=True)
        summary[setdef.name] = {
            "files": len(files),
            "before": before,
            "after": after,
            "downgraded": downgraded,
            "seconds": round(time.time() - t0, 1),
        }
        print(
            f"{setdef.name}: {len(files)} files  {before/1e6:.3f} MB -> {after/1e6:.3f} MB "
            f"({(after/before-1)*100:+.1f}%)  q-fallback {downgraded}  {summary[setdef.name]['seconds']}s"
        )
    (TMP / "report.json").write_text(json.dumps(summary, indent=1), encoding="utf-8")
    tb = sum(v["before"] for v in summary.values())
    ta = sum(v["after"] for v in summary.values())
    print(f"TOTAL {tb} -> {ta} bytes ({(ta/tb-1)*100:+.1f}%)")


def run_verify() -> int:
    """Re-runnable, alpha-exact, halo-free, same size, smaller bytes.

    One fresh grading pass is compared byte-for-byte with what is on disk, which is
    exactly what "run it again" does; every 20th file is graded twice inside the
    process too, to prove the transform itself is deterministic.
    """
    ensure_source()
    fails: list[str] = []
    checked = 0
    totals: dict[str, dict[str, int]] = {}
    for setdef in SETS:
        for i, (src, dst) in enumerate(iter_sources(setdef)):
            if not dst.exists():
                fails.append(f"missing output {dst}")
                continue
            data, meta = grade_file(src, setdef)
            if dst.read_bytes() != data:
                fails.append(f"stale output {dst} (rerun --stage all)")
            if i % 20 == 0:
                again, _ = grade_file(src, setdef)
                if again != data:
                    fails.append(f"non-deterministic {src}")
            with Image.open(src) as s, Image.open(dst) as d:
                if s.size != d.size:
                    fails.append(f"size changed {dst} {s.size}->{d.size}")
                if s.mode in ("RGBA", "LA", "PA"):
                    sa = np.asarray(s.convert("RGBA"))[..., 3]
                    da_rgb = np.asarray(d.convert("RGBA"))
                    da = da_rgb[..., 3]
                    if not np.array_equal(sa, da):
                        fails.append(f"alpha drift {dst}")
                    outside = da == 0
                    if outside.any():
                        # The cut-out left pure chroma key (#00ff00-ish) outside the
                        # silhouette; any survivor would fringe on older compositors.
                        px = da_rgb[outside][:, :3].astype(int)
                        key = (px[:, 1] > 200) & (px[:, 0] < 40) & (px[:, 2] < 40)
                        if key.any():
                            fails.append(f"chroma-key green left outside {dst} ({int(key.sum())} px)")
            if meta["after"] > meta["before"]:
                fails.append(f"grew {dst} {meta['before']}->{meta['after']}")
            row = totals.setdefault(setdef.name, {"files": 0, "before": 0, "after": 0})
            row["files"] += 1
            row["before"] += meta["before"]
            row["after"] += meta["after"]
            checked += 1
    TMP.mkdir(parents=True, exist_ok=True)
    (TMP / "report.json").write_text(json.dumps(totals, indent=1), encoding="utf-8")
    for name, row in totals.items():
        print(
            f"  {name:10s} {row['files']:4d} files  {row['before']/1e6:7.3f} MB -> "
            f"{row['after']/1e6:7.3f} MB ({(row['after']/row['before']-1)*100:+5.1f}%)"
        )
    tb = sum(r["before"] for r in totals.values())
    ta = sum(r["after"] for r in totals.values())
    print(f"  {'TOTAL':10s} {sum(r['files'] for r in totals.values()):4d} files  "
          f"{tb/1e6:7.3f} MB -> {ta/1e6:7.3f} MB ({(ta/tb-1)*100:+5.1f}%)")
    print(f"verify: {checked} files, {len(fails)} problems")
    for f in fails[:20]:
        print("  FAIL", f)
    return 1 if fails else 0


# ------------------------------------------------------------------------ sheets


def _label(draw: ImageDraw.ImageDraw, xy: tuple[int, int], text: str, fill=(43, 33, 24)) -> None:
    try:
        font = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSans.ttf", 13)
    except OSError:
        font = ImageFont.load_default()
    draw.text(xy, text, fill=fill, font=font)


def _pair_sheet(items, out: Path, cell_w: int, cell_h: int, cols: int, zoom: float = 1.0) -> None:
    rows = (len(items) + cols - 1) // cols
    pad = 10
    cw = cell_w * 2 + pad * 3
    ch = cell_h + 26
    sheet = Image.new("RGB", (cols * cw, rows * ch), CREAM)
    draw = ImageDraw.Draw(sheet)
    for i, (name, before, after) in enumerate(items):
        ox = (i % cols) * cw + pad
        oy = (i // cols) * ch + 20
        for j, im in enumerate((before, after)):
            frame = im.copy()
            if frame.mode == "RGBA":
                if zoom != 1.0:
                    frame = frame.resize(
                        (int(frame.width * zoom), int(frame.height * zoom)), Image.LANCZOS
                    )
                sheet.paste(frame, (ox + j * (cell_w + pad), oy), frame)
            else:
                frame = frame.convert("RGB")
                if zoom != 1.0:
                    frame = frame.resize(
                        (int(frame.width * zoom), int(frame.height * zoom)), Image.LANCZOS
                    )
                sheet.paste(frame, (ox + j * (cell_w + pad), oy))
        _label(draw, (ox, oy - 16), f"{name}   before | after")
    sheet.save(out)
    print(f"  {out.relative_to(ROOT)} {sheet.size}")


def _fit(im: Image.Image, box: tuple[int, int]) -> Image.Image:
    im = im.copy()
    im.thumbnail(box, Image.LANCZOS)
    return im


def run_sheets() -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    # sprites: 342x425-ish, pair side by side at 2/3 scale
    items = []
    for name in SAMPLES_CHARS:
        src = SOURCE / "chars" / f"{name}.webp"
        out = TARGET / "chars" / f"{name}.webp"
        b = _fit(Image.open(src).convert("RGBA"), (230, 286))
        a = _fit(Image.open(out).convert("RGBA"), (230, 286))
        items.append((name, b, a))
    _pair_sheet(items, TMP / "sheet_sprites.png", 230, 286, 3)

    items = []
    for name in SAMPLES_EVENTS:
        src = SOURCE / "events" / f"{name}.webp"
        out = TARGET / "events" / f"{name}.webp"
        if not out.exists():
            continue
        items.append(
            (name, _fit(Image.open(src), (360, 203)), _fit(Image.open(out), (360, 203)))
        )
    _pair_sheet(items, TMP / "sheet_events.png", 360, 203, 2)

    # edge zoom: sprite head/bottom silhouette at 3x on paper, to check the fringe.
    items = []
    for name in ("wukong", "alice", "mermaid"):
        src = Image.open(SOURCE / "chars" / f"{name}.webp").convert("RGBA")
        out = Image.open(TARGET / "chars" / f"{name}.webp").convert("RGBA")
        w, h = src.size
        box = (int(w * 0.30), int(h * 0.72), int(w * 0.30) + 90, int(h * 0.72) + 70)
        items.append((f"{name} 3x", src.crop(box), out.crop(box)))
    _pair_sheet(items, TMP / "sheet_edges.png", 270, 210, 3, zoom=3.0)

    run_audit()


def run_audit() -> None:
    """One sheet per graded set, after only, to eyeball consistency across the whole set."""
    TMP.mkdir(parents=True, exist_ok=True)
    for setdef in SETS:
        files = sorted((TARGET / setdef.rel).glob("*.webp"))
        if not files:
            continue
        thumb = (150, 150) if setdef.name != "events" else (240, 135)
        cols = 8
        rows = (len(files) + cols - 1) // cols
        cell_w, cell_h = thumb[0] + 8, thumb[1] + 20
        sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), CREAM)
        draw = ImageDraw.Draw(sheet)
        for i, f in enumerate(files):
            im = Image.open(f)
            had_alpha = im.mode in ("RGBA", "LA", "PA")
            im = im.convert("RGBA" if had_alpha else "RGB")
            im.thumbnail(thumb, Image.LANCZOS)
            x = (i % cols) * cell_w
            y = (i // cols) * cell_h
            sheet.paste(im, (x + 4, y + 16), im if had_alpha else None)
            _label(draw, (x + 4, y + 2), f.stem[:24])
        sheet.save(TMP / f"audit_{setdef.name}.png")
        print(f"  .tmp/artharmonize/audit_{setdef.name}.png {sheet.size} {len(files)} files")


# -------------------------------------------------------------------------- main


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--stage", choices=("sample", "all"), help="grade sample files or everything")
    ap.add_argument("--only", help="limit --stage all to one set: " + ", ".join(SET_BY_NAME))
    ap.add_argument("--sheets", action="store_true", help="write before/after contact sheets")
    ap.add_argument("--audit", action="store_true", help="write one sheet per graded set")
    ap.add_argument("--verify", action="store_true", help="determinism/alpha/size checks")
    ap.add_argument("--source", action="store_true", help="only mirror originals into art/source")
    ap.add_argument(
        "--skip-events",
        type=Path,
        help="extra file of stems to exclude (one per line), on top of tools/art/harmonize_skip.txt",
    )
    args = ap.parse_args()
    extra = load_skips(args.skip_events)
    if extra:
        print(f"skip list: +{extra} stems from {args.skip_events}")

    only = None
    if args.only:
        if args.only not in SET_BY_NAME:
            ap.error(f"unknown set {args.only}")
        only = SET_BY_NAME[args.only]

    if args.source:
        n = ensure_source(only)
        print(f"art/source: {n} file(s) copied")
    if args.stage == "sample":
        run_sample()
    if args.stage == "all":
        run_all(only)
    if args.sheets:
        run_sheets()
    if args.audit:
        run_audit()
    if args.verify:
        return run_verify()
    if not any((args.stage, args.sheets, args.audit, args.verify, args.source)):
        ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
