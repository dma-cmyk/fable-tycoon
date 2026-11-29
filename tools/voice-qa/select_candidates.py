#!/usr/bin/env python3
"""Select the clips worth listening to.

A clip becomes a candidate when either
  * its reading CER is at or above --threshold (calibrated on the hand-checked sample), or
  * its text holds a likely-risky token (ambiguous kanji reading, number with a unit, latin
    letters, katakana proper noun) and whisper's reading differs at all (cer > 0).

The result is ordered so that high-signal categories are judged first, then capped to --max so the
list stays in the "a few hundred" range instead of thousands.

Usage:
  .tmp/venv/bin/python tools/voice-qa/select_candidates.py --scored .tmp/voiceqa/scored.jsonl \
      --threshold 0.08 --out .tmp/voiceqa/candidates.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')


def read_jsonl(path: str) -> list[dict]:
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def priority(row: dict) -> tuple:
    """Lower sorts first: numbers/units, then ambiguous kanji, then anything else."""
    kinds = {token.split(':', 1)[0] for token in row['risky']}
    if 'unit' in kinds or 'numeral' in kinds:
        group = 0
    elif 'ambig' in kinds:
        group = 1
    elif 'latin' in kinds:
        group = 2
    elif 'katakana' in kinds:
        group = 3
    else:
        group = 4
    return (group, -row['cer'])


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--scored', default=os.path.join(QA, 'scored.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'candidates.jsonl'))
    parser.add_argument('--threshold', type=float, required=True)
    parser.add_argument('--max', type=int, default=600)
    parser.add_argument('--reserve', type=int, default=60,
                        help='slots kept for the highest-CER clips that have no risky token')
    args = parser.parse_args()

    rows = read_jsonl(args.scored)
    by_cer = [row for row in rows if row['cer'] >= args.threshold]
    by_risk = [row for row in rows
               if row['cer'] > 0 and row['risky'] and row['cer'] < args.threshold]

    # One clip per (text, voiceKey) pair: identical audio repeated per speaker is still judged,
    # identical text for the same speaker is not.
    seen = set()
    candidates = []
    for row in sorted(by_cer + by_risk, key=priority):
        key = (row['text'], row['voiceKey'])
        if key in seen:
            continue
        seen.add(key)
        candidates.append(row)

    # Reserve a slice for high-CER clips without a risky token: a rare kanji word that whisper heard
    # wrong is still worth one listen even when no rule matched it.
    plain = [row for row in candidates if not row['risky']]
    risky_rows = [row for row in candidates if row['risky']]
    keep_plain = plain[:args.reserve]
    keep_risky = risky_rows[:max(0, args.max - len(keep_plain))]
    candidates = sorted(keep_risky + keep_plain, key=priority)
    truncated = len(risky_rows) - len(keep_risky) + len(plain) - len(keep_plain)

    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in candidates:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    print(f'threshold {args.threshold}: {len(by_cer)} clips at/above, {len(by_risk)} risky-token clips below')
    print(f'candidates written: {len(candidates)} (dropped {truncated} by dedupe/cap, cap {args.max})')
    kinds = Counter()
    for row in candidates:
        for token in row['risky']:
            kinds[token.split(':', 1)[0]] += 1
    print('risky kinds among candidates:', dict(kinds))
    print('groups:', dict(Counter((row['groups'] or ['?'])[0] for row in candidates)))
    print('speakers:', dict(Counter(row['speaker'] for row in candidates)))
    return 0


if __name__ == '__main__':
    sys.exit(main())