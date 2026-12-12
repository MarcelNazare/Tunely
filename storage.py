import sqlite3
import json
import os
import threading
import time


class Storage:
    """SQLite persistence for download jobs. Survives server restarts."""

    def __init__(self, db_path="tunely.db"):
        self.db_path = db_path
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self):
        return sqlite3.connect(self.db_path, check_same_thread=False, timeout=10)

    def _init_db(self):
        with self._connect() as conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    type TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    label TEXT NOT NULL,
                    status TEXT NOT NULL,
                    total INTEGER NOT NULL,
                    completed INTEGER NOT NULL,
                    failed INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    started_at TEXT,
                    finished_at TEXT,
                    items_json TEXT NOT NULL,
                    errors_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
            """)

    def save_job(self, job):
        with self._lock, self._connect() as conn:
            conn.execute("""
                INSERT OR REPLACE INTO jobs
                (id, type, provider, label, status, total, completed, failed,
                 created_at, started_at, finished_at, items_json, errors_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                job.id, job.type, job.provider, job.label, job.status,
                job.total, job.completed, job.failed,
                job.created_at, job.started_at, job.finished_at,
                json.dumps(job.items), json.dumps(job.errors),
            ))

    def list_jobs(self, limit=100, status=None):
        with self._lock, self._connect() as conn:
            if status:
                rows = conn.execute(
                    "SELECT * FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?",
                    (status, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,),
                ).fetchall()
            return [self._row_to_dict(r) for r in rows]

    def get_job(self, job_id):
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_dict(row) if row else None

    def delete_job(self, job_id):
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))

    def clear(self):
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM jobs")

    def mark_interrupted(self):
        """On startup, mark in-flight jobs as interrupted."""
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE jobs SET status = 'interrupted' "
                "WHERE status IN ('pending', 'downloading')"
            )

    def _row_to_dict(self, row):
        cols = ["id", "type", "provider", "label", "status", "total",
                "completed", "failed", "created_at", "started_at",
                "finished_at", "items_json", "errors_json"]
        d = dict(zip(cols, row))
        d["items"] = json.loads(d.pop("items_json"))
        d["errors"] = json.loads(d.pop("errors_json"))
        d["progress"] = round(
            ((d["completed"] + d["failed"]) / max(d["total"], 1)) * 100, 1
        )
        return d


class Settings:
    """Runtime settings persisted to settings.json."""

    DEFAULTS = {
        "format": "mp3",
        "quality": "320k",
        "max_workers": 2,
        "browser_notifications": True,
        "auto_retry_failed": True,
    }

    ALLOWED_FORMATS = {"mp3", "m4a", "flac", "opus"}
    ALLOWED_QUALITIES = {"128k", "192k", "256k", "320k"}

    def __init__(self, path="settings.json"):
        self.path = path
        self._lock = threading.Lock()
        self.data = self._load()

    def _load(self):
        if os.path.exists(self.path):
            try:
                with open(self.path, "r") as f:
                    data = json.load(f)
                merged = {**self.DEFAULTS, **data}
                # Validate enum fields
                if merged.get("format") not in self.ALLOWED_FORMATS:
                    merged["format"] = self.DEFAULTS["format"]
                if merged.get("quality") not in self.ALLOWED_QUALITIES:
                    merged["quality"] = self.DEFAULTS["quality"]
                return merged
            except Exception:
                pass
        return dict(self.DEFAULTS)

    def _save(self):
        try:
            with open(self.path, "w") as f:
                json.dump(self.data, f, indent=2)
        except Exception:
            pass

    def get(self, key, default=None):
        return self.data.get(key, default if default is not None else self.DEFAULTS.get(key))

    def all(self):
        return dict(self.data)

    def update(self, **kwargs):
        with self._lock:
            for k, v in kwargs.items():
                if k not in self.DEFAULTS:
                    continue
                if k == "format" and v not in self.ALLOWED_FORMATS:
                    continue
                if k == "quality" and v not in self.ALLOWED_QUALITIES:
                    continue
                if k == "max_workers":
                    try:
                        v = max(1, min(8, int(v)))
                    except (TypeError, ValueError):
                        continue
                if k in ("browser_notifications", "auto_retry_failed"):
                    v = bool(v)
                self.data[k] = v
            self._save()
        return dict(self.data)