#!/usr/bin/env python3
"""Builds the report 129 comparison images: mockup crop / before / after.

Run with the repo venv: `.tmp/venv/bin/python tools/art/map_look_compare.py`
Writes into ~/ドキュメント/サブエージェント報告書/グローバル寓話大富豪/129_地図の作り込み/.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = Path.home() / "ドキュメント/サブエージェント報告書/グローバル寓話大富豪/129_地図の作り込み"
NOW = ROOT / ".tmp/e2e/report129"
BEFORE = ROOT / ".tmp/e2e/report121"
MOCK = ROOT / ".tmp/lookdev"
PAPER = (243, 233, 210)
INK = (43, 33, 24)
FONT = "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf"
WIDTH = 1280


def label(draw, xy, text, size=18):
    draw.text(xy, text, fill=INK, font=ImageFont.truetype(FONT, size))


def mock_crop(width: int) -> Image.Image:
    """The map plate of the PC mockup, scaled to `width`."""
    mpc = Image.open(MOCK / "M_pc.png").convert("RGB")
    crop = mpc.crop((300, 105, 1640, 800))
    return crop.resize((width, round(crop.height * width / crop.width)), Image.LANCZOS)


def panel(title: str, path: Path, width: int) -> tuple[str, Image.Image] | None:
    if not path.exists():
        return None
    im = Image.open(path).convert("RGB")
    scale = width / im.width
    return title, im.resize((width, round(im.height * scale)), Image.LANCZOS)


def compose(name: str, rows: list[list[tuple[str, Image.Image]]], gap=10, pad=14, head=22) -> None:
    """Stack rows of labelled panels; each row is laid out side by side."""
    widths = [sum(im.width for _, im in row) + gap * (len(row) - 1) for row in rows]
    width = max(widths) + pad * 2
    height = pad + sum(max(im.height for _, im in row) + head + gap for row in rows)
    out = Image.new("RGB", (width, height), PAPER)
    draw = ImageDraw.Draw(out)
    y = pad
    for row in rows:
        x = pad
        h = max(im.height for _, im in row)
        for title, im in row:
            label(draw, (x, y), title)
            out.paste(im, (x, y + head))
            x += im.width + gap
        y += h + head + gap
    out.save(OUT / name)
    print(name, out.size)


def two_up(name: str, left: tuple[str, Path], right: tuple[str, Path], mock: bool) -> None:
    rows: list[list[tuple[str, Image.Image]]] = []
    if mock:
        rows.append([("見本 M_pc.png（地図部分）", mock_crop(WIDTH - 28))])
    half = (WIDTH - 28 - 10) // 2
    panels = [panel(t, p, half) for t, p in (left, right)]
    rows.append([p for p in panels if p])
    compose(name, rows)


def main() -> None:
    two_up(
        "compare-pacific.png",
        ("変更前（報告 121）", BEFORE / "quiet-pc1280-pacific.png"),
        ("変更後（報告 129）", NOW / "after-pc1280-pacific.png"),
        mock=True,
    )
    # The east-asia camera moved in 129, so there is no matching 121 frame: show the mockup
    # and the new shot, and keep the before/after pairs to the cameras that did not move.
    compose(
        "compare-east-asia.png",
        [
            [("見本 M_pc.png（地図部分）", mock_crop(WIDTH - 28))],
            [panel("変更後（報告 129・PC 1280）", NOW / "after-pc1280-east-asia.png", WIDTH - 28)],
        ],
    )
    two_up(
        "compare-close.png",
        ("変更前（報告 121・拡大）", BEFORE / "quiet-pc1280-close.png"),
        ("変更後（報告 129・拡大）", NOW / "after-pc1280-close.png"),
        mock=False,
    )
    # Same story as east-asia: the arid camera moved, so this one is an after-only plate.
    compose(
        "compare-close-arid.png",
        [[panel("変更後（報告 129・乾燥帯）", NOW / "after-pc1280-close-arid.png", WIDTH - 28)]],
    )
    # Phone: 720x1496 each; half scale side by side keeps the comparison on one screen.
    # The phone cameras also moved between 121 and 129; show both new views at native size.
    compose(
        "compare-phone.png",
        [[
            panel("報告 129・SO-53C 東アジア", NOW / "after-so53c-east-asia.png", 360),
            panel("報告 129・SO-53C 乾燥帯", NOW / "after-so53c-close-arid.png", 360),
        ]],
    )
    # Send-back 4: current land colour vs the warm `?warmland=1` variant, same camera.
    compose(
        "warm-pc1280-east-asia.png",
        [[
            panel("CURRENT (default)", NOW / "after-pc1280-east-asia.png", 630),
            panel("WARM (?warmland=1)", NOW / "warm-pc1280-east-asia.png", 630),
        ]],
    )
    compose(
        "warm-pc1920-europe.png",
        [[
            panel("CURRENT (default)", NOW / "after-pc1920-europe.png", 630),
            panel("WARM (?warmland=1)", NOW / "warm-pc1920-europe.png", 630),
        ]],
    )
    compose(
        "warm-so53c-east-asia.png",
        [[
            panel("CURRENT (default)", NOW / "after-so53c-east-asia.png", 360),
            panel("WARM (?warmland=1)", NOW / "warm-so53c-east-asia.png", 360),
        ]],
    )
    compose(
        "compare-phone-pacific.png",
        [[
            panel("報告 129・SO-53C 太平洋", NOW / "after-so53c-pacific.png", 360),
            panel("報告 129・SO-53C 乾燥帯", NOW / "after-so53c-close-arid.png", 360),
        ]],
    )


if __name__ == "__main__":
    main()