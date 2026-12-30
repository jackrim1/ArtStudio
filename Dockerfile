FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    LINE_DRAWING_MODELS_DIR=/app/models

# libgomp1 is required by onnxruntime on Debian slim; libglib2.0-0 by opencv-python-headless
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY pyproject.toml ./
COPY backend ./backend
RUN pip install --no-cache-dir .

# Bake the ONNX line-drawing weights (TEED + Grounding DINO Tiny FP16 multi-phrase)
# into the image so cold boots never hit Hugging Face or use the SQLite volume
RUN python -m backend.line_drawing_engine --download --models-dir /app/models

COPY alembic.ini ./
COPY alembic ./alembic
COPY index.html styles.css start.sh ./
COPY src ./src
COPY assets ./assets

RUN chmod +x /app/start.sh

EXPOSE 8000

CMD ["/app/start.sh"]
