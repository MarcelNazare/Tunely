import os
import threading
import uuid
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import spotdl
from spotdl import Spotdl


def _now():
    return datetime.now(timezone.utc).isoformat()


class DownloadJob:
    def __init__(self, job_type, items, label, provider="spotdl"):
        self.id = str(uuid.uuid4())
        self.type = job_type
        self.provider = provider
        self.label = label
        self.items = items
        self.status = "pending"
        self.total = len(items)
        self.completed = 0
        self.failed = 0
        self.current = None
        self.errors = []
        self.created_at = _now()
        self.started_at = None
        self.finished_at = None
        self.cancelled = False

    def to_dict(self):
        return {
            "id": self.id, "type": self.type, "provider": self.provider,
            "label": self.label, "status": self.status,
            "total": self.total, "completed": self.completed, "failed": self.failed,
            "current": self.current, "errors": self.errors[-5:],
            "progress": round(
                ((self.completed + self.failed) / max(self.total, 1)) * 100, 1
            ),
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


class DownloadManager:
    def __init__(self, spotdl_client, youtube_service, storage, settings, max_workers=2):
        self.spotdl = spotdl_client
        self._spotdl_sig = None
        self.youtube = youtube_service
        self.storage = storage
        self.settings = settings
        self.executor = ThreadPoolExecutor(max_workers=max_workers)
        self.jobs = {}
        self.lock = threading.Lock()
        self.storage.mark_interrupted()

    def _persist(self, job):
        try:
            self.storage.save_job(job)
        except Exception:
            pass

    def create_job(self, job_type, items, label, provider="spotdl"):
        job = DownloadJob(job_type, items, label, provider=provider)
        with self.lock:
            self.jobs[job.id] = job
        self._persist(job)
        self.executor.submit(self._run, job)
        return job.id

    def retry_job(self, job_id):
        """Create a new job from a history job's items."""
        source = self.storage.get_job(job_id)
        if not source:
            raise ValueError("Job not found in history")
        items = source["items"]
        if not items:
            raise ValueError("Job has no items")
        label = f"{source['label']} (retry)"
        return self.create_job(
            f"{source['type']}_retry", items, label, provider=source["provider"]
        )

    def list_jobs(self):
        with self.lock:
            return sorted(
                (j.to_dict() for j in self.jobs.values()),
                key=lambda x: x["created_at"],
                reverse=True,
            )

    def get_job(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            return job.to_dict() if job else None

    def cancel_job(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job and job.status in ("pending", "downloading"):
                job.cancelled = True
                return True
        return False

    def _get_spotdl(self):
        """Lazily rebuild spotdl client when quality/format changes."""
        fmt = self.settings.get("format", "mp3")
        quality = self.settings.get("quality", "320k")
        sig = (fmt, quality)
        if getattr(self, "_spotdl_sig", None) != sig:
            self.spotdl = Spotdl(
                client_id=os.getenv("SPOTIPY_CLIENT_ID"),
                client_secret=os.getenv("SPOTIPY_CLIENT_SECRET"),
                user_auth=False,
                downloader_settings={
                    "output": os.path.join(
                        os.getenv("DOWNLOAD_DIR", "downloads"),
                        "{artist}/{album}/{track-number}. {title}",
                    ),
                    "format": fmt,
                    "bitrate": quality if fmt == "mp3" else "auto",
                },
            )
            self._spotdl_sig = sig
        return self.spotdl

    def _run(self, job: DownloadJob):
        job.status = "downloading"
        job.started_at = _now()
        self._persist(job)

        failed_items = []
        fmt = self.settings.get("format", "mp3")
        quality = self.settings.get("quality", "320k")

        for item in job.items:
            if job.cancelled:
                job.status = "cancelled"
                break

            title = item.get("title", "")
            artist = item.get("artist", "")
            job.current = f"{artist} — {title}" if artist else title

            success = False
            for attempt in range(2):
                try:
                    if job.provider == "youtube":
                        self.youtube.download_audio(
                            item["url"], title, artist,
                            fmt=fmt, quality=quality,
                        )
                    else:
                        self._download_spotdl(title, artist, fmt, quality)
                    job.completed += 1
                    success = True
                    self._persist(job)
                    break
                except Exception as e:
                    if attempt == 1:
                        job.failed += 1
                        job.errors.append(f"{artist} — {title}: {str(e)[:120]}")
                        failed_items.append(item)
                        self._persist(job)
                    else:
                        time.sleep(1)

            if not success and job.cancelled:
                break

        if not job.cancelled:
            job.status = "completed" if job.failed < job.total else "failed"

        # Auto-retry failed items (once, only if partial failure and not a retry itself)
        if (
            self.settings.get("auto_retry_failed")
            and failed_items
            and not job.cancelled
            and not job.label.endswith("(retry)")
            and len(failed_items) < job.total
        ):
            try:
                self.create_job(
                    f"{job.type}_retry", failed_items,
                    f"{job.label} (retry {len(failed_items)} failed)",
                    provider=job.provider,
                )
            except Exception:
                pass

        job.current = None
        job.finished_at = _now()
        self._persist(job)

    def _download_spotdl(self, title, artist, fmt, quality):
        sp = self._get_spotdl()
        query = f"{artist} - {title}"
        results = sp.search([query])
        if not results:
            raise RuntimeError("No search results")
        artist_lc = artist.lower()
        matched = next(
            (s for s in results
             if artist_lc in " ".join(str(a) for a in s.artists).lower()),
            None,
        )
        song = matched or results[0]
        _, path = sp.download(song)
        if not path or not os.path.exists(str(path)):
            raise RuntimeError("Download file not created")