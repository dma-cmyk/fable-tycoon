"""Reading-level comparison helpers for the voice QA pipeline.

Expected speech text and ASR output are both folded to a hiragana reading string:

  * arabic and kanji numerals become their Japanese reading (2025 -> にせんにじゅうご),
  * katakana becomes hiragana,
  * punctuation, spaces and symbols are dropped,
  * anything left (kanji, latin) goes through pykakasi's default reading.

Character error rate is then edit distance / len(expected reading), so a wrong kanji reading,
a wrong particle or a mangled number all show up while kana/kanji spelling choices do not.
"""

from __future__ import annotations

import re
import unicodedata

import pykakasi

_KAKASI = pykakasi.kakasi()

KANJI_DIGITS = {
    '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4,
    '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
}
KANJI_SMALL_UNITS = {'十': 10, '百': 100, '千': 1000}
KANJI_LARGE_UNITS = {'万': 10**4, '億': 10**8, '兆': 10**12}
NUMERAL_CHARS = set(KANJI_DIGITS) | set(KANJI_SMALL_UNITS) | set(KANJI_LARGE_UNITS)

DIGIT_KANA = {
    0: 'ぜろ', 1: 'いち', 2: 'に', 3: 'さん', 4: 'よん',
    5: 'ご', 6: 'ろく', 7: 'なな', 8: 'はち', 9: 'きゅう',
}
# 十/百/千 with the sound changes Japanese actually uses (三百 さんびゃく, 六百 ろっぴゃく, ...).
SMALL_UNIT_KANA = {
    10: {1: 'じゅう', 2: 'にじゅう', 3: 'さんじゅう', 4: 'よんじゅう', 5: 'ごじゅう',
         6: 'ろくじゅう', 7: 'ななじゅう', 8: 'はちじゅう', 9: 'きゅうじゅう'},
    100: {1: 'ひゃく', 2: 'にひゃく', 3: 'さんびゃく', 4: 'よんひゃく', 5: 'ごひゃく',
          6: 'ろっぴゃく', 7: 'ななひゃく', 8: 'はっぴゃく', 9: 'きゅうひゃく'},
    1000: {1: 'せん', 2: 'にせん', 3: 'さんぜん', 4: 'よんせん', 5: 'ごせん',
           6: 'ろくせん', 7: 'ななせん', 8: 'はっせん', 9: 'きゅうせん'},
}


def _four_digit_kana(value: int) -> str:
    """0 < value < 10000 -> kana."""
    out = []
    for unit, kana_map in ((1000, SMALL_UNIT_KANA[1000]), (100, SMALL_UNIT_KANA[100]), (10, SMALL_UNIT_KANA[10])):
        digit = value // unit
        if digit:
            out.append(kana_map[digit])
            value %= unit
    if value:
        out.append(DIGIT_KANA[value])
    return ''.join(out)


def int_to_kana(value: int) -> str:
    """Standard (non-formal) Japanese reading of a non-negative integer."""
    if value == 0:
        return 'ぜろ'
    if value < 0:
        return 'まいなす' + int_to_kana(-value)
    parts = []
    for unit in (10**12, 10**8, 10**4):
        if value >= unit:
            count = value // unit
            value %= unit
            parts.append(int_to_kana(count) + {10**12: 'ちょう', 10**8: 'おく', 10**4: 'まん'}[unit])
    if value:
        parts.append(_four_digit_kana(value))
    return ''.join(parts)


def _kanji_numeral_value(run: str) -> int | None:
    """Parse a run made only of kanji numerals, e.g. 二千二十一 -> 2021, 三百五十 -> 350."""
    total = 0
    section = 0
    current_digit = None
    seen_unit = False
    for char in run:
        if char in KANJI_DIGITS:
            current_digit = KANJI_DIGITS[char]
            continue
        if char in KANJI_SMALL_UNITS:
            unit = KANJI_SMALL_UNITS[char]
            section += (1 if current_digit is None else current_digit) * unit
            current_digit = None
            seen_unit = True
            continue
        if char in KANJI_LARGE_UNITS:
            unit = KANJI_LARGE_UNITS[char]
            section += current_digit or 0
            if section == 0:
                section = 1
            total += section * unit
            section = 0
            current_digit = None
            seen_unit = True
            continue
        return None
    section += current_digit or 0
    total += section
    if total == 0 and not seen_unit:
        # A bare 〇/零 or a single digit kanji still has a value.
        return None
    return total


_NUMERAL_RUN = re.compile(r'[〇零一二三四五六七八九十百千万億兆]+')
_ARABIC_RUN = re.compile(r'[0-9][0-9,]*(?:\.[0-9]+)?')

PUNCT_AND_SPACE = re.compile(r'[\s。、！？!?.,．，…‥「」『』（）()\[\]【】〜～\-—―:：;；/／"\'’‘“”・]')

SYMBOLS = {
    '%': 'ぱーせんと', '％': 'ぱーせんと', '¥': 'えん', '￥': 'えん',
    '$': 'どる', '＄': 'どる', '€': 'ゆーろ', '£': 'ぽんど', '℃': 'ど',
}


def _kata_to_hira(text: str) -> str:
    out = []
    for char in text:
        code = ord(char)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(char)
    return ''.join(out)


def _replace_kanji_numerals(text: str) -> tuple[str, list[str]]:
    """Substitute kanji numeral runs (2+ chars, or with units) by their kana reading.

    Single kanji numerals such as 一番 / 一口 stay verbatim so that idiomatic prefix usage keeps
    going through pykakasi instead of being read as a bare number.
    """
    readings: list[str] = []

    def repl(match: re.Match[str]) -> str:
        run = match.group(0)
        if len(run) == 1:
            return run
        value = _kanji_numeral_value(run)
        if value is None:
            return run
        kana = int_to_kana(value)
        readings.append(f'{run}->{kana}')
        return kana

    return _NUMERAL_RUN.sub(repl, text), readings


def _replace_arabic_numerals(text: str) -> tuple[str, list[str]]:
    readings: list[str] = []

    def repl(match: re.Match[str]) -> str:
        raw = match.group(0).replace(',', '')
        if '.' in raw:
            whole, frac = raw.split('.', 1)
            kana = int_to_kana(int(whole)) + 'てん' + ''.join(DIGIT_KANA[int(d)] for d in frac)
        else:
            kana = int_to_kana(int(raw))
        readings.append(f'{raw}->{kana}')
        return kana

    return _ARABIC_RUN.sub(repl, text), readings


def transliterate(text: str) -> tuple[str, list[str]]:
    """Text -> hiragana reading (un-normalised), plus a log of numeral substitutions."""
    text = unicodedata.normalize('NFKC', text)
    for symbol, kana in SYMBOLS.items():
        if symbol in text:
            text = text.replace(symbol, kana)
    text, arabic_log = _replace_arabic_numerals(text)
    text, kanji_log = _replace_kanji_numerals(text)
    text = _kata_to_hira(text)
    text = PUNCT_AND_SPACE.sub('', text)
    if not text:
        return '', arabic_log + kanji_log
    hira = ''.join(entry['hira'] for entry in _KAKASI.convert(text))
    return _kata_to_hira(hira), arabic_log + kanji_log


def normalize_reading(text: str, person_dictionary: dict[str, str] | None = None) -> str:
    """Fold a sentence (expected or ASR output) to a comparable hiragana reading."""
    if person_dictionary:
        for surface, reading in person_dictionary.items():
            if surface in text:
                text = text.replace(surface, reading)
    reading, _ = transliterate(text)
    reading = _kata_to_hira(reading)
    # Phonetically identical kana are folded on both sides: whisper writes the particle は as わ
    # and へ as え, while the expected text keeps the orthography. Folding keeps those out of the
    # error rate without hiding any real reading difference.
    for source, target in (('を', 'お'), ('は', 'わ'), ('へ', 'え'), ('ぢ', 'じ'), ('づ', 'ず')):
        reading = reading.replace(source, target)
    reading = re.sub(r'[ー－-]', '', reading)
    reading = re.sub(r'(.)\1{2,}', r'\1\1', reading)  # collapse stutter from long vowels
    return reading


def char_error_rate(expected: str, actual: str) -> float:
    """Levenshtein distance / len(expected) on reading strings."""
    if not expected:
        return 0.0 if not actual else 1.0
    previous = list(range(len(actual) + 1))
    for i, expected_char in enumerate(expected, 1):
        current = [i]
        for j, actual_char in enumerate(actual, 1):
            current.append(min(
                previous[j] + 1,
                current[j - 1] + 1,
                previous[j - 1] + (expected_char != actual_char),
            ))
        previous = current
    return previous[-1] / len(expected)


if __name__ == '__main__':
    samples = [
        '二千二十五年、半導体や人工知能の株が急騰し、市場全体が大きくふくらみました。',
        '三百五十億ドルの取引。市場は人気で、上手な大人が今日の日本に来た。',
        '3.5%の成長で、50億人が金を失った。',
    ]
    for sample in samples:
        reading = normalize_reading(sample)
        print(sample)
        print('  ->', reading)
    print('CER same:', char_error_rate('あいうえお', 'あいうえお'))
    print('CER diff:', char_error_rate('あいうえお', 'あいえお'))
    print('num:', int_to_kana(2025), int_to_kana(350 * 10**8), int_to_kana(100000000), int_to_kana(3000))
