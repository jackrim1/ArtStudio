#!/usr/bin/env sh
set -eu

mkdir -p /app/data/uploads /app/data/thumbnails /app/data/line_drawings
alembic upgrade head
exec uvicorn backend.main:app \
  --host 0.0.0.0 \
  --port 8000 \
  --proxy-headers \
  --forwarded-allow-ips="*"
