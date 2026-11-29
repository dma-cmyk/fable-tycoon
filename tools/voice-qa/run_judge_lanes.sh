#!/usr/bin/env bash
# Judge candidates with N parallel agy lanes, restarting until nothing is pending.
#
# Each lane owns a disjoint shard of the candidate list (`--shard k/N`) and its own judged/batches
# files, so two processes never write the same file. tools/voice-qa/agy_judge.py enforces the
# machine-wide limits through /tmp/voiceqa-agy-slots: at most LANES agy calls at once, launches
# STAGGER_SECONDS apart. Results are merged into .tmp/voiceqa/agy/judged.jsonl.
#
# Usage:
#   bash tools/voice-qa/run_judge_lanes.sh [candidates.jsonl]
#   LANES=2 SIZE=20 bash tools/voice-qa/run_judge_lanes.sh
#
# Stopping: `touch .tmp/voiceqa/agy/KILL` lets running batches finish and then exits.
set -uo pipefail
cd "$(dirname "$0")/../.."

PY=.tmp/venv/bin/python
QA=.tmp/voiceqa
CAND=${1:-$QA/candidates-live.jsonl}
SIZE=${SIZE:-20}
LANES=${LANES:-2}
ROUNDS=${ROUNDS:-10}

merge() {
  "$PY" - "$QA" <<'EOF'
import json, os, sys
qa = sys.argv[1]
rows, seen = [], set()
base = os.path.join(qa, 'agy/judged.jsonl')
# The base file holds verdicts from earlier single-lane runs and from the previous merge; keep them
# as authoritative and let the lane files fill in the rest.
paths = ([base] if os.path.exists(base) else []) + [os.path.join(qa, f'agy/judged-m{k}.jsonl')
                                                    for k in range(8)]
for path in paths:
    if not os.path.exists(path):
        continue
    for line in open(path, encoding='utf-8'):
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        if row['hash'] in seen:
            continue
        seen.add(row['hash'])
        rows.append(row)
with open(base, 'w', encoding='utf-8') as handle:
    for row in rows:
        handle.write(json.dumps(row, ensure_ascii=False) + '\n')
cand_path = os.path.join(qa, 'candidates-live.jsonl')
candidates = ([json.loads(line) for line in open(cand_path, encoding='utf-8') if line.strip()]
              if os.path.exists(cand_path) else [])
pending = [row for row in candidates if row['hash'] not in seen]
print(f'merged {len(rows)} judged; candidates {len(candidates)}; pending {len(pending)}')
EOF
}

for round in $(seq 1 "$ROUNDS"); do
  rm -f "$QA/agy/KILL"
  pids=()
  for k in $(seq 0 $((LANES - 1))); do
    "$PY" tools/voice-qa/agy_judge.py --candidates "$CAND" \
      --out "$QA/agy/judged-m$k.jsonl" --batches "$QA/agy/batches-m$k.jsonl" \
      --work "$QA/agy/work-m$k" --size "$SIZE" --lanes "$LANES" --shard "$k/$LANES" \
      --skip "$QA/agy/judged.jsonl" \
      >> "$QA/agy/lane$k.log" 2>&1 &
    pids+=("$!")
    sleep 2
  done
  status=0
  for pid in "${pids[@]}"; do
    wait "$pid" || status=$?
  done
  merge
  if [ -f "$QA/agy/KILL" ]; then
    echo "stopped by KILL file"
    exit 0
  fi
  pending=$("$PY" - "$QA" "$CAND" <<'EOF'
import json, sys
qa, cand = sys.argv[1], sys.argv[2]
seen = set()
try:
    for line in open(f'{qa}/agy/judged.jsonl', encoding='utf-8'):
        if line.strip():
            seen.add(json.loads(line)['hash'])
except FileNotFoundError:
    pass
rows = [json.loads(line) for line in open(cand, encoding='utf-8') if line.strip()]
print(sum(1 for row in rows if row['hash'] not in seen))
EOF
)
  echo "round $round finished (exit $status); pending $pending"
  [ "$pending" = "0" ] && break
done