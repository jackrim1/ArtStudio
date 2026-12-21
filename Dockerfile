FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY pyproject.toml ./
COPY backend ./backend
RUN pip install --no-cache-dir .

COPY alembic.ini ./
COPY alembic ./alembic
COPY index.html styles.css start.sh ./
COPY src ./src
COPY assets ./assets

RUN chmod +x /app/start.sh

EXPOSE 8000

CMD ["/app/start.sh"]
