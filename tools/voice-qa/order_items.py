#!/usr/bin/env python3
"""Reorder the item dump so the clips most likely to hold a misread are transcribed first.

The whisper pass is the long pole and the judging pass can only start once a tranche of candidates
exists, so the item order matters: texts that carry a risky token (ambiguous kanji, number + unit,
latin letters, katakana proper noun) are pulled to the front. Full coverage is unchanged — the tail
of the file still lists every remaining clip.

Usage:
  .tmp/venv/bin/python tools/voice-qa/order_items.py --items .tmp/voiceqa/items.jsonl \
      --out .tmp/voiceqa/items-priority.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from score import AMBIGUOUS, KATAKANA_WORD, KANJI_NUMERAL, LATIN, UNIT_WORDS  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')


def risky_score(text: str) -> int:
    score = 0
    score += 4 * sum(1 for word in UNIT_WORDS if word in text)
    score += 3 * len(KANJI_NUMERAL.findall(text))
    score += 3 * len(LATIN.findall(text))
    score += 2 * sum(1 for word in AMBIGUOUS if word in text)
    score += len(KATAKANA_WORD.findall(text))
    return score


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--items', default=os.path.join(QA, 'items.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'items-priority.jsonl'))
    parser.add_argument('--first-with', default=None,
                        help='jsonl whose hashes go to the very front (e.g. freshly regenerated lines)')
    args = parser.parse_args()

    items = [json.loads(line) for line in open(args.items, encoding='utf-8') if line.strip()]
    first: set[str] = set()
    if args.first_with:
        first = {json.loads(line)['hash'] for line in open(args.first_with, encoding='utf-8')
                 if line.strip()}
    head = [item for item in items if risky_score(item['text']) > 0]
    head.sort(key=lambda item: (item['hash'] not in first, -risky_score(item['text']), item['hash']))
    tail = [item for item in items if risky_score(item['text']) == 0]
    tail.sort(key=lambda item: (item['hash'] not in first, item['hash']))
    with open(args.out, 'w', encoding='utf-8') as handle:
        for item in head + tail:
            handle.write(json.dumps(item, ensure_ascii=False) + '\n')
    print(f'{len(items)} items: {len(head)} with a risky token first, {len(tail)} plain after')
    return 0


if __name__ == '__main__':
    sys.exit(main())
