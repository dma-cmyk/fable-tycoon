#!/usr/bin/env python3
"""Pick a hand-checked calibration sample and turn the labels into a CER threshold.

Step 1: build a review sheet (stratified over CER bands) for a human/LLM review pass.
  .tmp/venv/bin/python tools/voice-qa/calibrate.py --scored .tmp/voiceqa/scored.jsonl --sheet
Step 2: after labelling `.tmp/voiceqa/calibration-labels.json` ({hash: "ok"|"misread"}),
  .tmp/venv/bin/python tools/voice-qa/calibrate.py --scored ... --evaluate
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')

BANDS = [(0.0, 0.02), (0.02, 0.05), (0.05, 0.10), (0.10, 0.20), (0.20, 0.35), (0.35, 9.0)]
PER_BAND = 9


def read_jsonl(path: str) -> list[dict]:
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def sheet(rows: list[dict], out: str, candidates_out: str) -> None:
    lines = ['# 読み間違い検出 校正サンプル（CER帯別・各帯から機械的に9件）', '']
    index = 0
    picked: list[dict] = []
    for low, high in BANDS:
        band = [row for row in rows if low <= row['cer'] < high]
        band.sort(key=lambda row: (row['cer'], row['hash']))
        step = max(1, len(band) // PER_BAND)
        sample = band[::step][:PER_BAND]
        lines.append(f'## CER {low:.2f}–{high:.2f}  ({len(band)} clips)')
        for row in sample:
            index += 1
            picked.append(row)
            diff = ' / '.join(f"{d['op']}:{d['expected']}→{d['asr']}" for d in row['diff'][:4])
            lines.append(f"{index}. `{row['hash']}` cer={row['cer']:.3f} — {row['text']}")
            lines.append(f"   ASR: {row['asr']}")
            lines.append(f"   読み差: {diff or '(なし)'}")
        lines.append('')
    open(out, 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    with open(candidates_out, 'w', encoding='utf-8') as handle:
        for row in picked:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')
    print('wrote', out, f'({index} rows)')
    print('wrote', candidates_out, f'({len(picked)} clips for agy judging)')


def evaluate(rows: list[dict], labels_path: str, judged_paths: list[str]) -> None:
    if judged_paths:
        labels = {}
        for path in judged_paths:
            for row in read_jsonl(path):
                # unclear counts as not-flagged: the model could not hear a wrong reading.
                labels[row['hash']] = 'misread' if row['verdict'] == 'misread' else 'ok'
    else:
        labels = json.load(open(labels_path, encoding='utf-8'))
    by_hash = {row['hash']: row for row in rows}
    print(f'labels: {len(labels)} ({sum(1 for v in labels.values() if v == "misread")} misread)')
    print('band              n   precision')
    for low, high in BANDS:
        hashes = [h for h, verdict in labels.items() if verdict in ('ok', 'misread')
                  and low <= by_hash[h]['cer'] < high]
        if not hashes:
            continue
        flagged = [h for h in hashes if labels[h] == 'misread']
        print(f'{low:.2f}–{high:.2f}      {len(hashes):2d}   {len(flagged)}/{len(hashes)}')
    print('threshold sweep (candidate = cer >= t):')
    for threshold in (0.03, 0.05, 0.07, 0.10, 0.12, 0.15, 0.20, 0.25, 0.30):
        selected = [h for h in labels if labels[h] in ('ok', 'misread') and by_hash[h]['cer'] >= threshold]
        hits = [h for h in selected if labels[h] == 'misread']
        precision = len(hits) / len(selected) if selected else float('nan')
        recall = len(hits) / max(1, sum(1 for v in labels.values() if v == 'misread'))
        print(f'  t={threshold:.2f}  selected={len(selected):2d}  precision={precision:.2f}  recall={recall:.2f}')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--scored', default=os.path.join(QA, 'scored.jsonl'))
    parser.add_argument('--sheet', action='store_true')
    parser.add_argument('--evaluate', action='store_true')
    parser.add_argument('--labels', default=os.path.join(QA, 'calibration-labels.json'))
    parser.add_argument('--judged', default='', help='comma-separated judged jsonl files to derive labels from')
    args = parser.parse_args()
    rows = read_jsonl(args.scored)
    if args.sheet:
        sheet(rows, os.path.join(QA, 'calibration-sheet.md'),
              os.path.join(QA, 'calibration-candidates.jsonl'))
    if args.evaluate:
        evaluate(rows, args.labels, [path for path in args.judged.split(',') if path])
    return 0


if __name__ == '__main__':
    sys.exit(main())
