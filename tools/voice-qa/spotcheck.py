#!/usr/bin/env python3
"""Second opinion on `misread` verdicts: re-run whisper with the expected text as initial_prompt.

Whisper with a prompt containing the expected sentence is heavily biased towards it. If it then
reproduces the expected text perfectly, the model's "misread" call is suspicious: the audio is at
least compatible with the expected reading. Such rows are marked `disputed` instead of discarded,
so the fixer still sees them with a caveat.

Usage:
  .tmp/venv/bin/python tools/voice-qa/spotcheck.py --judged .tmp/voiceqa/agy/judged.jsonl \
      --out .tmp/voiceqa/agy/spotcheck.jsonl --count 10
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ja_normalize import char_error_rate, normalize_reading  # noqa: E402
from whisper_asr import decode_audio_16k  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUBLIC = os.path.join(ROOT, 'public/assets')
QA = os.path.join(ROOT, '.tmp/voiceqa')


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--judged', default=os.path.join(QA, 'agy/judged.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'agy/spotcheck.jsonl'))
    parser.add_argument('--count', type=int, default=10)
    parser.add_argument('--model', default='small')
    parser.add_argument('--threads', type=int, default=4)
    args = parser.parse_args()

    judged = read_jsonl(args.judged)
    misreads = [row for row in judged if row['verdict'] == 'misread']
    if not misreads:
        print('no misread verdicts to spot-check')
        return 0
    # Deterministic spread over the misread list rather than the first N.
    step = max(1, len(misreads) // args.count)
    sample = misreads[::step][:args.count]

    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=args.threads)
    # Write after every clip: a full spot-check takes minutes under load, and a timeout must not
    # throw away the clips that already finished.
    handle = open(args.out, 'w', encoding='utf-8')
    rows = []
    for row in sample:
        audio = decode_audio_16k(os.path.join(PUBLIC, row['file']))
        segments, _info = model.transcribe(
            audio,
            language='ja',
            task='transcribe',
            beam_size=1,
            temperature=0.0,
            condition_on_previous_text=False,
            vad_filter=False,
            without_timestamps=True,
            initial_prompt=row['text'],
        )
        prompted_text = ''.join(segment.text for segment in segments).strip()
        expected_kana = normalize_reading(row['text'])
        prompted_kana = normalize_reading(prompted_text)
        cer = char_error_rate(expected_kana, prompted_kana)
        # <=2%: whisper reproduced the prompted sentence almost exactly -> audio is compatible with
        # the expected reading, so the listening verdict is disputable.
        status = 'disputed' if cer <= 0.02 else 'confirmed'
        rows.append({
            'hash': row['hash'],
            'text': row['text'],
            'judge_verdict': row['verdict'],
            'judge_wrong_part': row.get('wrong_part'),
            'judge_correct_reading': row.get('correct_reading'),
            'unprompted_asr': row.get('asr'),
            'prompted_asr': prompted_text,
            'prompted_cer': round(cer, 4),
            'status': status,
        })
        handle.write(json.dumps(rows[-1], ensure_ascii=False) + '\n')
        handle.flush()
        print(f"{row['hash']} cer={cer:.3f} {status}  {row['text'][:30]} -> {prompted_text[:30]}", flush=True)
    handle.close()
    disputed = sum(1 for row in rows if row['status'] == 'disputed')
    print(f'wrote {len(rows)} spot-checks ({disputed} disputed) -> {args.out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
