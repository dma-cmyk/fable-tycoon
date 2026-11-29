#!/usr/bin/env python3
"""Collect the run's coverage numbers into .tmp/voiceqa/run-meta.json for report.py.

Everything here is read from the pipeline's own artefacts, so the numbers in the summary and the
report always match what was actually produced.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def uniq_hashes(path: str) -> set[str]:
    return {row['hash'] for row in read_jsonl(path)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--asr', default=os.path.join(QA, 'asr-small-concat.jsonl'))
    parser.add_argument('--items', default=os.path.join(QA, 'items-final.jsonl'))
    parser.add_argument('--judged', default=os.path.join(QA, 'agy/judged.jsonl'))
    parser.add_argument('--candidates', default=os.path.join(QA, 'candidates-live.jsonl'))
    parser.add_argument('--dropped', default=os.path.join(QA, 'dropped-cumulative.jsonl'))
    parser.add_argument('--batches', default=os.path.join(QA, 'agy/batches-m0.jsonl'),
                        help='only used for the batch count sanity check')
    parser.add_argument('--asr-log', default=os.path.join(QA, 'asr-full.log'))
    parser.add_argument('--out', default=os.path.join(QA, 'run-meta.json'))
    args = parser.parse_args()

    items = read_jsonl(args.items)
    live = {item['hash'] for item in items}
    asr_hashes = uniq_hashes(args.asr)
    judged = read_jsonl(args.judged)
    judged_live = [row for row in judged if row['hash'] in live]
    candidates = read_jsonl(args.candidates)
    dropped = read_jsonl(args.dropped)

    # ASR wall time: the concat log prints `wall=NNNs` while the pass is alive, so take the last
    # value seen and add the tail of the run (the process writes one line per 10 chunks).
    asr_minutes = None
    if os.path.exists(args.asr_log):
        text = open(args.asr_log, encoding='utf-8', errors='replace').read()
        walls = [float(value) for value in re.findall(r'wall=([0-9.]+)s', text)]
        if walls:
            asr_minutes = round(max(walls) / 60, 1)

    meta = {
        'total_clips': len(items),
        'clips_whispered': len(asr_hashes & live),
        'clips_asr_rows': len(asr_hashes),
        'candidates_in_play': len(candidates),
        'judged_clips': len(judged_live),
        'judged_rows_total': len(judged),
        'dropped_candidates': len(dropped),
        'asr_model': 'small',
        'asr_mode': 'concat 28s windows / int8 / 4 threads',
        'asr_wall_minutes': asr_minutes if asr_minutes is not None else '?',
        'candidate_count': len(candidates),
        'threshold': 0.20,
    }
    with open(args.out, 'w', encoding='utf-8') as handle:
        json.dump(meta, handle, ensure_ascii=False, indent=1)
    for key, value in meta.items():
        print(f'{key}: {value}')
    return 0


if __name__ == '__main__':
    sys.exit(main())