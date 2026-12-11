import os
import threading
import uuid
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone


def _now():
    return datetime.now(timezone.utc).isoformat()


class DownloadJob:
    def __init__(self, job_type, items, label, provider="spotdl"):
        self.id = str(uuid.uuid4())
        self.type = job_type
        self.provider = provider           # "spotdl" | "youtube"
        self.label = label
        self.items = items                 # [{title, artist}] or [{url, title, artist}]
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
            "id": self.id,
            "type": self.type,
            "provider": self.provider,
            "label": self.label,
            "status": self.status,
            "total": self.total,
            "completed": self.completed,
            "failed": self.failed,
            "current": self.current,
            "errors": self.errors[-5:],
            "progress": round(((self.completed + self.failed) / max(self.total, 1)) * 100, 1),
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


class DownloadManager:
    def __init__(self, spotdl_client, youtube_service, max_workers=2):
        self.spotdl = spotdl_client
        self.youtube = youtube_service
        self.executor = ThreadPoolExecutor(max_workers=max_workers)
        self.jobs = {}
        self.lock = threading.Lock()

    def create_job(self, job_type, items, label, provider="spotdl"):
        job = DownloadJob(job_type, items, label, provider=provider)
        with self.lock:
            self.jobs[job.id] = job
        self.executor.submit(self._run, job)
        return job.id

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

    def _run(self, job: DownloadJob):
        job.status = "downloading"
        job.started_at = _now()

        for item in job.items:
            if job.cancelled:
                job.status = "cancelled"
                break

            title = item.get("title", "")
            artist = item.get("artist", "")
            job.current = f"{artist} — {title}" if artist else title

            for attempt in range(2):
                try:
                    if job.provider == "youtube":
                        self.youtube.download_audio(item["url"], title, artist)
                    else:
                        self._download_spotdl(title, artist)
                    job.completed += 1
                    break
                except Exception as e:
                    if attempt == 1:
                        job.failed += 1
                        job.errors.append(f"{artist} — {title}: {str(e)[:120]}")
                    else:
                        time.sleep(1)

        if not job.cancelled:
            job.status = "completed" if job.failed < job.total else "failed"
        job.current = None
        job.finished_at = _now()

    def _download_spotdl(self, title: str, artist: str):
        query = f"{artist} - {title}"
        results = self.spotdl.search([query])
        if not results:
            raise RuntimeError("No search results")
        artist_lc = artist.lower()
        matched = next(
            (s for s in results
             if artist_lc in " ".join(str(a) for a in s.artists).lower()),
            None,
        )
        song = matched or results[0]
        _, path = self.spotdl.download(song)
        if not path or not os.path.exists(str(path)):
            raise RuntimeError("Download file not created")