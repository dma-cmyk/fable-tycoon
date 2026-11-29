#!/usr/bin/env python3
"""Generate the paper-stock textures for the "satirical newspaper" theme.

Outputs (all small, tileable, served from /assets/ui/):
  paper-grain.webp   160x160 fibrous grain, transparent, tiled over cream surfaces
  paper-mottle.webp  256x256 soft blotches at very low alpha, tiled behind sheets
  paper-fibre.webp   256x64  long fibres for ruled header strips

Re-run:  python3 tools/gen-paper-assets.py
Requires Pillow (python3 -m pip install --user pillow).
"""
from pathlib import Path
import random

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "assets" / "ui"


def dot(img: Image.Image, x: int, y: int, alpha: int, rgb: tuple[int, int, int]) -> None:
    """Draw a wrap-around pixel so the tile has no seam."""
    w, h = img.size
    for dx in (0, -w, w):
        for dy in (0, -h, h):
            px, py = x + dx, y + dy
            if 0 <= px < w and 0 <= py < h:
                img.putpixel((px, py), (*rgb, alpha))


def grain(size: int = 160, seed: int = 11) -> Image.Image:
    random.seed(seed)
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # Fine dark fibre flecks: the ink fibre that shows through cheap newsprint.
    for _ in range(int(size * size * 0.16)):
        x, y = random.randrange(size), random.randrange(size)
        dot(img, x, y, random.randint(3, 11), (61, 45, 27))
    # A few warm white flecks so the sheet is not uniformly dirty.
    for _ in range(int(size * size * 0.05)):
        x, y = random.randrange(size), random.randrange(size)
        dot(img, x, y, random.randint(4, 12), (255, 251, 238))
    # Short fibres (2-4 px) — the streaks that read as laid paper.
    for _ in range(size * 2):
        x, y = random.randrange(size), random.randrange(size)
        length = random.randint(2, 4)
        alpha = random.randint(4, 10)
        for i in range(length):
            dot(img, (x + i) % size, y, alpha, (74, 55, 32))
    # A handful of darker specks for the "letterpress grit" accent.
    for _ in range(size // 3):
        x, y = random.randrange(size), random.randrange(size)
        dot(img, x, y, random.randint(14, 26), (52, 38, 22))
    return img


def mottle(size: int = 256, seed: int = 5) -> Image.Image:
    """Low-frequency cloudiness, kept at low alpha so tiling is invisible."""
    random.seed(seed)
    small = Image.new("L", (8, 8), 0)
    for y in range(8):
        for x in range(8):
            small.putpixel((x, y), random.randint(0, 255))
    # Wrap the low-res mask so the upscaled tile is seamless.
    wide = Image.new("L", (10, 8), 0)
    wide.paste(small, (1, 0))
    wide.paste(small.crop((0, 0, 1, 8)), (0, 0))
    wide.paste(small.crop((7, 0, 8, 8)), (9, 0))
    tall = Image.new("L", (10, 10), 0)
    tall.paste(wide, (0, 1))
    tall.paste(wide.crop((0, 0, 10, 1)), (0, 0))
    tall.paste(wide.crop((0, 7, 10, 8)), (0, 9))
    blur = tall.crop((1, 1, 9, 9)).resize((size, size), Image.BICUBIC).filter(ImageFilter.GaussianBlur(size / 24))
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = img.load()
    for y in range(size):
        for x in range(size):
            v = blur.getpixel((x, y))
            # Only the darker half of the cloud is used, at <= 5% alpha.
            a = int(max(0, 128 - v) * 0.10)
            if a:
                px[x, y] = (122, 96, 58, a)
    return img


def fibre(size: tuple[int, int] = (256, 64), seed: int = 3) -> Image.Image:
    random.seed(seed)
    w, h = size
    img = Image.new("RGBA", size, (0, 0, 0, 0))
    for _ in range(340):
        y = random.randrange(h)
        x = random.randrange(w)
        length = random.randint(6, 40)
        alpha = random.randint(3, 9)
        for i in range(length):
            img.putpixel(((x + i) % w, y), (70, 51, 29, alpha))
    return img


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [
        ("paper-grain.webp", grain(), 62),
        ("paper-mottle.webp", mottle(), 70),
        ("paper-fibre.webp", fibre(), 68),
    ]
    for name, image, quality in jobs:
        path = OUT / name
        image.save(path, "WEBP", quality=quality, method=6, alpha_quality=90)
        print(f"{name}: {image.size[0]}x{image.size[1]} {path.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
