#!/usr/bin/env python3
"""Judge candidate clips by listening, with agy + gemini-3.8-flash-high.

Batches of ~18 clips are copied into a fresh temp directory as 01.mp3, 02.mp3, ... together with
batch.json (expected text + machine reading per clip), then one agy call runs from that directory so
the model can open the audio files. Batches run one at a time. Results are appended to
judged.jsonl and finished batches are skipped on the next run, so the process is resumable.

Usage:
  .tmp/venv/bin/python tools/voice-qa/agy_judge.py --candidates .tmp/voiceqa/candidates.jsonl
  .tmp/venv/bin/python tools/voice-qa/agy_judge.py --candidates ... --limit 3   # smoke test
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PUBLIC = os.path.join(ROOT, 'public/assets')
QA = os.path.join(ROOT, '.tmp/voiceqa')
AGY = os.path.expanduser('~/.local/bin/agy')
DEFAULT_MODEL = 'gemini-3.8-flash-high'

PROMPT = """あなたは日本語の音声読み上げ検査員です。作業ディレクトリに 01.mp3, 02.mp3, ... と batch.json があります。
batch.json の items には n（番号）, text（本来読み上げるべき台詞）, expected_kana（機械生成の読み。誤りを含むことがある）, watch（読みが割れやすい語）が入っています。

ファイル名の数字がそのまま n です（01.mp3 -> n=1）。items と同じ件数だけ、1件も漏らさず返してください。
各 mp3 を実際に聞いて、text の内容が正しく読まれているかを判定してください。見るのは「読み間違い」だけです。
- 漢字の誤読（例: 文脈上「いちば」と読むべき市場を「しじょう」と読む、またはその逆）
- 数字・単位の読み違い（例: 一八〇パーセント、三百五十億ドル、十兆円）
- 固有名詞（地名・人名・会社名）の不自然な読み
- 英字を1文字ずつ読むか単語として読むかの取り違え
- 同じ語の読みが文脈に合っていない（「大人」を「だいにん」、「今日」を「こんにち」、「人気」を「じんき」など）
判定しないもの: 声質・感情・抑揚・アクセント（意味が変わる場合を除く）・間の取り方・言い直し。
助詞や語尾がわずかに違うだけ、聞き取りの揺れで1音違うだけの場合は "ok" にしてください。迷ったら "unclear"。

expected_kana は機械生成なので信用しすぎず、text の文脈から正しい読みを自分で判断してください。

厳守:
- サブエージェントや Agent/Task ツールを起動しない。自分で mp3 を聞く。
- ffmpeg などで音声を変換・分割・速度変更しない。01.mp3 をそのまま聞く。
- 1クリップにつき1回の再生で判定し、どうしても迷ったクリップだけ2回目を聞く。
- 出力は JSON オブジェクト1個だけ。前置き・後書き・コードフェンス禁止。

出力形式:
{"items":[{"n":1,"heard_kana":"聞こえた通りのひらがな","expected_kana":"正しい読みのひらがな","verdict":"ok|misread|unclear","wrong_part":"誤って読まれた箇所（textの表記）","correct_reading":"正しい読み（ひらがな）","note":"短い日本語の説明"}]}"""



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


VERDICTS = {'ok', 'misread', 'unclear'}


def validate(payload: dict, expected_ns: list[int]) -> list[dict]:
    items = payload.get('items')
    if not isinstance(items, list):
        raise ValueError('missing items array')
    by_n = {}
    for entry in items:
        if not isinstance(entry, dict):
            raise ValueError('item is not an object')
        n = entry.get('n')
        if not isinstance(n, int):
            raise ValueError(f'bad n: {n!r}')
        verdict = entry.get('verdict')
        if verdict not in VERDICTS:
            raise ValueError(f'bad verdict for n={n}: {verdict!r}')
        by_n[n] = {
            'n': n,
            'heard_kana': str(entry.get('heard_kana') or ''),
            'expected_kana': str(entry.get('expected_kana') or ''),
            'verdict': verdict,
            'wrong_part': str(entry.get('wrong_part') or ''),
            'correct_reading': str(entry.get('correct_reading') or ''),
            'note': str(entry.get('note') or ''),
        }
    missing = [n for n in expected_ns if n not in by_n]
    if missing:
        raise ValueError(f'response missing n={missing}')
    return [by_n[n] for n in expected_ns]


LAUNCH_LOCK = '/tmp/voiceqa-agy-launch.lock'
LAUNCH_STAMP = '/tmp/voiceqa-agy-launch.stamp'
LAUNCH_LOG = '/tmp/voiceqa-agy-launch.log'
SLOT_DIR = '/tmp/voiceqa-agy-slots'
STAGGER_SECONDS = 20.0


@contextlib.contextmanager
def launch_gate(lanes: int):
    """At most `lanes` agy calls machine-wide, and launches >= STAGGER_SECONDS apart.

    Two independent agy_judge processes share these files, so the limits hold across them.
    """
    os.makedirs(SLOT_DIR, exist_ok=True)
    held = None
    while held is None:
        for index in range(lanes):
            handle = open(os.path.join(SLOT_DIR, f'slot{index}.lock'), 'a+')
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                handle.close()
                continue
            held = handle
            break
        if held is None:
            time.sleep(5)
    try:
        with open(LAUNCH_LOCK, 'a+') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            now = time.time()
            last = 0.0
            if os.path.exists(LAUNCH_STAMP):
                try:
                    last = float(open(LAUNCH_STAMP).read().strip() or 0)
                except ValueError:
                    last = 0.0
            wait = last + STAGGER_SECONDS - now
            if wait > 0:
                time.sleep(wait)
            with open(LAUNCH_STAMP, 'w') as stamp:
                stamp.write(str(time.time()))
            with open(LAUNCH_LOG, 'a') as log:
                log.write(f'{time.strftime("%H:%M:%S")} pid={os.getpid()} slot={index}\n')
        yield
    finally:
        fcntl.flock(held, fcntl.LOCK_UN)
        held.close()


def run_agy(workdir: str, prompt: str, model: str, lanes: int = 2) -> tuple[str, str, float]:
    started = time.time()
    with launch_gate(lanes):
        process = subprocess.run(
            [AGY, '-p', prompt, '--model', model, '--output-format', 'json',
             '--dangerously-skip-permissions', '--print-timeout', '0'],
            cwd=workdir,
            capture_output=True,
            text=True,
            timeout=3600,
        )
    elapsed = time.time() - started
    return process.stdout, process.stderr, elapsed


def parse_envelope(stdout: str) -> tuple[str, dict]:
    """agy --output-format json wraps the answer; pull out the text and the usage block."""
    stdout = stdout.strip()
    if not stdout:
        return '', {}
    try:
        envelope = json.loads(stdout)
    except ValueError:
        return stdout, {}
    if not isinstance(envelope, dict):
        return stdout, {}
    usage = envelope.get('usage') or envelope.get('stats') or {}
    for key in ('result', 'response', 'text', 'content', 'output', 'message'):
        value = envelope.get(key)
        if isinstance(value, str) and value.strip():
            return value, usage
    # Some versions nest the answer one level deeper.
    for value in envelope.values():
        if isinstance(value, dict):
            for key in ('result', 'response', 'text', 'content'):
                inner = value.get(key)
                if isinstance(inner, str) and inner.strip():
                    return inner, usage
    return stdout, usage


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidates', default=os.path.join(QA, 'candidates.jsonl'))
    parser.add_argument('--out', default=os.path.join(QA, 'agy/judged.jsonl'))
    parser.add_argument('--batches', default=os.path.join(QA, 'agy/batches.jsonl'))
    parser.add_argument('--work', default=os.path.join(QA, 'agy/work'))
    parser.add_argument('--size', type=int, default=18)
    parser.add_argument('--limit', type=int, default=None, help='stop after N new batches')
    parser.add_argument('--model', default=DEFAULT_MODEL)
    parser.add_argument('--start-batch', type=int, default=0)
    parser.add_argument('--lanes', type=int, default=2,
                        help='max agy calls running machine-wide (default 2)')
    parser.add_argument('--shard', default='0/1',
                        help='take every Nth candidate, as K/N — lets two lanes work disjoint sets')
    parser.add_argument('--skip', default=None,
                        help='jsonl of rows already judged by another lane/shared file')
    args = parser.parse_args()
    model = args.model
    shard_index, shard_count = (int(part) for part in args.shard.split('/'))

    candidates = read_jsonl(args.candidates)
    if shard_count > 1:
        # Shard on the hash, not the list index: the candidate list is rebuilt between rounds
        # (whisper keeps adding clips), so an index-based split would hand the same clip to both
        # lanes. The hash split stays disjoint however the list is ordered.
        candidates = [row for row in candidates
                      if sum(ord(char) for char in row['hash']) % shard_count == shard_index]
    judged = read_jsonl(args.out)
    done_hashes = {row['hash'] for row in judged}
    if args.skip:
        done_hashes |= {row['hash'] for row in read_jsonl(args.skip)}
    pending = [row for row in candidates if row['hash'] not in done_hashes]
    # A line rewritten by another worker loses its old hash and gen-voice prunes the old mp3, so a
    # candidate list built minutes ago can point at a file that no longer exists. Skip (and record)
    # those instead of crashing mid-batch.
    missing = [row for row in pending if not os.path.exists(os.path.join(PUBLIC, row['file']))]
    if missing:
        os.makedirs(os.path.dirname(args.out), exist_ok=True)
        with open(os.path.join(os.path.dirname(args.out), 'skipped-missing.jsonl'), 'a',
                  encoding='utf-8') as handle:
            for row in missing:
                handle.write(json.dumps({'hash': row['hash'], 'file': row['file'],
                                         'text': row['text']}, ensure_ascii=False) + '\n')
        missing_hashes = {row['hash'] for row in missing}
        pending = [row for row in pending if row['hash'] not in missing_hashes]
        print(f'skipped {len(missing)} candidates whose mp3 was pruned', flush=True)
    print(f'candidates {len(candidates)}, judged {len(judged)}, pending {len(pending)}', flush=True)

    os.makedirs(args.work, exist_ok=True)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)

    batches = [pending[i:i + args.size] for i in range(0, len(pending), args.size)]
    new_batches = 0
    for batch_index, batch in enumerate(batches):
        if batch_index < args.start_batch:
            continue
        if args.limit is not None and new_batches >= args.limit:
            print(f'stopping after --limit {args.limit} batches')
            break
        batch_id = f'b{batch_index:04d}'
        workdir = os.path.join(args.work, batch_id)
        shutil.rmtree(workdir, ignore_errors=True)
        os.makedirs(workdir)
        manifest_items = []
        for position, row in enumerate(batch, 1):
            n = position
            shutil.copyfile(os.path.join(PUBLIC, row['file']), os.path.join(workdir, f'{n:02d}.mp3'))
            manifest_items.append({
                'n': n,
                'text': row['text'],
                'expected_kana': row['expected_kana'],
                # 読みが割れやすい語。重点的に確認させる。
                'watch': [token.split(':', 1)[1] for token in (row.get('risky') or [])][:6],
            })
        with open(os.path.join(workdir, 'batch.json'), 'w', encoding='utf-8') as handle:
            json.dump({'items': manifest_items}, handle, ensure_ascii=False, indent=1)

        expected_ns = list(range(1, len(batch) + 1))
        attempts = 0
        parsed = None
        stdout_total = ''
        usage: dict = {}
        elapsed = 0.0
        error = None
        rate_retries = 0
        while attempts < 2 and parsed is None:
            attempts += 1
            stdout, stderr, elapsed = run_agy(workdir, PROMPT, model, lanes=args.lanes)
            stdout_total = stdout
            with open(os.path.join(workdir, f'raw-{attempts}.txt'), 'w', encoding='utf-8') as handle:
                handle.write(stdout + '\n---STDERR---\n' + stderr)
            combined = stdout + '\n' + stderr
            if 'RESOURCE_EXHAUSTED' in combined or 'rate limit' in combined.lower():
                rate_retries += 1
                backoff = 240 * (2 ** (rate_retries - 1))
                print(f'{batch_id}: RESOURCE_EXHAUSTED after {elapsed:.0f}s — '
                      f'backing off {backoff}s (retry {rate_retries}/4)', flush=True)
                write_jsonl(args.batches, read_jsonl(args.batches) + [{
                    'batch': batch_id, 'count': len(batch), 'status': 'resource_exhausted',
                    'elapsed': round(elapsed, 1), 'attempt': attempts, 'retry': rate_retries,
                    'stderr': stderr[-1000:],
                }])
                if rate_retries >= 4:
                    print(f'{batch_id}: giving up after {rate_retries} rate-limit retries', flush=True)
                    return 3
                attempts -= 1
                time.sleep(backoff)
                continue
            dispatch_text, usage = parse_envelope(stdout)
            try:
                parsed = validate(extract_json(dispatch_text), expected_ns)
            except (ValueError, json.JSONDecodeError) as parse_error:
                error = str(parse_error)
                print(f'{batch_id}: parse failure (attempt {attempts}): {error}', flush=True)
                time.sleep(2)

        if parsed is None:
            write_jsonl(args.batches, read_jsonl(args.batches) + [{
                'batch': batch_id, 'count': len(batch), 'status': 'parse_failed',
                'elapsed': round(elapsed, 1), 'error': error, 'output': stdout_total[-3000:],
            }])
            continue

        timestamp = int(time.time())
        rows = []
        for entry, source in zip(parsed, batch):
            rows.append({
                **{key: source.get(key) for key in ('hash', 'voiceKey', 'speaker', 'text', 'file',
                                                   'asr', 'expected_kana', 'asr_kana', 'cer', 'risky', 'groups')},
                'n': entry['n'],
                'batch': batch_id,
                'model': model,
                'verdict': entry['verdict'],
                'heard_kana': entry['heard_kana'],
                'judge_expected_kana': entry['expected_kana'],
                'wrong_part': entry['wrong_part'],
                'correct_reading': entry['correct_reading'],
                'note': entry['note'],
                'attempts': attempts,
                'batch_elapsed': round(elapsed, 1),
                'usage': usage,
                'ts': timestamp,
            })
        judged = read_jsonl(args.out) + rows
        write_jsonl(args.out, judged)
        counts = {}
        for row in rows:
            counts[row['verdict']] = counts.get(row['verdict'], 0) + 1
        write_jsonl(args.batches, read_jsonl(args.batches) + [{
            'batch': batch_id, 'count': len(batch), 'status': 'ok', 'elapsed': round(elapsed, 1),
            'attempts': attempts, 'usage': usage, 'verdicts': counts, 'hashes': [r['hash'] for r in rows],
        }])
        token_note = ''
        if usage:
            token_note = ' usage=' + json.dumps(usage, ensure_ascii=False)[:160]
        print(f'{batch_id}: {len(rows)} clips in {elapsed:.0f}s {counts}{token_note}', flush=True)
        new_batches += 1
        shutil.rmtree(workdir, ignore_errors=True)
        if os.path.exists(os.path.join(QA, 'agy/KILL')):
            print('KILL file present — stopping cleanly between batches', flush=True)
            return 75

    print('done', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
