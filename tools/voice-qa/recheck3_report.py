#!/usr/bin/env python3
"""Turn the round-3 re-check into recheck3-findings.jsonl.

Set E is every clip regenerated after the round-3 fix (user dictionary + accent types). Each row
carries its listening verdict and, for anything still wrong, the dictionary word or line involved
plus a suggested fix, so the next fix round does not have to re-derive it.

Fallback: a clip the listener never saw (quota / 429) is judged text-only against `spoken`, with the
whisper transcript compared under kana normalization. Those rows are marked judge == "deepseek-text".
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


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def load_dictionary() -> list[dict]:
    path = os.path.join(ROOT, 'src/data/voiceReadings.json')
    if not os.path.exists(path):
        return []
    return json.load(open(path, encoding='utf-8')).get('dictionary') or []


def matched_words(text: str, dictionary: list[dict]) -> list[dict]:
    """Dictionary entries whose surface appears in this line (longest first)."""
    hits = [entry for entry in dictionary if entry.get('surface') and entry['surface'] in text]
    hits.sort(key=lambda entry: -len(entry['surface']))
    return hits


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--items', default=os.path.join(QA, 'setE.jsonl'))
    parser.add_argument('--judged', default=os.path.join(QA, 'recheck3-judged-E.jsonl'))
    parser.add_argument('--asr', default=os.path.join(QA, 'asr-recheck3.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'recheck3-findings.jsonl'))
    args = parser.parse_args()

    items = {row['hash']: row for row in read_jsonl(args.items)}
    judged = {row['hash']: row for row in read_jsonl(args.judged)}
    asr = {row['hash']: row['text'] for row in read_jsonl(args.asr)}
    dictionary = load_dictionary()

    rows = []
    for hash_, item in items.items():
        spoken = item.get('spoken') or item['text']
        words = matched_words(item['text'], dictionary)
        base = {
            'hash': hash_,
            'voiceKey': item['voiceKey'],
            'speaker': item['speaker'],
            'groups': item.get('groups'),
            'text': item['text'],
            'spoken': spoken,
            'dictionary_words': [{'surface': word['surface'],
                                  'pronunciation': word.get('pronunciation'),
                                  'accentType': word.get('accentType')} for word in words],
            'asr': asr.get(hash_, ''),
        }
        verdict_row = judged.get(hash_)
        if verdict_row is None:
            # Text-only fallback: compare the whisper transcript against `spoken`.
            expected_kana = normalize_reading(spoken)
            asr_kana = normalize_reading(asr.get(hash_, ''))
            cer = char_error_rate(expected_kana, asr_kana)
            status = 'suspect' if cer >= 0.10 else ('ok-by-text' if cer < 0.05 else 'unclear')
            rows.append({**base, 'status': status, 'judge': 'deepseek-text',
                         'heard_kana': asr_kana, 'expected_kana': expected_kana,
                         'wrong_part': '', 'suggested_reading': '',
                         'note': f'テキスト照合のみ（CER {cer:.2f}）。agy 未判定', 'cer': round(cer, 4)})
            continue

        verdict = verdict_row['verdict']
        status = {'ok': 'ok', 'misread': 'still-wrong', 'unnatural': 'unnatural',
                  'unclear': 'unclear'}[verdict]
        expected_kana = normalize_reading(spoken)
        heard_kana = normalize_reading(verdict_row.get('heard_kana', ''))
        judge_cer = char_error_rate(expected_kana, heard_kana)
        rows.append({
            **base, 'status': status, 'judge': 'agy',
            'heard_kana': verdict_row.get('heard_kana', ''),
            'expected_kana': verdict_row.get('spoken_kana') or expected_kana,
            'wrong_part': verdict_row.get('wrong_part', ''),
            'suggested_reading': verdict_row.get('correct_reading', ''),
            'note': verdict_row.get('note', ''),
            'judge_cer': round(judge_cer, 3),
        })

    order = {'still-wrong': 0, 'unnatural': 1, 'suspect': 2, 'unclear': 3, 'ok-by-text': 4, 'ok': 5}
    rows.sort(key=lambda row: (order.get(row['status'], 9), row['hash']))
    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    print(f'wrote {len(rows)} rows -> {args.out}')
    print('status:', dict(Counter(row['status'] for row in rows)))
    print('judge:', dict(Counter(row['judge'] for row in rows)))
    return 0


if __name__ == '__main__':
    sys.exit(main())