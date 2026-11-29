#!/usr/bin/env bash
# End-to-end mispronunciation QA for the voice library.
#
#   1. dump every voiced item (hash / voiceKey / speaker / text / groups / file)
#   2. transcribe every clip with faster-whisper (chunked, resumable)
#   3. score each clip: reading CER + risky tokens
#   4. sample a CER-stratified calibration set and judge it, then pick a threshold
#   5. select candidates, judge them by listening with agy + gemini-3.8-flash-high
#   6. spot-check misreads with whisper + the expected text as prompt
#   7. write findings.jsonl / findings-summary.md
#
# Everything after step 2 is resumable; re-running only appends what is missing.
# Run from the repository root:
#   bash tools/voice-qa/run_pipeline.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

PY=.tmp/venv/bin/python
QA=.tmp/voiceqa
MODEL=${MODEL:-small}

mkdir -p "$QA"

# 1. items (read-only; exits before any VOICEVOX call)
node tools/gen-voice.mjs --dump-items=$QA/items.jsonl

# 2. transcription (nice 10, 4 threads, int8; resumable)
nice -n 10 "$PY" tools/voice-qa/whisper_concat.py --model "$MODEL" \
  --chunk-seconds 28 --gap-seconds 0.8

# 3. scoring
"$PY" tools/voice-qa/score.py --asr "$QA/asr-$MODEL-concat.jsonl" --out "$QA/scored.jsonl"

# 4. calibration sample (~54 clips) + judging + threshold evaluation
"$PY" tools/voice-qa/calibrate.py --scored "$QA/scored.jsonl" --sheet
"$PY" tools/voice-qa/agy_judge.py --candidates "$QA/calibration-candidates.jsonl" \
  --out "$QA/agy/judged-calibration.jsonl" --batches "$QA/agy/batches-calibration.jsonl" \
  --work "$QA/agy/work-calibration" --size 18
"$PY" tools/voice-qa/calibrate.py --scored "$QA/scored.jsonl" --evaluate \
  --judged "$QA/agy/judged-calibration.jsonl"

# 5. candidates (threshold from step 4) and listening
"$PY" tools/voice-qa/select_candidates.py --scored "$QA/scored.jsonl" \
  --threshold "${THRESHOLD:-0.10}" --max "${MAX_CANDIDATES:-300}" --reserve 40 \
  --out "$QA/candidates.jsonl"
"$PY" tools/voice-qa/agy_judge.py --candidates "$QA/candidates.jsonl" \
  --out "$QA/agy/judged.jsonl" --batches "$QA/agy/batches.jsonl" \
  --work "$QA/agy/work" --size 18

# 6. second opinion on the misread verdicts
"$PY" tools/voice-qa/spotcheck.py --judged "$QA/agy/judged.jsonl" --out "$QA/agy/spotcheck.jsonl"

# 7. findings
cat "$QA/agy/judged.jsonl" "$QA/agy/judged-calibration.jsonl" > "$QA/agy/judged-all.jsonl"
"$PY" tools/voice-qa/report.py --judged "$QA/agy/judged-all.jsonl" \
  --spotcheck "$QA/agy/spotcheck.jsonl" --scored "$QA/scored.jsonl" \
  --batches "$QA/agy/batches.jsonl" --meta "$QA/run-meta.json"
