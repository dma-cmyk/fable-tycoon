#!/usr/bin/env python3
"""Transcribe every voice clip with faster-whisper (Japanese, int8, CPU).

The transcript is the raw material for the mispronunciation search: it is compared with the
expected speech text at reading level (tools/voice-qa/ja_normalize.py).

Usage:
  nice -n 10 .tmp/venv/bin/python tools/voice-qa/whisper_asr.py --model small \
      --items .tmp/voiceqa/items.jsonl --out .tmp/voiceqa/asr-small.jsonl
  # timing bake-off on a fixed 100-clip stratified sample
  nice -n 10 .tmp/venv/bin/python tools/voice-qa/whisper_asr.py --model medium --bench 100

Resumable: hashes already present in --out are skipped, so an interrupted run continues.
No initial_prompt is passed on purpose; a prompt would push whisper towards the expected words
and hide real misreadings.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFAULT_ITEMS = os.path.join(ROOT, '.tmp/voiceqa/items.jsonl')
PUBLIC = os.path.join(ROOT, 'public/assets')


def read_items(path: str, limit: int | None = None) -> list[dict]:
    items = []
    with open(path, encoding='utf-8') as handle:
        for line in handle:
            line = line.strip()
            if line:
                items.append(json.loads(line))
    if limit:
        items = items[:limit]
    return items


def bench_sample(items: list[dict], count: int) -> list[dict]:
    """Deterministic sample spread over file size (a proxy for clip length)."""
    ordered = sorted(items, key=lambda item: (os.path.getsize(os.path.join(PUBLIC, item['file'])), item['hash']))
    step = max(1, len(ordered) // count)
    return ordered[::step][:count]


def decode_audio_16k(path: str) -> "np.ndarray":
    """Decode to mono float32 @16 kHz.

    faster-whisper 1.2.1 calls av.open(..., metadata_errors=...), which PyAV 19 dropped, so the
    built-in decode path raises TypeError on this machine. Decoding here keeps the wheel untouched.
    """
    import av
    import numpy as np

    with av.open(path) as container:
        resampler = av.AudioResampler(format='flt', layout='mono', rate=16000)
        chunks = []
        for frame in container.decode(audio=0):
            for resampled in resampler.resample(frame):
                chunks.append(resampled.to_ndarray().reshape(-1))
        for resampled in resampler.resample(None):
            chunks.append(resampled.to_ndarray().reshape(-1))
    return np.concatenate(chunks).astype(np.float32)


def load_done(path: str) -> set[str]:
    done = set()
    if not os.path.exists(path):
        return done
    with open(path, encoding='utf-8') as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                done.add(json.loads(line)['hash'])
            except (ValueError, KeyError):
                continue
    return done


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', default='small')
    parser.add_argument('--items', default=DEFAULT_ITEMS)
    parser.add_argument('--out', default=None)
    parser.add_argument('--limit', type=int, default=None)
    parser.add_argument('--bench', type=int, default=None)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--beam', type=int, default=1)
    parser.add_argument('--initial-prompt', default=None)
    args = parser.parse_args()

    out = args.out or os.path.join(ROOT, f'.tmp/voiceqa/asr-{args.model}.jsonl')
    items = read_items(args.items, args.limit)
    if args.bench:
        items = bench_sample(read_items(args.items), args.bench)
        out = out.replace('.jsonl', f'-bench{args.bench}.jsonl')

    done = load_done(out)
    todo = [item for item in items if item['hash'] not in done]

    from faster_whisper import WhisperModel

    started = time.time()
    model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=args.threads)
    load_seconds = time.time() - started
    print(
        f'{args.model}: model loaded in {load_seconds:.1f}s, {len(todo)} clips to transcribe, '
        f'{len(items) - len(todo)} already done -> {out}',
        flush=True,
    )

    audio_seconds = 0.0
    elapsed_seconds = 0.0
    processed = 0
    started = time.time()
    with open(out, 'a', encoding='utf-8') as handle:
        for item in todo:
            path = os.path.join(PUBLIC, item['file'])
            audio = decode_audio_16k(path)
            clip_started = time.perf_counter()
            segments, info = model.transcribe(
                audio,
                language='ja',
                task='transcribe',
                beam_size=args.beam,
                temperature=0.0,
                condition_on_previous_text=False,
                vad_filter=False,
                without_timestamps=True,
                initial_prompt=args.initial_prompt,
            )
            text = ''.join(segment.text for segment in segments).strip()
            elapsed = time.perf_counter() - clip_started
            record = {
                'hash': item['hash'],
                'model': args.model,
                'text': text,
                'duration': round(info.duration, 3),
                'latency': round(elapsed, 3),
                'prompt': bool(args.initial_prompt),
            }
            handle.write(json.dumps(record, ensure_ascii=False) + '\n')
            handle.flush()
            audio_seconds += info.duration
            elapsed_seconds += elapsed
            processed += 1
            if processed % 25 == 0 or processed == len(todo):
                wall = time.time() - started
                rtf = elapsed_seconds / max(audio_seconds, 1e-9)
                print(
                    f'  {processed}/{len(todo)}  audio={audio_seconds:.0f}s  '
                    f'rtf={rtf:.2f}  wall={wall:.0f}s  eta={(len(todo) - processed) * wall / processed:.0f}s',
                    flush=True,
                )

    wall = time.time() - started
    print(
        f'{args.model}: {processed} clips, {audio_seconds:.0f}s audio in {wall:.0f}s wall '
        f'({audio_seconds / max(wall, 1e-9):.2f}x realtime, rtf decode {elapsed_seconds / max(audio_seconds, 1e-9):.2f})',
        flush=True,
    )
    return 0


if __name__ == '__main__':
    sys.exit(main())
