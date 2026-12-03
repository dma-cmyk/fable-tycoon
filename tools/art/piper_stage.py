#!/usr/bin/env python3
"""Collector stage art pipeline (report 168).

The collector's stage scenes are not `events.json` entries: they are the two code-defined
events (示談 / 物件没収) and the PiperShow overlays (ルーレット / 大災害 / 善行). They are drawn
on the same 2x2 Codex sheets as the event art and cut to 800x450 webp by the same geometry.

Usage:
  python3 tools/art/piper_stage.py sheets     # write art/piper_jobs.json (2 sheets of 4)
  python3 tools/art/gen_codex.py --jobs art/piper_jobs.json piper_01
  python3 tools/art/piper_stage.py cut [piper_01 ...]
  python3 tools/art/piper_stage.py contact
  python3 tools/art/piper_stage.py status

Generation goes through `gen_codex.py`, so every run is logged to `art/log.jsonl` with its
thread id and usage, and a usage limit stops the pipeline before a wasted retry.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import event_art as ea  # noqa: E402  (shares the grid prompt, crop, grade and cut geometry)

ROOT = ea.ROOT
MANIFEST = ROOT / "tools/art/piper_stage.json"
JOBS = ROOT / "art/piper_jobs.json"
RAW = ea.RAW
OUT = ea.OUT
MAX_BYTES = 100 * 1024


def load() -> dict:
    return json.loads(MANIFEST.read_text())


def save(data: dict) -> None:
    MANIFEST.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")


def cmd_sheets() -> None:
    data = load()
    rows = data["rows"]
    jobs = []
    for sheet_id in sorted({row["sheet"] for row in rows}):
        sheet_rows = sorted([r for r in rows if r["sheet"] == sheet_id], key=lambda r: r["slot"])
        refs = [ea.style_ref(data, "chibi")]
        for level in ("piper1", "piper2", "piper3"):
            refs.append(f"public/assets/npcs/{level}.webp")
        for row in sheet_rows:
            for path in row.get("refs", []):
                if path not in refs:
                    refs.append(path)
        legend = [f"参照画像 1 = {data['legend']['1']}"]
        for index, path in enumerate(refs[1:], start=2):
            if index <= 4:
                legend.append(f"参照画像 {index} = {data['legend'][str(index)]}")
            else:
                legend.append(f"参照画像 {index} = {ea.char_name(path)}（このキャラクターはこの見た目のまま描く）。")
        panels = []
        for row in sheet_rows:
            ref_no = {path: index for index, path in enumerate(refs, start=1)}
            panels.append(ea.panel_brief(row, data, ref_no))
        prompt = (
            "# 参照画像の割り当て\n" + "\n".join(legend) + "\n\n"
            f"# 共通の絵柄（4 枚すべてに適用）\n{data['styles']['chibi']}\n\n"
            "# 各パネル\n" + "\n\n".join(panels)
        )
        jobs.append(
            {
                "id": sheet_id,
                "style": ea.SHEET_GRID,
                "prompt": prompt,
                "refs": refs,
                "style_kind": "chibi",
                "events": [r["eventId"] for r in sheet_rows],
            }
        )
    JOBS.write_text(json.dumps(jobs, ensure_ascii=False, indent=1) + "\n")
    print(f"{len(jobs)} sheet jobs -> {JOBS.relative_to(ROOT)}")


def _save(panel: Image.Image, dst: Path) -> None:
    panel = ea.crop_169(panel).resize((ea.PANEL_W, ea.PANEL_H), Image.LANCZOS)
    panel = ea.grade(panel)
    dst.parent.mkdir(parents=True, exist_ok=True)
    for quality in (82, 78, 74, 70, 66, 62):
        panel.save(dst, "WEBP", quality=quality, method=6)
        if dst.stat().st_size <= MAX_BYTES:
            return
    print(f"WARN {dst.name} is still {dst.stat().st_size // 1024} KB")


def cmd_cut(only: list[str], out_dir: Path | None = None) -> None:
    data = load()
    rows = data["rows"]
    out = out_dir or OUT
    mark_done = out_dir is None
    cut = 0
    for sheet_id in sorted({r["sheet"] for r in rows}):
        if only and sheet_id not in set(only):
            continue
        src = RAW / f"{sheet_id}.png"
        if not src.exists():
            print(f"missing {src.relative_to(ROOT)} (run gen_codex first)")
            continue
        img = Image.open(src).convert("RGB")
        x, y = ea.find_split(np.asarray(img))
        boxes = {
            1: (0, 0, x, y),
            2: (x, 0, img.size[0], y),
            3: (0, y, x, img.size[1]),
            4: (x, y, img.size[0], img.size[1]),
        }
        for row in sorted([r for r in rows if r["sheet"] == sheet_id], key=lambda r: r["slot"]):
            dst = out / f"{row['eventId']}.webp"
            _save(ea.trim_borders(img.crop(boxes[row["slot"]])), dst)
            if mark_done:
                row["status"] = "done"
                row["output"] = str(dst.relative_to(ROOT))
                row.setdefault("generator", "codex")
            cut += 1
            print(f"cut {row['eventId']} <- {sheet_id} slot {row['slot']}")
    save(data)
    print(f"{cut} panels cut")


def cmd_contact() -> None:
    data = load()
    rows = [r for r in data["rows"] if r.get("status") == "done"]
    if not rows:
        print("no cut images")
        return
    cols = 4
    thumb_w, thumb_h = 400, 225
    lines = (len(rows) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * thumb_w, lines * thumb_h), (18, 22, 30))
    for index, row in enumerate(rows):
        img = Image.open(ROOT / row["output"]).convert("RGB").resize((thumb_w, thumb_h), Image.LANCZOS)
        sheet.paste(img, ((index % cols) * thumb_w, (index // cols) * thumb_h))
    dst = ROOT / ".tmp/piper-stage/contact.jpg"
    dst.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(dst, "JPEG", quality=82)
    print(f"{dst.relative_to(ROOT)} ({sheet.size[0]}x{sheet.size[1]}, {len(rows)} panels)")


def cmd_status() -> None:
    data = load()
    for row in data["rows"]:
        size = "-"
        path = OUT / f"{row['eventId']}.webp"
        if path.exists():
            size = f"{path.stat().st_size // 1024} KB"
        print(f"{row['eventId']:<16} {row['sheet']} slot {row['slot']} {row.get('status', 'pending'):<8} {size}")


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "status"
    rest = sys.argv[2:]
    if command == "sheets":
        cmd_sheets()
    elif command == "cut":
        out_dir = None
        if "--out" in rest:
            i = rest.index("--out")
            out_dir = ROOT / rest[i + 1]
            del rest[i:i + 2]
        cmd_cut(rest, out_dir=out_dir)
    elif command == "contact":
        cmd_contact()
    elif command == "status":
        cmd_status()
    else:
        sys.exit(f"unknown command {command}")