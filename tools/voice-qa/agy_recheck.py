#!/usr/bin/env python3
"""Re-check the reading overrides: does VOICEVOX actually say the `spoken` pronunciation?

For Set A the expected reading is `spoken` (what `src/data/voiceReadings.json` asked the engine to
say), not the on-screen `text`. The judge is told exactly that, so a line whose audio still carries
the old reading comes back as `misread` with `heard_kana` / `correct_reading`.

Batches are 18–20 clips, two lanes at a time, launches ~20 s apart, 429 backed off — the same gate as
agy_judge.py (shared /tmp/voiceqa-agy-slots files).

Usage:
  .tmp/venv/bin/python tools/voice-qa/agy_recheck.py --items .tmp/voiceqa/setA.jsonl \
      --asr .tmp/voiceqa/asr-recheck.jsonl --out .tmp/voiceqa/recheck-judged.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import agy_judge  # reuse the launch gate, envelope parsing and JSON extraction
from ja_normalize import normalize_reading

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUBLIC = os.path.join(ROOT, 'public/assets')
QA = os.path.join(ROOT, '.tmp/voiceqa')
DEFAULT_MODEL = 'gemini-3.8-flash-high'

PROMPT = """あなたは日本語の音声読み上げ検査員です。作業ディレクトリに 01.mp3, 02.mp3, ... と batch.json があります。
batch.json の items には n（番号）, text（画面に表示される台詞）, spoken（この音声で実際に読ませたい読み）, expected_kana（spoken の読み。機械生成なので誤りを含むことがある）が入っています。

重要: この音声は「読みの指定」を付けて作り直したものです。判定の基準は text の見た目ではなく spoken です。
spoken は画面の text と表記が違うことがあります（例: text「市場に売る」/ spoken「いちばに売る」）。その場合、音声が「いちば」と読んでいれば正解です。

各 mp3 を実際に聞いて、spoken の通りの読みになっているかを判定してください。
- spoken と違う読みが聞こえたら "misread"。heard_kana に聞こえた通り、wrong_part に spoken の中でずれた語、correct_reading に spoken 側の正しい読みを書く。
- わずかな聞き取りの揺れ（1音の清濁・長音）だけなら "ok"。
- spoken の読みが聞き取れない・判断できないときは "unclear"。

厳守:
- サブエージェントや Agent/Task ツールを起動しない。自分で mp3 を聞く。
- ffmpeg などで音声を変換・分割・速度変更しない。
- 1クリップにつき1回の再生で判定し、迷ったクリップだけ2回目を聞く。
- 出力は JSON オブジェクト1個だけ。前置き・後書き・コードフェンス禁止。

出力形式:
{"items":[{"n":1,"heard_kana":"聞こえた通りのひらがな","verdict":"ok|misread|unclear","wrong_part":"ずれた語（spoken の表記）","correct_reading":"spoken 側の読み（ひらがな）","note":"短い日本語の説明"}]}"""


PROMPT_UNNATURAL = """あなたは日本語の音声読み上げ検査員です。作業ディレクトリに 01.mp3, 02.mp3, ... と batch.json があります。
batch.json の items には n（番号）, text（画面に表示される台詞）, spoken（この音声で実際に読ませたい読み）, expected_kana（spoken の読み）が入っています。

重要: この音声は「読みの指定」を付けて作り直したものです。判定の基準は text の見た目ではなく spoken です。
spoken は画面の text と表記が違うことがあります（例: text「市場に売る」/ spoken「いちば、に売る」）。その場合、音声が「いちば」と読んでいれば正解です。

各 mp3 を実際に聞いて、次のどれかを判定してください。
- spoken の通りに読めていて、不自然な間もない -> "ok"
- spoken と違う読みが聞こえた -> "misread"（wrong_part に spoken の中でずれた語、correct_reading に正しい読み）
- 読みは合っているが、語の途中や助詞の前で不自然に区切られている・語が壊れて聞こえる
  （読点を語中に入れた読み指定の副作用。例:「ウラン、ウデ」でウデの前に不自然な沈黙、「てん、し」で「てん」と「し」が分断される）-> "unnatural"
  （note にどこが不自然か、wrong_part に該当する spoken の表記を書く）
わずかな聞き取りの揺れ（1音の清濁・長音）だけなら "ok"。迷ったら "unclear"。

厳守:
- サブエージェントや Agent/Task ツールを起動しない。自分で mp3 を聞く。
- ffmpeg などで音声を変換・分割・速度変更しない。
- 1クリップにつき1回の再生で判定し、迷ったクリップだけ2回目を聞く。
- 出力は JSON オブジェクト1個だけ。前置き・後書き・コードフェンス禁止。

出力形式:
{"items":[{"n":1,"heard_kana":"聞こえた通りのひらがな","verdict":"ok|misread|unnatural|unclear","wrong_part":"該当する spoken の表記","correct_reading":"正しい読み（ひらがな）","note":"短い日本語の説明"}]}"""

VERDICTS_UNNATURAL = {'ok', 'misread', 'unnatural', 'unclear'}


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def write_jsonl(path: str, rows: list[dict]) -> None:
    with open(path, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--items', default=os.path.join(QA, 'setA.jsonl'))
    parser.add_argument('--asr', default=os.path.join(QA, 'asr-recheck.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'recheck-judged.jsonl'))
    parser.add_argument('--batches', default=os.path.join(QA, 'agy/recheck-batches.jsonl'))
    parser.add_argument('--work', default=os.path.join(QA, 'agy/recheck-work'))
    parser.add_argument('--size', type=int, default=18)
    parser.add_argument('--lanes', type=int, default=2)
    parser.add_argument('--shard', default='0/1')
    parser.add_argument('--skip', default=None)
    parser.add_argument('--limit', type=int, default=None)
    parser.add_argument('--model', default=DEFAULT_MODEL)
    parser.add_argument('--unnatural', action='store_true',
                        help='also flag unnatural pauses / broken words (Set C)')
    args = parser.parse_args()
    prompt = PROMPT_UNNATURAL if args.unnatural else PROMPT
    verdicts = VERDICTS_UNNATURAL if args.unnatural else agy_judge.VERDICTS
    shard_index, shard_count = (int(part) for part in args.shard.split('/'))

    asr = {row['hash']: row for row in read_jsonl(args.asr)}
    # The listening verdict does not need the transcript, so a clip is judged even while the whisper
    # pass is still running; `asr` is only carried along as a cross-check.
    items = [row for row in read_jsonl(args.items)
             if os.path.exists(os.path.join(PUBLIC, row['file']))]
    if shard_count > 1:
        items = [row for row in items
                 if sum(ord(char) for char in row['hash']) % shard_count == shard_index]
    done = {row['hash'] for row in read_jsonl(args.out)}
    if args.skip:
        done |= {row['hash'] for row in read_jsonl(args.skip)}
    pending = [row for row in items if row['hash'] not in done]
    if args.limit:
        pending = pending[:args.limit]
    print(f'items {len(items)}, judged {len(done)}, pending {len(pending)}', flush=True)

    os.makedirs(args.work, exist_ok=True)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)

    for batch_index in range(0, len(pending), args.size):
        batch = pending[batch_index:batch_index + args.size]
        batch_id = f'r{batch_index // args.size:04d}'
        workdir = os.path.join(args.work, batch_id)
        shutil.rmtree(workdir, ignore_errors=True)
        os.makedirs(workdir)
        manifest = []
        for index, row in enumerate(batch, 1):
            shutil.copyfile(os.path.join(PUBLIC, row['file']), os.path.join(workdir, f'{index:02d}.mp3'))
            manifest.append({
                'n': index,
                'text': row['text'],
                'spoken': row['spoken'],
                'expected_kana': normalize_reading(row['spoken']),
            })
        with open(os.path.join(workdir, 'batch.json'), 'w', encoding='utf-8') as handle:
            json.dump({'items': manifest}, handle, ensure_ascii=False, indent=1)

        expected_ns = list(range(1, len(batch) + 1))
        parsed = None
        attempts = 0
        rate_retries = 0
        started = time.time()
        elapsed = 0.0
        usage: dict = {}
        while attempts < 2 and parsed is None:
            attempts += 1
            stdout, stderr, elapsed = agy_judge.run_agy(workdir, prompt, args.model, lanes=args.lanes)
            combined = stdout + '\n' + stderr
            if 'RESOURCE_EXHAUSTED' in combined or 'rate limit' in combined.lower():
                rate_retries += 1
                backoff = 240 * (2 ** (rate_retries - 1))
                print(f'{batch_id}: RESOURCE_EXHAUSTED — backing off {backoff}s', flush=True)
                if rate_retries >= 4:
                    return 3
                attempts -= 1
                time.sleep(backoff)
                continue
            text, usage = agy_judge.parse_envelope(stdout)
            try:
                payload = agy_judge.extract_json(text)
                entries = {entry['n']: entry for entry in payload['items']}
                missing = [n for n in expected_ns if n not in entries]
                if missing:
                    raise ValueError(f'missing n={missing}')
                bad = [e['verdict'] for e in entries.values() if e.get('verdict') not in verdicts]
                if bad:
                    raise ValueError(f'bad verdict {bad[:3]}')
                parsed = entries
            except (ValueError, KeyError, TypeError, json.JSONDecodeError) as error:
                print(f'{batch_id}: parse failure (attempt {attempts}): {error}', flush=True)
                time.sleep(2)

        if parsed is None:
            write_jsonl(args.batches, read_jsonl(args.batches) + [{
                'batch': batch_id, 'count': len(batch), 'status': 'parse_failed',
                'elapsed': round(elapsed, 1)}])
            continue

        rows = []
        for index, row in enumerate(batch, 1):
            entry = parsed[index]
            rows.append({
                'hash': row['hash'],
                'voiceKey': row['voiceKey'],
                'speaker': row['speaker'],
                'groups': row.get('groups'),
                'text': row['text'],
                'spoken': row['spoken'],
                # The machine reading of `text` (what it used to be) makes the
                # "still wrong" cases self-explanatory in the report.
                'text_kana': normalize_reading(row['text']),
                'spoken_kana': normalize_reading(row['spoken']),
                'asr': (asr.get(row['hash']) or {}).get('text', ''),
                'verdict': entry['verdict'],
                'heard_kana': str(entry.get('heard_kana') or ''),
                'wrong_part': str(entry.get('wrong_part') or ''),
                'correct_reading': str(entry.get('correct_reading') or ''),
                'note': str(entry.get('note') or ''),
                'batch': batch_id,
                'model': args.model,
                'elapsed': round(elapsed, 1),
            })
        write_jsonl(args.out, read_jsonl(args.out) + rows)
        counts = {}
        for row in rows:
            counts[row['verdict']] = counts.get(row['verdict'], 0) + 1
        write_jsonl(args.batches, read_jsonl(args.batches) + [{
            'batch': batch_id, 'count': len(batch), 'status': 'ok', 'elapsed': round(elapsed, 1),
            'usage': usage, 'verdicts': counts}])
        print(f'{batch_id}: {len(rows)} clips in {elapsed:.0f}s {counts}', flush=True)
        shutil.rmtree(workdir, ignore_errors=True)
        if os.path.exists(os.path.join(QA, 'agy/KILL')):
            print('KILL file present — stopping', flush=True)
            return 75

    print('done', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())