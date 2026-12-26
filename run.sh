#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Warning: ffmpeg not found on PATH. MP3/WAV conversion and MP4 merging require ffmpeg." >&2
fi

if [ ! -d ".venv" ]; then
  python3 -m venv .venv
  .venv/bin/pip install --upgrade pip
  .venv/bin/pip install -r requirements.txt
fi

PORT="${PORT:-8000}"
echo "Starting Downloadbox at http://localhost:${PORT}"
exec .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port "${PORT}"
