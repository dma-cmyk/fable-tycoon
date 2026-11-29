#!/usr/bin/env python3
"""Score every clip: reading CER between expected text and whisper transcript, plus risky tokens.

Usage:
  .tmp/venv/bin/python tools/voice-qa/score.py --asr .tmp/voiceqa/asr-small.jsonl \
      --out .tmp/voiceqa/scored.jsonl

Each output line: {hash, voiceKey, speaker, groups, text, asr, expected_kana, asr_kana, cer,
risky:[...], diff:[...]}.
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ja_normalize import char_error_rate, normalize_reading  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DATA = os.path.join(ROOT, 'src/data')

# 読みが割れやすい漢字語。CER が低くても必ず試聴の対象にする。
# 割当の指示にある語 + 実データで読みが割れやすい複合語。1文字の常用漢字（前/後/今/頭 など）は
# ほぼ全クリップに当たって候補が膨らむので入れない。
AMBIGUOUS = [
    '人気', '上手', '大人', '今日', '市場', '社内', '入る', '行く', '生物', '日本', '金を',
    '間', '一言', '一目', '一方', '十分', '大勢', '昨日', '明日', '去年', '来年', '田舎',
    '都会', '下手', '空き', '開く', '値', '頃', '都合', '心中', '工夫', '迷惑', '最中',
    '真面目', '気質', '荒い', '乾く', '梅雨', '紅葉', '月日', '老舗', '外道', '河岸',
    '利益', '景色', '音楽', '産業', '商業', '工業', '農業', '漁業', '祝詞', '大人気',
    '一日', '一人', '二人', '一昨年', '二十歳', '一概に', '大分', '随分', '存分', '一杯',
    '一遍', '一般', '一層', '一段', '何百', '何千', '何万', '幾千', '幾万', '生意気',
    '素人', '玄人', '相場', '値段', '給料', '家賃', '貯金', '銀行', '利子', '株価',
]

# 数字・単位・英語は読みの揺れが大きいので別枠で拾う。
UNIT_WORDS = ['兆', '億', '万', '千', '百', 'パーセント', '割', '倍', 'ドル', '円', 'トン', 'メートル']
LATIN = re.compile(r'[A-Za-z]{1,}')
KATAKANA_WORD = re.compile(r'[ァ-ヴー]{3,}')
KANJI_NUMERAL = re.compile(r'[〇零一二三四五六七八九十百千万億兆]{2,}')


def load_person_dictionary() -> dict[str, str]:
    """City kanji names -> the kana the game itself declares (nameKana)."""
    dictionary: dict[str, str] = {}
    path = os.path.join(DATA, 'cities.json')
    if os.path.exists(path):
        for city in json.load(open(path, encoding='utf-8')):
            name = city.get('nameJa')
            kana = city.get('nameKana')
            if name and kana and name != kana:
                dictionary[name] = kana
    realms_path = os.path.join(DATA, 'realms.json')
    if os.path.exists(realms_path):
        for realm in json.load(open(realms_path, encoding='utf-8')):
            name = realm.get('nameJa')
            kana = realm.get('nameKana')
            if name and kana and name != kana:
                dictionary[name] = kana
    return dictionary


def risky_tokens(text: str) -> list[str]:
    found: list[str] = []
    for word in AMBIGUOUS:
        if word in text:
            found.append(f'ambig:{word}')
    for word in UNIT_WORDS:
        start = text.find(word)
        while start != -1:
            before = text[start - 1] if start > 0 else ''
            after = text[start + len(word)] if start + len(word) < len(text) else ''
            # キングストン の トン のようにカタカナ語の一部である場合は単位ではない
            inside_katakana = bool(before) and 'ァ' <= before <= 'ヴ' or bool(after) and 'ァ' <= after <= 'ヴ'
            if not inside_katakana:
                found.append(f'unit:{word}')
                break
            start = text.find(word, start + 1)
    for match in KATAKANA_WORD.findall(text):
        found.append(f'katakana:{match}')
    for match in LATIN.findall(text):
        found.append(f'latin:{match}')
    for match in KANJI_NUMERAL.findall(text):
        # 一番 / 一口 are idiomatic prefixes, not numbers.
        if len(match) > 1:
            found.append(f'numeral:{match}')
    return sorted(set(found))


def diff_opcodes(expected: str, actual: str) -> list[dict]:
    matcher = difflib.SequenceMatcher(None, expected, actual, autojunk=False)
    out = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == 'equal':
            continue
        out.append({'op': tag, 'expected': expected[i1:i2], 'asr': actual[j1:j2],
                    'at': i1, 'expected_len': len(expected)})
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--items', default=os.path.join(ROOT, '.tmp/voiceqa/items.jsonl'))
    parser.add_argument('--asr', required=True)
    parser.add_argument('--out', default=os.path.join(ROOT, '.tmp/voiceqa/scored.jsonl'))
    args = parser.parse_args()

    items = [json.loads(line) for line in open(args.items, encoding='utf-8') if line.strip()]
    asr = {}
    for line in open(args.asr, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        record = json.loads(line)
        asr[record['hash']] = record

    dictionary = load_person_dictionary()
    print(f'person dictionary: {len(dictionary)} place names')

    rows = []
    missing = 0
    for item in items:
        record = asr.get(item['hash'])
        if record is None:
            missing += 1
            continue
        # `spoken` is the pronunciation the generator actually synthesized (voiceReadings.json
        # overrides); `text` is what the player reads on screen. Score against `spoken` when it is
        # present, otherwise the two are identical.
        reading_source = item.get('spoken') or item['text']
        expected_kana = normalize_reading(reading_source, dictionary)
        asr_kana = normalize_reading(record['text'], dictionary)
        cer = char_error_rate(expected_kana, asr_kana)
        rows.append({
            **item,
            'asr': record['text'],
            'expected_kana': expected_kana,
            'asr_kana': asr_kana,
            'cer': round(cer, 4),
            'duration': record.get('duration'),
            'risky': risky_tokens(reading_source),
            'diff': diff_opcodes(expected_kana, asr_kana),
        })

    with open(args.out, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')

    cer_values = sorted(row['cer'] for row in rows)
    buckets = Counter()
    for value in cer_values:
        if value == 0:
            buckets['=0'] += 1
        elif value <= 0.05:
            buckets['0-5%'] += 1
        elif value <= 0.1:
            buckets['5-10%'] += 1
        elif value <= 0.2:
            buckets['10-20%'] += 1
        elif value <= 0.3:
            buckets['20-30%'] += 1
        elif value <= 0.5:
            buckets['30-50%'] += 1
        else:
            buckets['>50%'] += 1
    print(f'scored {len(rows)} clips, missing ASR {missing}')
    print('CER buckets:', dict(buckets))
    if cer_values:
        def pct(p):
            return cer_values[min(len(cer_values) - 1, int(len(cer_values) * p))]
        print(f'CER median {pct(0.5):.3f}  p90 {pct(0.9):.3f}  p95 {pct(0.95):.3f}  p99 {pct(0.99):.3f}')
    risky = Counter(len(row['risky']) for row in rows)
    print('risky token count per clip:', dict(sorted(risky.items())[:8]))
    empty_asr = sum(1 for row in rows if not row['asr'].strip())
    print('empty transcripts:', empty_asr)
    print('wrote', args.out)
    return 0


if __name__ == '__main__':
    sys.exit(main())
