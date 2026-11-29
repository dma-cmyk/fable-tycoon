#!/usr/bin/env python3
"""Transcribe every voice clip with faster-whisper, packing ~20 clips per 30 s decoding window.

Whisper always runs its encoder over a padded 30 s window, so one call per 2.5 s clip wastes most of
the compute. This packs whole clips (separated by silence) into ~24 s chunks, transcribes the chunk
once, and reassigns each word to the clip whose time span contains it. Roughly 8-10x faster than one
call per file on this CPU while keeping per-clip timings, which is checked against
whisper_asr.py's per-file output on the same 100-clip sample.

Usage:
  nice -n 10 .tmp/venv/bin/python tools/voice-qa/whisper_concat.py --model small
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from whisper_asr import decode_audio_16k  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUBLIC = os.path.join(ROOT, 'public/assets')
SAMPLE_RATE = 16000


def read_jsonl(path: str) -> list[dict]:
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def probe_duration(path: str) -> float:
    import av

    with av.open(path) as container:
        if container.duration:
            return float(container.duration) / 1e6
    return len(decode_audio_16k(path)) / SAMPLE_RATE


def build_chunks(items: list[dict], chunk_seconds: float, gap_seconds: float) -> list[list[dict]]:
    chunks: list[list[dict]] = []
    current: list[dict] = []
    total = 0.0
    for item in items:
        duration = item['duration']
        if current and total + duration + gap_seconds > chunk_seconds:
            chunks.append(current)
            current = []
            total = 0.0
        current.append(item)
        total += duration + gap_seconds
    if current:
        chunks.append(current)
    return chunks


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--items', default=os.path.join(ROOT, '.tmp/voiceqa/items.jsonl'))
    parser.add_argument('--model', default='small')
    parser.add_argument('--out', default=None)
    parser.add_argument('--chunk-seconds', type=float, default=24.0)
    parser.add_argument('--gap-seconds', type=float, default=0.9)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--word-timestamps', action='store_true', default=True)
    parser.add_argument('--limit', type=int, default=None)
    args = parser.parse_args()

    out = args.out or os.path.join(ROOT, f'.tmp/voiceqa/asr-{args.model}-concat.jsonl')
    items = read_jsonl(args.items)
    if args.limit:
        items = items[:args.limit]

    done = set()
    if os.path.exists(out):
        for line in open(out, encoding='utf-8'):
            line = line.strip()
            if not line:
                continue
            try:
                done.add(json.loads(line)['hash'])
            except ValueError:
                continue
    if done:
        items = [item for item in items if item['hash'] not in done]
        print(f'resuming: {len(done)} clips already transcribed, {len(items)} left', flush=True)
    if not items:
        print('nothing to do', flush=True)
        return 0

    started = time.time()
    import numpy as np

    # Another worker may still be generating a rewritten line, so a dump can list a file that is not
    # on disk yet. Leave those out instead of aborting the whole pass.
    missing_files = [item for item in items
                     if not os.path.exists(os.path.join(PUBLIC, item['file']))]
    if missing_files:
        print(f'skipping {len(missing_files)} items whose mp3 does not exist yet', flush=True)
        missing_hashes = {item['hash'] for item in missing_files}
        items = [item for item in items if item['hash'] not in missing_hashes]
        if not items:
            print('nothing to do', flush=True)
            return 0
    for item in items:
        try:
            item['duration'] = probe_duration(os.path.join(PUBLIC, item['file']))
        except Exception as error:
            print(f"  probe failed for {item['hash']}: {error}", flush=True)
            item['duration'] = 0.0
    items = [item for item in items if item['duration'] > 0]
    print(f'probed {len(items)} clips in {time.time() - started:.0f}s '
          f'({sum(item["duration"] for item in items) / 3600:.2f} h audio)', flush=True)

    chunks = build_chunks(items, args.chunk_seconds, args.gap_seconds)
    print(f'{len(chunks)} decoding chunks (target {args.chunk_seconds}s, gap {args.gap_seconds}s)', flush=True)

    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device='cpu', compute_type='int8', cpu_threads=args.threads)
    silence = np.zeros(int(SAMPLE_RATE * args.gap_seconds), dtype=np.float32)

    handle = open(out, 'a', encoding='utf-8')
    total_audio = 0.0
    total_wall = 0.0
    processed = 0
    started = time.time()
    for chunk_index, chunk in enumerate(chunks):
        pieces = []
        spans = []
        cursor = 0.0
        usable = []
        for item in chunk:
            try:
                audio = decode_audio_16k(os.path.join(PUBLIC, item['file']))
            except Exception as error:  # a regenerated/partial mp3 must not kill a 2 h run
                print(f"  decode failed for {item['hash']}: {error}", flush=True)
                handle.write(json.dumps({'hash': item['hash'], 'model': args.model, 'text': '',
                                         'duration': item['duration'], 'latency': 0,
                                         'chunk': chunk_index, 'prompt': False,
                                         'error': str(error)}, ensure_ascii=False) + '\n')
                handle.flush()
                continue
            usable.append(item)
            pieces.append(audio)
            spans.append((cursor, cursor + len(audio) / SAMPLE_RATE, item))
            cursor += len(audio) / SAMPLE_RATE
            pieces.append(silence)
            cursor += args.gap_seconds
        if not usable:
            continue
        wave = np.concatenate(pieces)
        clip_started = time.perf_counter()
        try:
            segments, _info = model.transcribe(
                wave,
                language='ja',
                task='transcribe',
                beam_size=1,
                temperature=0.0,
                condition_on_previous_text=False,
                vad_filter=False,
                word_timestamps=args.word_timestamps,
            )
        except Exception as error:
            print(f'  transcribe failed on chunk {chunk_index}: {error}', flush=True)
            for item in usable:
                handle.write(json.dumps({'hash': item['hash'], 'model': args.model, 'text': '',
                                         'duration': item['duration'], 'latency': 0,
                                         'chunk': chunk_index, 'prompt': False,
                                         'error': str(error)}, ensure_ascii=False) + '\n')
            handle.flush()
            continue
        texts: dict[str, list[str]] = {item['hash']: [] for item in usable}
        for segment in segments:
            words = segment.words if args.word_timestamps else None
            if words:
                for word in words:
                    midpoint = (word.start + word.end) / 2
                    owner = None
                    for start, end, item in spans:
                        if start <= midpoint < end:
                            owner = item
                            break
                    if owner is None:
                        # Word midpoint landed in a silence gap: whisper's timing drifts early, so
                        # attach to the clip edge that is closest instead of always the previous one.
                        owner = min(spans, key=lambda entry: min(abs(midpoint - entry[0]), abs(midpoint - entry[1])))[2]
                    texts[owner['hash']].append(word.word)
            else:
                midpoint = (segment.start + segment.end) / 2
                owner = None
                for start, end, item in spans:
                    if start <= midpoint < end:
                        owner = item
                        break
                if owner is None:
                    owner = min(spans, key=lambda entry: min(abs(midpoint - entry[0]), abs(midpoint - entry[1])))[2]
                texts[owner['hash']].append(segment.text)
        elapsed = time.perf_counter() - clip_started
        total_audio += len(wave) / SAMPLE_RATE
        total_wall += elapsed
        for item in usable:
            handle.write(json.dumps({
                'hash': item['hash'],
                'model': args.model,
                'text': ''.join(texts[item['hash']]).strip(),
                'duration': round(item['duration'], 3),
                'latency': round(elapsed / len(usable), 3),
                'chunk': chunk_index,
                'prompt': False,
            }, ensure_ascii=False) + '\n')
        handle.flush()
        processed += len(usable)
        if (chunk_index + 1) % 10 == 0 or chunk_index + 1 == len(chunks):
            wall = time.time() - started
            print(f'  chunk {chunk_index + 1}/{len(chunks)}  clips={processed}/{len(items)}  '
                  f'{total_audio / max(total_wall, 1e-9):.2f}x realtime  wall={wall:.0f}s  '
                  f'eta={(len(chunks) - chunk_index - 1) * wall / (chunk_index + 1):.0f}s', flush=True)
    handle.close()
    print(f'{args.model}: {len(items)} clips in chunks of {args.chunk_seconds}s -> {out}', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
