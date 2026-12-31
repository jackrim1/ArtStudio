import time
from collections.abc import Generator
from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from backend.config import get_settings
from backend.observability import add_server_timing, get_logger

_db_log = get_logger("db")


class Base(DeclarativeBase):
    """Base class for all SQLAlchemy ORM models (like ApplicationRecord in Rails)."""


def build_engine(database_url: str):
    is_sqlite = database_url.startswith("sqlite")
    connect_args = {"check_same_thread": False, "timeout": 15.0} if is_sqlite else {}
    engine = create_engine(database_url, connect_args=connect_args, future=True)

    # Enable foreign-key enforcement, WAL concurrency, and busy timeout in SQLite
    if is_sqlite:
        @event.listens_for(engine, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record):
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.close()

    @event.listens_for(engine, "before_cursor_execute")
    def _before_cursor_execute(conn, _cursor, _statement, _parameters, _context, _executemany):
        conn.info.setdefault("_query_start_times", []).append(time.perf_counter())

    @event.listens_for(engine, "after_cursor_execute")
    def _after_cursor_execute(conn, _cursor, statement, _parameters, _context, _executemany):
        stack = conn.info.get("_query_start_times")
        if not stack:
            return
        elapsed_ms = (time.perf_counter() - stack.pop()) * 1000.0
        add_server_timing("db", elapsed_ms)
        if elapsed_ms >= 100.0:
            compact_sql = " ".join(statement.split())[:160]
            _db_log.warning(
                "slow_sql_query",
                extra={"elapsed_ms": round(elapsed_ms, 1), "sql": compact_sql},
            )

    return engine


settings = get_settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)
settings.uploads_dir.mkdir(parents=True, exist_ok=True)
settings.thumbnails_dir.mkdir(parents=True, exist_ok=True)

engine = build_engine(settings.resolved_database_url)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    """Per-request DB session dependency injected into FastAPI routes."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
