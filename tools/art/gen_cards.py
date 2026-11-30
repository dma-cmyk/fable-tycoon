#!/usr/bin/env python3
"""Generate card-art sheets (6 illustrations per request) through the Codex CLI.

Usage: python3 tools/art/gen_cards.py [--force] [sheet_id ...]
Reads tools/art/card_jobs.json, writes art/raw/<sheet>.png, appends art/card_log.jsonl and
refreshes tools/art/card_art.json (card id -> sheet, cell, prompt, thread_id, adopted).

One sheet is one image request: a 3x2 grid on chroma green #00FF00. Sheets whose raw PNG
already exists are skipped, so adding new card briefs to card_jobs.json and re-running only
spends requests on the new sheets. `--force` regenerates the named sheets (bad cells).

On the Codex usage limit this exits 2 and leaves the pending sheets recorded in the manifest;
re-running after the window resets resumes exactly there.
"""
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
JOBS = ROOT / "tools/art/card_jobs.json"
MANIFEST = ROOT / "tools/art/card_art.json"
RAW = ROOT / "art/raw"
LOG = ROOT / "art/card_log.jsonl"
GEN = Path.home() / ".codex/generated_images"

PREAMBLE = (
    "画像生成ツールで画像を 1 枚だけ生成してください。シェルコマンドの実行やファイル操作はしないでください。"
    "生成が終わったら「done」とだけ返答してください。\n\n"
    "16:9 の横長画像を 1 枚。\n\n# 生成する画像\n"
)
QUOTA = ("usage limit", "rate limit", "quota", "too many requests", "exhausted")


def load_jobs() -> dict:
    return json.loads(JOBS.read_text())


def load_manifest() -> dict:
    if MANIFEST.exists():
        try:
            return json.loads(MANIFEST.read_text())
        except json.JSONDecodeError:
            pass
    return {"sheets": {}, "cards": {}}


def save_manifest(manifest: dict) -> None:
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n")


BG_HEX = {"green": "#00FF00", "magenta": "#FF00FF"}


def sheet_prompt(jobs: dict, sheet: dict) -> str:
    bg = BG_HEX[sheet.get("bg", "green")]
    lines = [jobs["style"].replace("{bg_hex}", bg), "", "Draw these six (or fewer) motifs in reading order, left to right, top to bottom:"]
    for index, cell in enumerate(sheet["cells"], 1):
        lines.append(f"{index}. {cell['brief']}")
    if len(sheet["cells"]) < 6:
        lines.append(
            f"Cells {len(sheet['cells']) + 1}-6 stay completely empty flat green; draw nothing in them."
        )
    lines.append("Keep every object away from the cell edges; do not let motifs touch or overlap.")
    return "\n".join(lines)


def record(manifest: dict, sheet: dict, prompt: str, thread: str | None, usage: dict | None, secs: int) -> None:
    previous = manifest["sheets"].get(sheet["id"], {})
    if thread is None:
        thread = previous.get("thread_id")
    if usage is None:
        usage = previous.get("usage")
    if not secs:
        secs = previous.get("secs", 0)
    manifest["sheets"][sheet["id"]] = {
        "thread_id": thread,
        "usage": usage,
        "secs": secs,
        "png": f"art/raw/{sheet['id']}.png",
        "bg": sheet.get("bg", "green"),
        "prompt": prompt,
        "cells": [cell["id"] for cell in sheet["cells"]],
    }
    png = RAW / f"{sheet['id']}.png"
    for index, cell in enumerate(sheet["cells"], 1):
        prev = manifest["cards"].get(cell["id"], {})
        manifest["cards"][cell["id"]] = {
            "sheet": sheet["id"],
            "cell": index,
            "brief": cell["brief"],
            "prompt": prompt,
            "thread_id": thread,
            # A regenerated sheet invalidates the earlier cut until cut_cards.py runs again.
            "adopted": bool(prev.get("adopted")) and prev.get("thread_id") == thread and png.exists(),
            "art": f"public/assets/cards/{cell['id']}.webp",
        }
    save_manifest(manifest)


def run_sheet(jobs: dict, sheet: dict, manifest: dict, force: bool) -> None:
    out = RAW / f"{sheet['id']}.png"
    if out.exists() and not force:
        print(f"skip {sheet['id']} (raw exists; --force to regenerate)", flush=True)
        record(manifest, sheet, sheet_prompt(jobs, sheet), manifest["sheets"].get(sheet["id"], {}).get("thread_id"), None, 0)
        return
    prompt = sheet_prompt(jobs, sheet)
    with tempfile.TemporaryDirectory() as tmp:
        cmd = ["codex", "exec", "--skip-git-repo-check", "--json", "--sandbox", "read-only", "-C", tmp]
        for ref in jobs.get("refs", []):
            cmd.append(f"--image={ROOT / ref}")
        cmd.append(PREAMBLE + prompt)
        for attempt in range(2):
            t0 = time.time()
            proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=1200)
            thread = None
            usage = None
            error = None
            for line in proc.stdout.splitlines():
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                kind = ev.get("type")
                if kind == "thread.started":
                    thread = ev.get("thread_id")
                elif kind == "turn.completed":
                    usage = ev.get("usage")
                elif kind in ("error", "turn.failed"):
                    error = ev.get("message") or (ev.get("error") or {}).get("message")
            secs = round(time.time() - t0)
            pngs = sorted((GEN / thread).glob("*.png")) if thread and (GEN / thread).exists() else []
            if pngs:
                shutil.copy(pngs[-1], out)
                record(manifest, sheet, prompt, thread, usage, secs)
                with LOG.open("a") as f:
                    f.write(json.dumps({"sheet": sheet["id"], "thread": thread, "usage": usage,
                                        "secs": secs, "file": str(out.relative_to(ROOT))},
                                       ensure_ascii=False) + "\n")
                print(f"ok {sheet['id']} {thread} {secs}s usage={usage}", flush=True)
                return
            print(f"FAIL {sheet['id']} attempt {attempt}: {error} rc={proc.returncode}", flush=True)
            with LOG.open("a") as f:
                f.write(json.dumps({"sheet": sheet["id"], "thread": thread, "error": error}, ensure_ascii=False) + "\n")
            if error and any(k in error.lower() for k in QUOTA):
                pending = [s["id"] for s in jobs["sheets"] if not (RAW / f"{s['id']}.png").exists()]
                manifest["pending_sheets"] = pending
                manifest["quota"] = error
                save_manifest(manifest)
                sys.exit(f"usage limit: {error}")
    manifest.setdefault("failed_sheets", []).append(sheet["id"])
    save_manifest(manifest)


def main() -> None:
    args = [a for a in sys.argv[1:] if a != "--force"]
    force = "--force" in sys.argv[1:]
    jobs = load_jobs()
    manifest = load_manifest()
    wanted = set(args)
    for sheet in jobs["sheets"]:
        if wanted and sheet["id"] not in wanted:
            continue
        run_sheet(jobs, sheet, manifest, force)
    pending = [s["id"] for s in jobs["sheets"] if not (RAW / f"{s['id']}.png").exists()]
    if "quota" in manifest:
        manifest.pop("quota")
    manifest["pending_sheets"] = pending
    save_manifest(manifest)


if __name__ == "__main__":
    main()