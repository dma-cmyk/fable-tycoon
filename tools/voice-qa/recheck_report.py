#!/usr/bin/env python3
"""Turn the reading-override re-check into recheck-findings.jsonl and a short summary.

Set A (the 272 items whose `spoken` differs from `text`) is judged as one group: a line is `fixed`
when the listener hears the `spoken` reading, `still-wrong` when it hears the old reading instead.

Set B (the new ending-talk clips) reuses the ordinary candidate rule: CER ≥ threshold on the
`spoken` reading, or a risky token with any reading difference at all.

Usage:
  .tmp/venv/bin/python tools/voice-qa/recheck_report.py
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from score import risky_tokens  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--judged', default=os.path.join(QA, 'recheck-judged.jsonl'))
    parser.add_argument('--setb-judged', default=os.path.join(QA, 'recheckB-judged.jsonl'))
    parser.add_argument('--scored-b', default=os.path.join(QA, 'scored-recheckB.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'recheck-findings.jsonl'))
    parser.add_argument('--summary', default=os.path.join(QA, 'recheck-summary.md'))
    args = parser.parse_args()

    set_a = read_jsonl(args.judged)
    set_b = read_jsonl(args.setb_judged)

    rows = []
    for row in set_a:
        status = {'ok': 'fixed', 'misread': 'still-wrong', 'unclear': 'unclear'}[row['verdict']]
        rows.append({
            'set': 'A',
            'hash': row['hash'],
            'voiceKey': row['voiceKey'],
            'speaker': row['speaker'],
            'groups': row.get('groups'),
            'text': row['text'],
            'spoken': row['spoken'],
            'status': status,
            'heard_kana': row['heard_kana'],
            'expected_kana': row['spoken_kana'],
            'old_reading_kana': row['text_kana'],
            'wrong_part': row['wrong_part'],
            'suggested_reading': row['correct_reading'],
            'note': row['note'],
            'asr': row.get('asr'),
            'batch': row.get('batch'),
        })
    for row in set_b:
        status = {'misread': 'new-wrong', 'ok': 'ok', 'unclear': 'unclear'}[row['verdict']]
        rows.append({
            'set': 'B',
            'hash': row['hash'],
            'voiceKey': row['voiceKey'],
            'speaker': row['speaker'],
            'groups': row.get('groups'),
            'text': row['text'],
            'spoken': row.get('spoken') or row['text'],
            'status': status,
            'heard_kana': row.get('heard_kana', ''),
            'expected_kana': row.get('expected_kana', ''),
            'old_reading_kana': None,
            'wrong_part': row.get('wrong_part', ''),
            'suggested_reading': row.get('correct_reading', ''),
            'note': row.get('note', ''),
            'asr': row.get('asr'),
            'cer': row.get('cer'),
            'batch': row.get('batch'),
        })

    rows.sort(key=lambda row: (row['set'], {'still-wrong': 0, 'new-wrong': 0, 'unclear': 1,
                                            'fixed': 2, 'ok': 2}[row['status']], row['hash']))
    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    a_counts = Counter(row['status'] for row in rows if row['set'] == 'A')
    b_counts = Counter(row['status'] for row in rows if row['set'] == 'B')
    lines = ['# 読み修正の再確認 — サマリ', '']
    lines.append('## Set A（`spoken` ≠ `text` の読み指定 272 件）')
    lines.append('')
    lines.append(f"- 判定: {sum(a_counts.values())} / 272")
    lines.append(f"- 直った（fixed）: {a_counts.get('fixed', 0)}")
    lines.append(f"- まだ誤読（still-wrong）: {a_counts.get('still-wrong', 0)}")
    lines.append(f"- 判定不能（unclear）: {a_counts.get('unclear', 0)}")
    lines.append('')
    wrong = [row for row in rows if row['set'] == 'A' and row['status'] == 'still-wrong']
    if wrong:
        lines.append('| hash | 台詞 | spoken | 期待読み | 聞こえた読み | 推奨する読み |')
        lines.append('| --- | --- | --- | --- | --- | --- |')
        for row in wrong:
            lines.append(f"| `{row['hash']}` | {row['text'][:34]} | {row['spoken'][:30]} | "
                         f"{row['expected_kana'][:34]} | {row['heard_kana'][:34]} | "
                         f"{row['suggested_reading']} |")
        lines.append('')
    lines.append('## Set B（新しい決算トーク 605 件の候補）')
    lines.append('')
    lines.append(f"- 判定: {sum(b_counts.values())}")
    lines.append(f"- 新しい誤読（new-wrong）: {b_counts.get('new-wrong', 0)}")
    lines.append(f"- 問題なし（ok）: {b_counts.get('ok', 0)}")
    lines.append(f"- 判定不能（unclear）: {b_counts.get('unclear', 0)}")
    lines.append('')
    new_wrong = [row for row in rows if row['set'] == 'B' and row['status'] == 'new-wrong']
    if new_wrong:
        lines.append('| hash | 台詞 | 期待読み | 聞こえた読み | 誤読箇所 | 推奨する読み |')
        lines.append('| --- | --- | --- | --- | --- | --- |')
        for row in new_wrong:
            lines.append(f"| `{row['hash']}` | {row['text'][:34]} | {row['expected_kana'][:30]} | "
                         f"{row['heard_kana'][:30]} | {row['wrong_part']} | "
                         f"{row['suggested_reading']} |")
        lines.append('')
    open(args.summary, 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print(f'wrote {len(rows)} rows -> {args.out}')
    print('Set A:', dict(a_counts))
    print('Set B:', dict(b_counts))
    print(f'wrote summary -> {args.summary}')
    return 0


if __name__ == '__main__':
    sys.exit(main())