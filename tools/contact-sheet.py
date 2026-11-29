#!/usr/bin/env python3
"""Build review contact sheets from the theme screenshot folders.

    # one sheet per viewport, before|after pairs
    python3 tools/contact-sheet.py \
        --before=.tmp/e2e/report119/before --after=.tmp/e2e/report119/after \
        --out=.tmp/e2e/report119 --prefix=pc --cols=3 --cell=430

    # single-folder sheet
    python3 tools/contact-sheet.py --after=.tmp/e2e/report119/after --out=.tmp/e2e/report119 --prefix=phone

Images are named `<prefix>-<NN-name>.png`; the label under each cell is the screen name.
Requires Pillow.
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

FONT_CANDIDATES = [
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/TTF/DejaVuSans.ttf",
]
PAPER = (243, 233, 210)
INK = (43, 33, 24)
MUTED = (117, 98, 74)
VERM = (156, 42, 29)


def load_font(size: int) -> ImageFont.FreeTypeFont:
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def screens(folder: Path, prefix: str) -> dict[str, Path]:
    found: dict[str, Path] = {}
    for path in sorted(folder.glob(f"{prefix}-*.png")):
        name = path.stem[len(prefix) + 1:]
        found[name] = path
    return found


def fit(path: Path, width: int) -> Image.Image:
    image = Image.open(path).convert("RGB")
    scale = width / image.width
    return image.resize((width, max(1, round(image.height * scale))), Image.LANCZOS)


def sheet(pairs: list[tuple[str, Path | None, Path | None]], out: Path, cols: int, cell: int) -> None:
    label_font = load_font(max(13, cell // 26))
    pad = 14
    lane = cell * (2 if pairs[0][2] else 1)
    rows = (len(pairs) + cols - 1) // cols
    heights = []
    for name, before, after in pairs:
        sample = after or before
        assert sample is not None
        heights.append(fit(sample, cell).height)
    label_h = label_font.size + 10
    cell_h = max(heights) + label_h
    width = cols * (lane + pad) + pad
    height = rows * (cell_h + pad) + pad
    canvas = Image.new("RGB", (width, height), PAPER)
    draw = ImageDraw.Draw(canvas)
    for index, (name, before, after) in enumerate(pairs):
        col = index % cols
        row = index // cols
        x = pad + col * (lane + pad)
        y = pad + row * (cell_h + pad)
        draw.text((x, y), f"{index + 1:02d}  {name}", font=label_font, fill=INK)
        y += label_h
        if before:
            img = fit(before, cell)
            canvas.paste(img, (x, y))
            draw.rectangle((x, y, x + cell - 1, y + img.height - 1), outline=MUTED)
            draw.text((x + 4, y + 3), "BEFORE", font=label_font, fill=VERM)
        if after:
            img = fit(after, cell)
            canvas.paste(img, (x + (cell if before else 0), y))
            draw.rectangle(
                (x + (cell if before else 0), y, x + (cell if before else 0) + cell - 1, y + img.height - 1),
                outline=INK,
            )
            draw.text((x + (cell if before else 0) + 4, y + 3), "AFTER", font=label_font, fill=VERM)
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out, "PNG", optimize=True)
    print(f"{out}: {canvas.width}x{canvas.height} ({len(pairs)} screens)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--before")
    ap.add_argument("--after", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--prefix", required=True)
    ap.add_argument("--cols", type=int, default=3)
    ap.add_argument("--cell", type=int, default=420)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--count", type=int, default=0)
    args = ap.parse_args()

    after_dir = Path(args.after)
    before_dir = Path(args.before) if args.before else None
    afters = screens(after_dir, args.prefix)
    befores = screens(before_dir, args.prefix) if before_dir else {}
    order = sorted(set(befores) | set(afters), key=lambda name: int(re.match(r"(\d+)", name).group(1)))
    if args.start or args.count:
        end = args.start + args.count if args.count else None
        order = order[args.start:end]
    pairs = [(name, befores.get(name), afters.get(name)) for name in order]
    if not pairs:
        raise SystemExit(f"no screenshots for prefix {args.prefix!r} in {after_dir}")
    suffix = "" if not (args.start or args.count) else f"-{args.start}-{args.start + len(pairs) - 1}"
    out = Path(args.out) / f"{args.prefix}-sheet{suffix}.png"
    sheet(pairs, out, args.cols, args.cell)


if __name__ == "__main__":
    main()
