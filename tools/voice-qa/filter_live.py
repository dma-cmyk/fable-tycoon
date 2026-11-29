#!/usr/bin/env python3
"""Drop candidates whose voice hash no longer exists in the current speech data.

When a line is rewritten, its voice hash changes and the clip is regenerated. Judging the old clip
is wasted work, so candidates are filtered against a fresh `--dump-items` right before judging.

Usage:
  node tools/gen-voice.mjs --dump-items=.tmp/voiceqa/items.jsonl
  .tmp/venv/bin/python tools/voice-qa/filter_live.py --candidates .tmp/voiceqa/candidates.jsonl \
      --items .tmp/voiceqa/items.jsonl --out .tmp/voiceqa/candidates-live.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')


def read_jsonl(path: str) -> list[dict]:
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidates', default=os.path.join(QA, 'candidates.jsonl'))
    parser.add_argument('--items', default=os.path.join(QA, 'items.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'candidates-live.jsonl'))
    parser.add_argument('--dropped', default=os.path.join(QA, 'candidates-dropped.jsonl'))
    args = parser.parse_args()

    live = {row['hash']: row for row in read_jsonl(args.items)}
    candidates = read_jsonl(args.candidates)
    keep, drop = [], []
    for row in candidates:
        current = live.get(row['hash'])
        if current is None or current['text'] != row['text']:
            drop.append(row)
        else:
            keep.append(row)

    for path, rows in ((args.out, keep), (args.dropped, drop)):
        with open(path, 'w', encoding='utf-8') as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    # Each judging round re-filters a freshly selected candidate list, so the per-round file above is
    # overwritten. Keep a cumulative log of dropped hashes for the report's coverage numbers.
    cumulative = os.path.join(os.path.dirname(os.path.abspath(args.dropped)), 'dropped-cumulative.jsonl')
    known = set()
    if os.path.exists(cumulative):
        known = {json.loads(line)['hash'] for line in open(cumulative, encoding='utf-8')
                 if line.strip()}
    new_drops = [row for row in drop if row['hash'] not in known]
    if new_drops:
        with open(cumulative, 'a', encoding='utf-8') as handle:
            for row in new_drops:
                handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    print(f'candidates {len(candidates)}: kept {len(keep)}, dropped {len(drop)} '
          f'(hash gone or text rewritten)')
    if drop:
        print('dropped sample:')
        for row in drop[:5]:
            print(f"  {row['hash']} {row['voiceKey']}: {row['text'][:40]}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
