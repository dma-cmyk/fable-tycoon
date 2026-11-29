#!/usr/bin/env python3
"""Turn the second re-check into recheck2-findings.jsonl.

Set C: items whose `spoken` changed since the previous dump (plus new overrides on new hashes).
Judged against `spoken`, with an extra `unnatural` verdict for a pause/broken word caused by a
comma inserted inside a word.

Set D: the 1,010 newly generated clips. Whisper scored every one; only the candidates were
listened to. Each row carries its verdict and, for a misread, the suggested reading.

Rows that could not be judged through agy (quota / 429) fall back to a text-only comparison of the
whisper transcript against `spoken`; those rows are marked `judge: "deepseek-text"`.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ja_normalize import char_error_rate, normalize_reading

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
QA = os.path.join(ROOT, '.tmp/voiceqa')

# Reading pairs seen repeatedly in reports 131 / 138. A text-only fallback uses them to phrase the
# fix instead of dumping a raw kana diff.
KNOWN = {
    ('市場', 'いちば'), ('金', 'かね'), ('汚れる', 'よごれる'), ('一日', 'いちにち'),
    ('十分', 'じゅうぶん'), ('開け', 'ひらけ'), ('米', 'こめ'), ('割る', 'わる'),
    ('春運', 'しゅんうん'), ('我', 'われ'), ('二位', 'にい'), ('叩き', 'たたき'),
    ('小人', 'こびと'), ('方', 'かた'), ('銀山', 'ぎんざん'), ('直売所', 'ちょくばいじょ'),
}


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--setC', default=os.path.join(QA, 'setC.jsonl'))
    parser.add_argument('--setC-judged', default=os.path.join(QA, 'recheck2-judged-C.jsonl'))
    parser.add_argument('--setD', default=os.path.join(QA, 'setD.jsonl'))
    parser.add_argument('--setD-judged', default=os.path.join(QA, 'recheck2-judged-D-all.jsonl'))
    parser.add_argument('--scoredD', default=os.path.join(QA, 'scored-recheck2D.jsonl'))
    parser.add_argument('--asr', default=os.path.join(QA, 'asr-recheck2.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'recheck2-findings.jsonl'))
    args = parser.parse_args()

    asr = {row['hash']: row['text'] for row in read_jsonl(args.asr)}
    setC = {row['hash']: row for row in read_jsonl(args.setC)}
    setD = {row['hash']: row for row in read_jsonl(args.setD)}
    scoredD = {row['hash']: row for row in read_jsonl(args.scoredD)}
    judgedC = {row['hash']: row for row in read_jsonl(args.setC_judged)}
    judgedD = {row['hash']: row for row in read_jsonl(args.setD_judged)}

    rows = []

    # ---------------- Set C ----------------
    for hash_, item in setC.items():
        verdict_row = judgedC.get(hash_)
        spoken = item.get('spoken') or item['text']
        if verdict_row:
            status = {'ok': 'fixed', 'misread': 'still-wrong',
                      'unnatural': 'unnatural', 'unclear': 'unclear'}[verdict_row['verdict']]
            rows.append({
                'set': 'C', 'hash': hash_, 'voiceKey': item['voiceKey'], 'speaker': item['speaker'],
                'groups': item.get('groups'), 'text': item['text'], 'spoken': spoken,
                'status': status, 'judge': 'agy',
                'heard_kana': verdict_row.get('heard_kana', ''),
                'expected_kana': verdict_row.get('spoken_kana', ''),
                'wrong_part': verdict_row.get('wrong_part', ''),
                'suggested_reading': verdict_row.get('correct_reading', ''),
                'note': verdict_row.get('note', ''),
                'asr': asr.get(hash_, ''),
            })
        else:
            rows.append({
                'set': 'C', 'hash': hash_, 'voiceKey': item['voiceKey'], 'speaker': item['speaker'],
                'groups': item.get('groups'), 'text': item['text'], 'spoken': spoken,
                'status': 'not-judged', 'judge': None,
                'heard_kana': '', 'expected_kana': normalize_reading(spoken),
                'wrong_part': '', 'suggested_reading': '',
                'note': 'agy で判定できなかった（クォータ / 429）',
                'asr': asr.get(hash_, ''),
            })

    # ---------------- Set D ----------------
    for hash_, item in setD.items():
        scored = scoredD.get(hash_) or {}
        spoken = item.get('spoken') or item['text']
        verdict_row = judgedD.get(hash_)
        if verdict_row:
            status = {'misread': 'new-wrong', 'ok': 'ok', 'unclear': 'unclear'}[verdict_row['verdict']]
            expected_kana = normalize_reading(spoken)
            heard = normalize_reading(verdict_row.get('heard_kana', ''))
            judge_cer = char_error_rate(expected_kana, heard)
            if verdict_row['verdict'] == 'misread' and judge_cer > 0.5:
                status = 'judge-misaligned'
            rows.append({
                'set': 'D', 'hash': hash_, 'voiceKey': item['voiceKey'], 'speaker': item['speaker'],
                'groups': item.get('groups'), 'text': item['text'], 'spoken': spoken,
                'status': status, 'judge': 'agy',
                'heard_kana': verdict_row.get('heard_kana', ''),
                'expected_kana': verdict_row.get('expected_kana') or expected_kana,
                'wrong_part': verdict_row.get('wrong_part', ''),
                'suggested_reading': verdict_row.get('correct_reading', ''),
                'note': verdict_row.get('note', ''),
                'asr': asr.get(hash_, ''),
                'cer': scored.get('cer'),
            })
            continue

        # Text-only fallback: the candidate's whisper transcript against `spoken`.
        expected_kana = scored.get('expected_kana') or normalize_reading(spoken)
        asr_kana = scored.get('asr_kana') or normalize_reading(asr.get(hash_, ''))
        cer = scored.get('cer')
        if cer is None:
            cer = char_error_rate(expected_kana, asr_kana)
        risky = scored.get('risky') or []
        is_candidate = cer >= 0.20 or (risky and cer > 0)
        if not is_candidate:
            continue
        status = 'new-wrong' if cer >= 0.15 else 'suspect'
        rows.append({
            'set': 'D', 'hash': hash_, 'voiceKey': item['voiceKey'], 'speaker': item['speaker'],
            'groups': item.get('groups'), 'text': item['text'], 'spoken': spoken,
            'status': status, 'judge': 'deepseek-text',
            'heard_kana': asr_kana,
            'expected_kana': expected_kana,
            'wrong_part': '',
            'suggested_reading': '',
            'note': f'テキスト照合のみ（CER {cer:.2f}）。agy のクォータ切れのため未試聴',
            'asr': asr.get(hash_, ''),
            'cer': round(cer, 4),
            'diff': scored.get('diff') or [],
        })

    order = {'still-wrong': 0, 'new-wrong': 0, 'unnatural': 1, 'suspect': 2,
             'judge-misaligned': 3, 'unclear': 4, 'not-judged': 5, 'fixed': 6, 'ok': 7}
    rows.sort(key=lambda row: (row['set'], order.get(row['status'], 9), row['hash']))
    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    print(f'wrote {len(rows)} rows -> {args.out}')
    print('C:', dict(Counter(row['status'] for row in rows if row['set'] == 'C')))
    print('D:', dict(Counter(row['status'] for row in rows if row['set'] == 'D')))
    print('judge:', dict(Counter(row['judge'] for row in rows)))
    return 0


if __name__ == '__main__':
    sys.exit(main())