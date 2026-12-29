"""
Dual database adapter for MOG AI:
- Uses PostgreSQL (Neon) when DATABASE_URL is configured (supports sslmode=require & auto-reconnect).
- Falls back cleanly to local SQLite (data/mog_history.db) when DATABASE_URL is not set.
"""

from __future__ import annotations

import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator, Sequence
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

try:
    import psycopg2
    import psycopg2.extras

    PSYCOPG2_AVAILABLE = True
except Exception:
    psycopg2 = None  # type: ignore
    PSYCOPG2_AVAILABLE = False


def get_database_url() -> str:
    return os.getenv("DATABASE_URL", "").strip()


def is_postgres_enabled() -> bool:
    url = get_database_url()
    return url.startswith("postgres://") or url.startswith("postgresql://")


def _normalize_pg_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    parts = urlsplit(url)
    query_params = dict(parse_qsl(parts.query, keep_blank_values=True))
    # Ensure sslmode=require for Neon/cloud Postgres unless explicitly set
    if "sslmode" not in query_params:
        host = (parts.hostname or "").lower()
        if host not in {"localhost", "127.0.0.1", "::1"}:
            query_params["sslmode"] = "require"
    new_query = urlencode(query_params)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, parts.fragment))


class DBConn:
    """Unified connection wrapper supporting both SQLite and PostgreSQL."""

    def __init__(self, raw_conn: Any, is_pg: bool) -> None:
        self._conn = raw_conn
        self.is_pg = is_pg

    def _adapt_sql(self, sql: str) -> str:
        if self.is_pg:
            return sql.replace("?", "%s")
        return sql

    def execute(self, sql: str, params: Sequence[Any] = ()) -> Any:
        adapted = self._adapt_sql(sql)
        if self.is_pg:
            cur = self._conn.cursor(cursor_factory=psycopg2.extras.DictCursor)
            cur.execute(adapted, params)
            return cur
        return self._conn.execute(adapted, params)

    def fetchone(self, sql: str, params: Sequence[Any] = ()) -> Any:
        cur = self.execute(sql, params)
        row = cur.fetchone()
        if self.is_pg:
            cur.close()
        return row

    def fetchall(self, sql: str, params: Sequence[Any] = ()) -> list[Any]:
        cur = self.execute(sql, params)
        rows = cur.fetchall()
        if self.is_pg:
            cur.close()
        return rows

    def insert_returning_id(self, sql: str, params: Sequence[Any] = ()) -> int:
        if self.is_pg:
            sql_pg = sql.rstrip().rstrip(";") + " RETURNING id"
            cur = self.execute(sql_pg, params)
            row = cur.fetchone()
            cur.close()
            return int(row[0])
        cur = self.execute(sql, params)
        return int(cur.lastrowid)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


def _connect_postgres(url: str) -> Any:
    if not PSYCOPG2_AVAILABLE:
        raise RuntimeError(
            "Đã cấu hình DATABASE_URL nhưng chưa cài psycopg2-binary. Hãy chạy `pip install -r requirements.txt`."
        )
    dsn = _normalize_pg_url(url)
    last_err: Exception | None = None
    # Retry up to 3 times to gracefully handle Neon serverless cold wake-up / dropped idle links
    for attempt in range(3):
        try:
            return psycopg2.connect(
                dsn,
                connect_timeout=10,
                keepalives=1,
                keepalives_idle=30,
                keepalives_interval=10,
                keepalives_count=5,
            )
        except (psycopg2.OperationalError, psycopg2.InterfaceError) as exc:
            last_err = exc
            if attempt < 2:
                time.sleep(1.0 * (attempt + 1))
                continue
            raise
    if last_err:
        raise last_err
    raise RuntimeError("Không thể kết nối PostgreSQL.")


@contextmanager
def get_db(sqlite_path: Path) -> Iterator[DBConn]:
    if is_postgres_enabled():
        raw = _connect_postgres(get_database_url())
        conn = DBConn(raw, is_pg=True)
    else:
        raw = sqlite3.connect(sqlite_path)
        raw.row_factory = sqlite3.Row
        conn = DBConn(raw, is_pg=False)
    try:
        yield conn
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            conn.close()
        except Exception:
            pass


def init_database(sqlite_path: Path) -> str:
    """Create all required tables automatically on startup. Returns 'postgresql' or 'sqlite'."""
    with get_db(sqlite_path) as conn:
        if conn.is_pg:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS scans (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    age INTEGER,
                    gender TEXT,
                    goal TEXT,
                    overall_score DOUBLE PRECISION,
                    potential_score DOUBLE PRECISION,
                    used_model TEXT,
                    front_image_url TEXT,
                    side_image_url TEXT,
                    landmarks_json TEXT,
                    result_json TEXT NOT NULL,
                    owner_code TEXT NOT NULL DEFAULT 'ADMIN'
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS habits (
                    id SERIAL PRIMARY KEY,
                    scan_id TEXT,
                    title TEXT NOT NULL,
                    phase TEXT DEFAULT '7d',
                    created_at TEXT NOT NULL,
                    owner_code TEXT NOT NULL DEFAULT 'ADMIN'
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS habit_logs (
                    id SERIAL PRIMARY KEY,
                    habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
                    log_date TEXT NOT NULL,
                    completed INTEGER NOT NULL DEFAULT 1,
                    UNIQUE(habit_id, log_date)
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS invite_codes (
                    code TEXT PRIMARY KEY,
                    label TEXT NOT NULL DEFAULT '',
                    max_scans INTEGER NOT NULL DEFAULT 5,
                    used_scans INTEGER NOT NULL DEFAULT 0,
                    bound_token_hash TEXT,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    activated_at TEXT
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS scan_chats (
                    id SERIAL PRIMARY KEY,
                    scan_id TEXT NOT NULL,
                    owner_code TEXT NOT NULL DEFAULT 'ADMIN',
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS body_scans (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    age INTEGER,
                    gender TEXT,
                    height_cm DOUBLE PRECISION,
                    weight_kg DOUBLE PRECISION,
                    goal TEXT,
                    overall_score DOUBLE PRECISION,
                    potential_score DOUBLE PRECISION,
                    estimated_bf_pct TEXT,
                    used_model TEXT,
                    front_image_url TEXT,
                    side_image_url TEXT,
                    result_json TEXT NOT NULL,
                    owner_code TEXT NOT NULL DEFAULT 'ADMIN'
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS community_messages (
                    id SERIAL PRIMARY KEY,
                    owner_code TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    is_admin INTEGER NOT NULL DEFAULT 0,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS mindset_ai_usage (
                    id SERIAL PRIMARY KEY,
                    owner_code TEXT NOT NULL,
                    action_type TEXT NOT NULL,
                    usage_date TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS guest_pro_access (
                    code TEXT PRIMARY KEY,
                    is_pro INTEGER NOT NULL DEFAULT 0,
                    face_credits INTEGER NOT NULL DEFAULT 0,
                    used_face_credits INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT
                )
                """
            )
            conn.commit()
            return "postgresql"

        # SQLite schema & safe migrations
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scans (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                age INTEGER,
                gender TEXT,
                goal TEXT,
                overall_score REAL,
                potential_score REAL,
                used_model TEXT,
                front_image_url TEXT,
                side_image_url TEXT,
                landmarks_json TEXT,
                result_json TEXT NOT NULL,
                owner_code TEXT NOT NULL DEFAULT 'ADMIN'
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS habits (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scan_id TEXT,
                title TEXT NOT NULL,
                phase TEXT DEFAULT '7d',
                created_at TEXT NOT NULL,
                owner_code TEXT NOT NULL DEFAULT 'ADMIN'
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS habit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                habit_id INTEGER NOT NULL,
                log_date TEXT NOT NULL,
                completed INTEGER NOT NULL DEFAULT 1,
                UNIQUE(habit_id, log_date),
                FOREIGN KEY(habit_id) REFERENCES habits(id) ON DELETE CASCADE
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS invite_codes (
                code TEXT PRIMARY KEY,
                label TEXT NOT NULL DEFAULT '',
                max_scans INTEGER NOT NULL DEFAULT 5,
                used_scans INTEGER NOT NULL DEFAULT 0,
                bound_token_hash TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                activated_at TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scan_chats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                scan_id TEXT NOT NULL,
                owner_code TEXT NOT NULL DEFAULT 'ADMIN',
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS body_scans (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                age INTEGER,
                gender TEXT,
                height_cm REAL,
                weight_kg REAL,
                goal TEXT,
                overall_score REAL,
                potential_score REAL,
                estimated_bf_pct TEXT,
                used_model TEXT,
                front_image_url TEXT,
                side_image_url TEXT,
                result_json TEXT NOT NULL,
                owner_code TEXT NOT NULL DEFAULT 'ADMIN'
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS community_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_code TEXT NOT NULL,
                display_name TEXT NOT NULL,
                is_admin INTEGER NOT NULL DEFAULT 0,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS mindset_ai_usage (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_code TEXT NOT NULL,
                action_type TEXT NOT NULL,
                usage_date TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS guest_pro_access (
                code TEXT PRIMARY KEY,
                is_pro INTEGER NOT NULL DEFAULT 0,
                face_credits INTEGER NOT NULL DEFAULT 0,
                used_face_credits INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT
            )
            """
        )
        scan_cols = {r[1] for r in conn.fetchall("PRAGMA table_info(scans)")}
        if "owner_code" not in scan_cols:
            conn.execute("ALTER TABLE scans ADD COLUMN owner_code TEXT NOT NULL DEFAULT 'ADMIN'")
        habit_cols = {r[1] for r in conn.fetchall("PRAGMA table_info(habits)")}
        if "owner_code" not in habit_cols:
            conn.execute("ALTER TABLE habits ADD COLUMN owner_code TEXT NOT NULL DEFAULT 'ADMIN'")
        conn.commit()
        return "sqlite"
