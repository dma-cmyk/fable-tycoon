#!/usr/bin/env python3
"""Second opinion on `misread` verdicts: ask agy again, but as a binary choice.

The prompted-whisper spot check in spotcheck.py cannot refute a homograph call: whisper writes
市場 no matter which reading it heard, so 市場→しじょう always looks "disputed". This tool asks
the listener a narrower question instead — of the two candidate readings, which one is in the
audio? — which is much harder to get wrong than a free-form verdict.

Each row is judged by exactly one question, so a batch of 20 stays one agy call. Results are
written to spotcheck2.jsonl with status "verified" (the judge's reading was confirmed) or
"disputed" (the audio actually carries the other reading). Rows with no usable pair are skipped
and left to the prompted-whisper check.

Usage:
  .tmp/venv/bin/python tools/voice-qa/agy_verify.py --judged .tmp/voiceqa/agy/judged.jsonl \
      --out .tmp/voiceqa/agy/spotcheck2.jsonl
"""

from __future__ import annotations

import argparse
import difflib
import json
import os
import re
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ja_normalize import normalize_reading  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUBLIC = os.path.join(ROOT, 'public/assets')
QA = os.path.join(ROOT, '.tmp/voiceqa')
AGY = os.path.expanduser('~/.local/bin/agy')
DEFAULT_MODEL = 'gemini-3.8-flash-high'

PROMPT = """あなたは日本語の音声読み上げ検査員です。作業ディレクトリに 01.mp3, 02.mp3, ... と batch.json があります。
batch.json の items には n（番号）, text（台詞全体）, question（その中の注目語）, option_a と option_b（読みの候補）が入っています。

各 mp3 を聞き、question の語が option_a と option_b のどちらで読まれているかを答えてください。
- 前後の文脈ではなく、実際に聞こえた音だけで判断してください。
- どちらとも言えない場合だけ "unknown"。迷って片方に寄せられそうなら、聞こえた音に近い方を選んでください。
- 1クリップにつき1回の再生で判定してください。

厳守:
- サブエージェントや Agent/Task ツールを起動しない。自分で mp3 を聞く。
- ffmpeg などで音声を変換・分割・速度変更しない。
- 出力は JSON オブジェクト1個だけ。前置き・後書き・コードフェンス禁止。

出力形式:
{"items":[{"n":1,"choice":"a|b|unknown","heard":"聞こえた通りのひらがな","note":"短い説明"}]}"""


def read_jsonl(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    return [json.loads(line) for line in open(path, encoding='utf-8') if line.strip()]


def write_jsonl(path: str, rows: list[dict]) -> None:
    with open(path, 'w', encoding='utf-8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + '\n')


def extract_json(text: str) -> dict:
    text = text.strip()
    fence = re.search(r'```(?:json)?\s*(.*?)```', text, re.S)
    if fence:
        text = fence.group(1).strip()
    start = text.find('{')
    if start == -1:
        raise ValueError('no JSON object in output')
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == '{':
            depth += 1
        elif char == '}':
            depth -= 1
            if depth == 0:
                return json.loads(text[start:index + 1])
    raise ValueError('unbalanced JSON object in output')


def differing_span(row: dict) -> tuple[str, str] | None:
    """The one place where the expected and the heard reading differ, as (expected, heard).

    The judge answers with a whole-sentence kana string, so the misread itself is the single
    contiguous difference between judge_expected_kana and heard_kana. Requiring exactly one such
    block keeps the either/or question honest: if the sentence differs in several places, "which of
    these two readings did you hear" no longer identifies the misread.
    """
    expected = normalize_reading(row.get('judge_expected_kana') or '')
    heard = normalize_reading(row.get('heard_kana') or '')
    if not expected or not heard:
        return None
    matcher = difflib.SequenceMatcher(None, expected, heard, autojunk=False)
    blocks = [block for block in matcher.get_opcodes() if block[0] != 'equal']
    if len(blocks) != 1:
        return None
    _tag, exp_start, exp_end, heard_start, heard_end = blocks[0]
    option_a = expected[exp_start:exp_end]
    option_b = heard[heard_start:heard_end]
    if not option_a or not option_b or option_a == option_b:
        return None
    return option_a, option_b


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--judged', default=os.path.join(QA, 'agy/judged.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'agy/spotcheck2.jsonl'))
    parser.add_argument('--work', default=os.path.join(QA, 'agy/verify-work'))
    parser.add_argument('--size', type=int, default=18)
    parser.add_argument('--model', default=DEFAULT_MODEL)
    parser.add_argument('--lanes', type=int, default=2)
    parser.add_argument('--limit', type=int, default=None)
    args = parser.parse_args()

    import agy_judge  # shares the launch gate and envelope parsing

    judged = read_jsonl(args.judged)
    done = {row['hash'] for row in read_jsonl(args.out)}
    pending = []
    for row in judged:
        if row['verdict'] != 'misread' or row['hash'] in done:
            continue
        wrong_part = (row.get('wrong_part') or '').strip()
        if not wrong_part:
            continue
        pair = differing_span(row)
        if pair is None:
            # The two readings differ in more than one place, so a single either/or question cannot
            # express the answer. Those rows keep the agy verdict and are left unverified.
            continue
        pending.append({**row, 'option_a': pair[0], 'option_b': pair[1]})

    if args.limit:
        pending = pending[:args.limit]
    print(f'candidates for binary verification: {len(pending)}', flush=True)

    os.makedirs(args.work, exist_ok=True)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    rows_out = []
    for batch_index in range(0, len(pending), args.size):
        batch = pending[batch_index:batch_index + args.size]
        batch_id = f'v{batch_index // args.size:04d}'
        workdir = os.path.join(args.work, batch_id)
        shutil.rmtree(workdir, ignore_errors=True)
        os.makedirs(workdir)
        items = []
        for index, row in enumerate(batch, 1):
            shutil.copyfile(os.path.join(PUBLIC, row['file']), os.path.join(workdir, f'{index:02d}.mp3'))
            items.append({
                'n': index,
                'text': row['text'],
                'question': row['wrong_part'],
                'option_a': row['option_a'],
                'option_b': row['option_b'],
            })
        with open(os.path.join(workdir, 'batch.json'), 'w', encoding='utf-8') as handle:
            json.dump({'items': items}, handle, ensure_ascii=False, indent=1)

        started = time.time()
        stdout, stderr, elapsed = agy_judge.run_agy(workdir, PROMPT, args.model, lanes=args.lanes)
        combined = stdout + '\n' + stderr
        if 'RESOURCE_EXHAUSTED' in combined or 'rate limit' in combined.lower():
            print(f'{batch_id}: RESOURCE_EXHAUSTED — stopping', flush=True)
            break
        try:
            payload = extract_json(agy_judge.parse_envelope(stdout)[0])
            entries = {entry['n']: entry for entry in payload['items']}
        except (ValueError, KeyError, TypeError) as error:
            print(f'{batch_id}: parse failure: {error}', flush=True)
            continue

        for index, row in enumerate(batch, 1):
            entry = entries.get(index)
            if entry is None:
                continue
            choice = str(entry.get('choice') or '').lower()
            # option_a is the correct reading, option_b is what the first judge said it heard.
            # Picking b therefore confirms the misread; picking a means the audio carries the
            # expected reading and the first call is disputed.
            status = {'b': 'verified', 'a': 'disputed', 'unknown': 'unknown'}.get(choice, 'unknown')
            rows_out.append({
                'hash': row['hash'],
                'voiceKey': row['voiceKey'],
                'text': row['text'],
                'wrong_part': row['wrong_part'],
                'judge_correct_reading': row['option_a'],
                'judge_wrong_reading': row['option_b'],
                'choice': choice,
                'heard': str(entry.get('heard') or ''),
                'note': str(entry.get('note') or ''),
                'status': status,
                'batch': batch_id,
                'elapsed': round(elapsed, 1),
            })
        write_jsonl(args.out, read_jsonl(args.out) + [
            row for row in rows_out if row['batch'] == batch_id])
        counts = {}
        for row in rows_out:
            if row['batch'] == batch_id:
                counts[row['status']] = counts.get(row['status'], 0) + 1
        print(f'{batch_id}: {len(batch)} clips in {elapsed:.0f}s {counts}', flush=True)
        shutil.rmtree(workdir, ignore_errors=True)

    print(f'wrote {len(read_jsonl(args.out))} verifications -> {args.out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())