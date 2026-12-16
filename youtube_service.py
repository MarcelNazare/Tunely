import base64
import logging
import os
import tempfile
import threading
import time
from pathlib import Path

import requests
import yt_dlp

logger = logging.getLogger("tunely")

_cache = {}
_cache_lock = threading.Lock()
_cookie_materialized_path = None
_cookie_lock = threading.Lock()

SUGGEST_URL = "https://suggestqueries.google.com/complete/search"
BOT_CHECK_MARKERS = (
    "sign in to confirm you\u2019re not a bot",
    "sign in to confirm you're not a bot",
    "confirm you\u2019re not a bot",
    "confirm you're not a bot",
)


def is_bot_check_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(marker in msg for marker in BOT_CHECK_MARKERS)


def format_yt_error(exc: Exception) -> str:
    if is_bot_check_error(exc):
        return (
            "YouTube blocked this request with a bot check. Update yt-dlp, "
            "avoid VPN/datacenter IPs, slow down bulk requests, or set "
            "YT_COOKIES_FILE / YT_COOKIES_B64."
        )
    return str(exc)


def resolve_cookie_file(explicit_path: str | None = None) -> str | None:
    """Resolve cookies from an existing file path or base64 env var into /tmp."""
    global _cookie_materialized_path

    candidates = [
        explicit_path,
        os.getenv("YT_COOKIES_FILE"),
        os.getenv("YTDLP_COOKIES_FILE"),
    ]
    for path_str in candidates:
        if path_str:
            p = Path(path_str.strip())
            if p.is_file() and p.stat().st_size > 0:
                return str(p)

    b64_raw = (os.getenv("YT_COOKIES_B64") or os.getenv("YTDLP_COOKIES_B64") or "").strip()
    if b64_raw:
        with _cookie_lock:
            if _cookie_materialized_path and Path(_cookie_materialized_path).is_file():
                return _cookie_materialized_path
            try:
                raw_bytes = base64.b64decode(b64_raw, validate=True)
                tmp_root = Path("/tmp") if Path("/tmp").is_dir() else Path(tempfile.gettempdir())
                target = tmp_root / "tunely_yt_cookies.txt"
                target.write_bytes(raw_bytes)
                _cookie_materialized_path = str(target)
                return _cookie_materialized_path
            except Exception as e:
                logger.warning(f"Failed to decode base64 YouTube cookies: {e}")

    return None


def _ttl_cache(seconds=180):
    def decorator(func):
        def wrapper(*args, **kwargs):
            key = (func.__name__, args, tuple(sorted(kwargs.items())))
            now = time.time()
            with _cache_lock:
                if key in _cache:
                    value, ts = _cache[key]
                    if now - ts < seconds:
                        return value
            result = func(*args, **kwargs)
            with _cache_lock:
                _cache[key] = (result, now)
            return result
        return wrapper
    return decorator


class YouTubeService:
    def __init__(self, download_dir="downloads"):
        self.download_dir = download_dir
        self.cookies_file = resolve_cookie_file()

    def build_opts(self, extra_opts: dict | None = None):
        cookie_path = resolve_cookie_file(self.cookies_file)
        if cookie_path:
            self.cookies_file = cookie_path

        opts = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "extract_flat": False,
            "socket_timeout": 15,
            "retries": 2,
            "sleep_interval_requests": float(os.getenv("YT_SLEEP_REQUESTS", "0.5")),
        }

        browser_cfg = (os.getenv("YT_COOKIES_BROWSER") or "").strip()
        if cookie_path:
            opts["cookiefile"] = cookie_path
        elif browser_cfg:
            parts = [part.strip() for part in browser_cfg.split(":", 1)]
            opts["cookiesfrombrowser"] = tuple(parts) if len(parts) == 2 else (parts[0],)

        if extra_opts:
            opts.update(extra_opts)
        return opts

    def _base_opts(self):
        return self.build_opts()

    @_ttl_cache(seconds=300)
    def _suggest_queries(self, query: str, limit: int = 5):
        if not query or len(query) < 2:
            return []
        try:
            r = requests.get(
                SUGGEST_URL,
                params={"client": "firefox", "ds": "yt", "q": query},
                headers={"User-Agent": "Mozilla/5.0"},
                timeout=5,
            )
            if not r.ok:
                return []
            data = r.json()
            if len(data) > 1 and isinstance(data[1], list):
                return [s for s in data[1] if isinstance(s, str) and s.strip()][:limit]
        except Exception:
            pass
        return []

    def suggest(self, query: str, limit: int = 8):
        return self._suggest_queries(query, limit=limit)

    def _raw_search(self, query: str, limit: int):
        opts = self.build_opts({"extract_flat": True, "playlistend": limit})
        search_url = f"ytsearch{limit}:{query}"
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(search_url, download=False)
        entries = info.get("entries") or []
        results = []
        for e in entries:
            if not e:
                continue
            results.append({
                "type": "youtube",
                "id": e.get("id"),
                "title": e.get("title"),
                "channel": e.get("channel") or e.get("uploader") or "Unknown",
                "duration": e.get("duration") or 0,
                "thumbnail": e.get("thumbnails", [{}])[-1].get("url") if e.get("thumbnails") else None,
                "url": e.get("webpage_url") or f"https://www.youtube.com/watch?v={e.get('id')}",
                "view_count": e.get("view_count"),
            })
        return results

    def _raw_search_full(self, query: str, limit: int):
        opts = self.build_opts({"extract_flat": True, "playlistend": limit})
        search_url = f"ytsearch{limit}:{query}"
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(search_url, download=False)

        entries = info.get("entries") or []
        videos = []
        channels_map = {}

        for e in entries:
            if not e:
                continue
            channel_name = e.get("channel") or e.get("uploader") or "Unknown"
            channel_id = e.get("channel_id") or e.get("uploader_id")
            channel_url = e.get("channel_url") or e.get("uploader_url")
            thumb = None
            if e.get("thumbnails"):
                thumb = e["thumbnails"][-1].get("url")

            if channel_id:
                if channel_id not in channels_map:
                    channels_map[channel_id] = {
                        "id": channel_id,
                        "name": channel_name,
                        "url": channel_url or f"https://www.youtube.com/channel/{channel_id}",
                        "thumbnail": thumb,
                        "video_count": 0,
                    }
                channels_map[channel_id]["video_count"] += 1
                if not channels_map[channel_id]["thumbnail"] and thumb:
                    channels_map[channel_id]["thumbnail"] = thumb

            videos.append({
                "type": "youtube",
                "id": e.get("id"),
                "title": e.get("title"),
                "channel": channel_name,
                "channel_id": channel_id,
                "duration": e.get("duration") or 0,
                "thumbnail": thumb,
                "url": e.get("webpage_url") or f"https://www.youtube.com/watch?v={e.get('id')}",
                "view_count": e.get("view_count"),
            })

        channels = sorted(channels_map.values(), key=lambda c: c["video_count"], reverse=True)
        return {"channels": channels, "videos": videos}

    @_ttl_cache(seconds=180)
    def search(self, query: str, limit: int = 10):
        results = self._raw_search(query, limit)
        if results:
            return results
        for suggestion in self._suggest_queries(query, limit=2):
            results = self._raw_search(suggestion, limit)
            if results:
                return results
        words = [w for w in query.split() if len(w) >= 4]
        if words:
            longest = max(words, key=len)
            results = self._raw_search(longest, limit)
            if results:
                return results
        return []

    @_ttl_cache(seconds=180)
    def search_full(self, query: str, limit: int = 20):
        result = self._raw_search_full(query, limit)
        if result["videos"]:
            result["query"] = query
            result["original_query"] = query
            result["corrected"] = False
            return result

        for suggestion in self._suggest_queries(query, limit=3):
            if suggestion.lower() == query.lower():
                continue
            result = self._raw_search_full(suggestion, limit)
            if result["videos"]:
                result["query"] = suggestion
                result["original_query"] = query
                result["corrected"] = True
                return result

        words = [w for w in query.split() if len(w) >= 4]
        for word in sorted(words, key=len, reverse=True)[:2]:
            result = self._raw_search_full(word, limit)
            if result["videos"]:
                result["query"] = word
                result["original_query"] = query
                result["corrected"] = True
                return result

        result["query"] = query
        result["original_query"] = query
        result["corrected"] = False
        return result

    # ------------------------------------------------------------------ #
    # Browse an artist's channel catalog
    # ------------------------------------------------------------------ #
    @_ttl_cache(seconds=300)
    def get_channel(self, channel_url: str, offset: int = 0, limit: int = 30):
        """
        Fetch a channel's /videos tab with pagination.
        Returns channel metadata + a slice of videos + has_more flag.
        """
        if not channel_url:
            raise ValueError("channel_url required")

        base = channel_url.rstrip("/")
        if base.endswith("/videos"):
            base = base[: -len("/videos")]
        url = f"{base}/videos"

        opts = self.build_opts({
            "extract_flat": True,
            "playliststart": offset + 1,
            "playlistend": offset + limit,
        })

        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)

        avatar = None
        if info.get("thumbnails"):
            avatar = info["thumbnails"][-1].get("url")

        channel = {
            "id": info.get("channel_id") or info.get("id"),
            "name": info.get("channel") or info.get("uploader") or info.get("title") or "Channel",
            "url": info.get("channel_url") or base,
            "description": (info.get("description") or "").strip(),
            "avatar": avatar,
            "followers": info.get("channel_follower_count"),
        }

        videos = []
        for e in (info.get("entries") or []):
            if not e:
                continue
            vid_id = e.get("id")
            thumb = None
            if e.get("thumbnails"):
                thumb = e["thumbnails"][-1].get("url")
            videos.append({
                "id": vid_id,
                "title": e.get("title"),
                "duration": e.get("duration") or 0,
                "thumbnail": thumb,
                "url": f"https://www.youtube.com/watch?v={vid_id}" if vid_id else None,
                "view_count": e.get("view_count"),
                "channel": channel["name"],
                "channel_url": channel["url"],
            })

        return {
            "channel": channel,
            "videos": videos,
            "offset": offset,
            "limit": limit,
            "has_more": len(videos) >= limit,
        }

    def download_audio(self, video_url, title_hint="", artist_hint="",
                       fmt="mp3", quality="320k"):
        """Download best audio from YouTube, convert to chosen format with metadata."""
        outtmpl = os.path.join(
            self.download_dir, "YouTube", "%(uploader)s", "%(title)s.%(ext)s",
        )
        quality_num = quality.replace("k", "") if fmt == "mp3" else "0"

        opts = self.build_opts({
            "format": "bestaudio/best",
            "outtmpl": outtmpl,
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": fmt,
                    "preferredquality": quality_num,
                },
                {"key": "FFmpegMetadata"},
                {"key": "EmbedThumbnail"},
            ],
            "writethumbnail": True,
            "addmetadata": True,
        })
        if artist_hint and title_hint:
            opts["postprocessor_args"] = {
                "FFmpegMetadata": [
                    "-metadata", f"artist={artist_hint}",
                    "-metadata", f"title={title_hint}",
                ],
            }

        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(video_url, download=True)
        except Exception as e:
            raise RuntimeError(format_yt_error(e)) from e

        requested = info.get("requested_downloads") or []
        if not requested:
            raise RuntimeError("yt-dlp did not report a downloaded file")
        filepath = requested[0].get("filepath") or requested[0].get("_filename")
        if not filepath or not os.path.exists(filepath):
            raise RuntimeError(f"Downloaded file missing: {filepath}")
        return filepath

    def get_stream_url(self, video_id_or_url: str):
        """
        Extract a direct audio stream URL for a YouTube video without downloading it.
        Returns (stream_url, title, artist) or (None, None, None) if unavailable.
        """
        url = video_id_or_url
        if len(video_id_or_url) == 11 and not video_id_or_url.startswith("http"):
            url = f"https://www.youtube.com/watch?v={video_id_or_url}"

        opts = self.build_opts({
            "format": "bestaudio/best",
            "noplaylist": True,
        })

        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=False)

            stream_url = info.get("url")
            if not stream_url:
                for f in info.get("formats", []):
                    if f.get("acodec") != "none" and f.get("vcodec") == "none":
                        stream_url = f.get("url")
                        break

            if not stream_url:
                return None, None, None

            return (
                stream_url,
                info.get("title", ""),
                info.get("uploader") or info.get("channel") or "",
            )
        except Exception as e:
            logger.warning(f"Stream extraction failed for {url}: {format_yt_error(e)}")
            return None, None, None
