import os
import re
import io
import hashlib
import logging
import requests
from pathlib import Path
from flask import (
    Flask, render_template, request, jsonify, redirect, url_for,
    send_from_directory, abort, send_file,
)
import mimetypes
import yt_dlp
from dotenv import load_dotenv
from spotdl import Spotdl

from spotify_service import SpotifyService
from youtube_service import YouTubeService, format_yt_error, is_bot_check_error
from downloader import DownloadManager
from storage import Storage, Settings



logging.basicConfig(level=logging.INFO)
logging.getLogger("urllib3").setLevel(logging.WARNING)
logger = logging.getLogger("tunely")

load_dotenv()

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False
app.secret_key = os.urandom(24)

DOWNLOAD_DIR = os.getenv("DOWNLOAD_DIR", "downloads")

storage = Storage(db_path="tunely.db")
settings = Settings(path="settings.json")

spotify = SpotifyService()
youtube = YouTubeService(download_dir=DOWNLOAD_DIR)

spotdl_client = Spotdl(
    client_id=os.getenv("SPOTIPY_CLIENT_ID"),
    client_secret=os.getenv("SPOTIPY_CLIENT_SECRET"),
    user_auth=False,
    downloader_settings={
        "output": os.path.join(DOWNLOAD_DIR, "{artist}/{album}/{track-number}. {title}"),
        "format": "mp3",
        "bitrate": "320k",
    },
)

downloader = DownloadManager(
    spotdl_client, youtube, storage, settings,
    max_workers=settings.get("max_workers", 2),
)


# ============================================================
# Cover extraction helpers
# ============================================================
_YT_URL_RE = re.compile(
    r'(?:youtube\.com/(?:watch\?v=|shorts/|embed/)|youtu\.be/)([A-Za-z0-9_-]{11})'
)


def _yt_id_from_tags(audio):
    if audio is None or not getattr(audio, 'tags', None):
        return None
    for tag in audio.tags.values():
        try:
            text = str(tag)
        except Exception:
            continue
        m = _YT_URL_RE.search(text)
        if m:
            return m.group(1)
    return None


def _yt_id_from_filename(stem):
    m = _YT_URL_RE.search(stem)
    return m.group(1) if m else None


def _cache_put(cache_dir: Path, key: str, data: bytes) -> Path:
    cache_dir.mkdir(exist_ok=True)
    f = cache_dir / f"{key}.jpg"
    try:
        f.write_bytes(data)
    except Exception as e:
        logger.debug(f"cover cache write failed: {e}")
    return f


# ---------------- Auth ----------------
@app.route("/login")
def login():
    return redirect(spotify.get_login_url())

@app.route("/callback")
def callback():
    error = request.args.get("error")
    if error:
        return f"<h1>Spotify Login Failed</h1><p>{error}</p>", 400
    code = request.args.get("code")
    if not code:
        return "<h1>Spotify Login Failed</h1><p>No code parameter.</p>", 400
    try:
        spotify.auth_manager.get_access_token(code, as_dict=True, check_cache=False)
    except Exception as e:
        return f"<h1>Token Exchange Failed</h1><pre>{e}</pre>", 400
    return redirect(url_for("index"))

@app.route("/logout")
def logout():
    spotify.logout()
    return redirect(url_for("index"))

@app.route("/api/me")
def me():
    if not spotify.is_logged_in():
        return jsonify({"logged_in": False})
    try:
        user = spotify.get_current_user()
        return jsonify({
            "logged_in": True,
            "name": user.get("display_name", "Spotify User"),
            "image": user["images"][0]["url"] if user.get("images") else None,
        })
    except Exception as e:
        logger.warning(f"/api/me failed: {e}")
        return jsonify({"logged_in": False})


# ---------------- Local cover art (5-tier fallback) ----------------
@app.route('/api/local/cover')
def local_cover():
    rel = request.args.get('path', '')
    if not rel:
        return '', 404

    base = Path(DOWNLOAD_DIR).resolve()
    target = (base / rel).resolve()
    if not str(target).startswith(str(base)) or not target.is_file():
        return '', 404

    cache_dir = base / ".covers"
    cache_key = hashlib.md5(rel.encode("utf-8")).hexdigest()
    cache_file = cache_dir / f"{cache_key}.jpg"

    # 1) Cache hit
    if cache_file.is_file() and cache_file.stat().st_size > 0:
        return send_file(str(cache_file), mimetype='image/jpeg')

    # 2) Sidecar image next to the audio file
    for ext, mime in (('.jpg', 'image/jpeg'), ('.jpeg', 'image/jpeg'),
                      ('.png', 'image/png'), ('.webp', 'image/webp')):
        for candidate in (target.with_suffix(ext),
                          target.parent / (target.stem + ext)):
            if candidate.is_file() and candidate.stat().st_size > 0:
                try:
                    data = candidate.read_bytes()
                    _cache_put(cache_dir, cache_key, data)
                    return send_file(io.BytesIO(data), mimetype=mime)
                except Exception:
                    pass

    # 3) Embedded artwork
    audio = None
    try:
        from mutagen import File as MutaFile
        audio = MutaFile(target)
    except Exception as e:
        logger.debug(f"mutagen open failed for {rel}: {e}")

    if audio and getattr(audio, 'tags', None):
        for tag in audio.tags.values():
            if hasattr(tag, 'data'):
                try:
                    data = bytes(tag.data)
                    if not data:
                        continue
                    mime = getattr(tag, 'mime', None) or 'image/jpeg'
                    if not mime.startswith('image/'):
                        mime = 'image/jpeg'
                    _cache_put(cache_dir, cache_key, data)
                    return send_file(io.BytesIO(data), mimetype=mime)
                except Exception:
                    continue
        try:
            covr = audio.tags.get('covr')
            if covr:
                cover = covr[0]
                data = bytes(cover)
                fmt = getattr(cover, 'imageformat', None)
                mime = ('image/png'
                        if fmt == getattr(cover, 'FORMAT_PNG', None)
                        else 'image/jpeg')
                _cache_put(cache_dir, cache_key, data)
                return send_file(io.BytesIO(data), mimetype=mime)
        except Exception:
            pass
        try:
            pictures = getattr(audio, 'pictures', None)
            if pictures:
                pic = pictures[0]
                data = bytes(pic.data)
                _cache_put(cache_dir, cache_key, data)
                return send_file(
                    io.BytesIO(data),
                    mimetype=getattr(pic, 'mime', None) or 'image/jpeg',
                )
        except Exception:
            pass

    # 4) Extract YouTube video ID from metadata tags → fetch thumbnail
    vid = _yt_id_from_tags(audio) if audio else None
    if not vid:
        vid = _yt_id_from_filename(target.stem)
    if vid:
        url = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        try:
            r = requests.get(url, timeout=8)
            if r.ok and len(r.content) > 1000:
                _cache_put(cache_dir, cache_key, r.content)
                return send_file(io.BytesIO(r.content), mimetype='image/jpeg')
        except Exception as e:
            logger.debug(f"YT thumb fetch failed for {vid}: {e}")

    # 5) YouTube search fallback by artist + title
    if rel.startswith("YouTube/"):
        try:
            parts = rel.split('/')
            artist = parts[1] if len(parts) > 2 else ''
            title = target.stem
            query = f"{artist} {title}".strip()
            results = youtube.search(query, limit=1)
            if results and results[0].get('thumbnail'):
                r = requests.get(results[0]['thumbnail'], timeout=8)
                if r.ok and len(r.content) > 1000:
                    _cache_put(cache_dir, cache_key, r.content)
                    return send_file(io.BytesIO(r.content), mimetype='image/jpeg')
        except Exception as e:
            logger.debug(f"YT search fallback failed for {rel}: {e}")

    return '', 404


# ---------------- Pages ----------------
@app.route("/")
def index():
    return render_template("index.html")


# ---------------- Spotify ----------------
@app.route("/api/autocomplete")
def api_autocomplete():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(spotify.autocomplete(q))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/search")
def api_search():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify({"artists": [], "tracks": [], "corrected": False})
    try:
        return jsonify(spotify.search_full(q))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/artist/<artist_id>")
def api_artist(artist_id):
    try:
        data = spotify.artist_details(artist_id)
        data["top_tracks"] = spotify.top_tracks(
            artist_id, data["artist"]["name"], limit=100,
        )
        return jsonify(data)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/artist/<artist_id>/albums")
def api_artist_albums(artist_id):
    offset = max(0, int(request.args.get("offset", 20)))
    limit = min(int(request.args.get("limit", 20)), 50)
    try:
        return jsonify(spotify.get_artist_albums(artist_id, offset=offset, limit=limit))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/artist/<artist_id>/related")
def api_artist_related(artist_id):
    try:
        return jsonify(spotify.get_related_artists(artist_id))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/album/<album_id>")
def api_album(album_id):
    try:
        return jsonify(spotify.album_details(album_id))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/album/<album_id>/tracks")
def api_album_tracks(album_id):
    offset = max(0, int(request.args.get("offset", 50)))
    limit = min(int(request.args.get("limit", 50)), 50)
    try:
        return jsonify(spotify.get_album_tracks(album_id, offset=offset, limit=limit))
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ---------------- Library ----------------
@app.route("/api/user/playlists")
def api_user_playlists():
    if not spotify.is_logged_in():
        return jsonify({"error": "not logged in"}), 401
    try:
        return jsonify(spotify.get_user_playlists())
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/playlist/<playlist_id>")
def api_playlist(playlist_id):
    """
    Public-aware playlist fetch.
    - Logged in: user auth (private playlists work)
    - Not logged in: client-credentials (public playlists work)
    """
    try:
        return jsonify(spotify.get_playlist_public(playlist_id))
    except Exception as e:
        msg = str(e).lower()
        if "404" in msg or "not found" in msg:
            return jsonify({
                "error": "Playlist not found or is private. Log in to access private playlists.",
            }), 404
        return jsonify({"error": str(e)}), 500

@app.route("/api/user/liked")
def api_user_liked():
    if not spotify.is_logged_in():
        return jsonify({"error": "not logged in"}), 401
    try:
        return jsonify(spotify.get_liked_songs())
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/user/top/artists")
def api_user_top_artists():
    if not spotify.is_logged_in():
        return jsonify({"error": "not logged in"}), 401
    tr = request.args.get("time_range", "medium_term")
    if tr not in ("short_term", "medium_term", "long_term"):
        tr = "medium_term"
    try:
        return jsonify(spotify.get_user_top_artists(limit=20, time_range=tr))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/user/recent")
def api_user_recent():
    if not spotify.is_logged_in():
        return jsonify({"error": "not logged in"}), 401
    try:
        return jsonify(spotify.get_recently_played())
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ---------------- YouTube ----------------
@app.route("/api/youtube/auth-status")
def api_youtube_auth_status():
    """Report cookie configuration without exposing paths or cookie contents."""
    try:
        status = youtube.auth_status()
        return jsonify({"provider": "youtube", **status})
    except Exception as e:
        logger.exception("YouTube auth status check failed")
        return jsonify({"provider": "youtube", "configured": False,
                        "valid": False, "message": format_yt_error(e)}), 500


@app.route("/api/youtube/test-auth", methods=["POST"])
def api_youtube_test_auth():
    """Test the configured session against the account's Likes playlist."""
    try:
        result = youtube.test_auth()
        return jsonify({"provider": "youtube", **result})
    except Exception as e:
        logger.warning("YouTube auth test failed: %s", format_yt_error(e))
        status_code = 429 if is_bot_check_error(e) else 400
        return jsonify({"provider": "youtube", "authenticated": False,
                        "message": format_yt_error(e)}), status_code


@app.route("/api/youtube/search")
def api_youtube_search():
    q = request.args.get("q", "").strip()
    limit = min(int(request.args.get("limit", 10)), 25)
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(youtube.search(q, limit=limit))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/youtube/search-full")
def api_youtube_search_full():
    q = request.args.get("q", "").strip()
    limit = min(int(request.args.get("limit", 20)), 50)
    if len(q) < 2:
        return jsonify({"channels": [], "videos": []})
    try:
        return jsonify(youtube.search_full(q, limit=limit))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/youtube/suggest")
def api_youtube_suggest():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(youtube.suggest(q, limit=8))
    except Exception:
        return jsonify([])

@app.route("/api/youtube/channel")
def api_youtube_channel():
    url = request.args.get("url", "").strip()
    offset = max(0, int(request.args.get("offset", 0)))
    limit = min(int(request.args.get("limit", 30)), 50)
    if not url:
        return jsonify({"error": "url required"}), 400
    try:
        return jsonify(youtube.get_channel(url, offset=offset, limit=limit))
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/youtube/playlist")
def youtube_playlist():
    url = request.args.get("url", "").strip()
    if not url:
        return jsonify({"error": "url required"}), 400
    try:
        opts = youtube.build_opts({
            "extract_flat": True,
            "skip_download": True,
            "noplaylist": False,
        })
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)

        if info is None:
            return jsonify({"error": "Could not load playlist"}), 404

        playlist = {
            "title":       info.get("title", "YouTube Playlist"),
            "uploader":    info.get("uploader", ""),
            "thumbnail":   info.get("thumbnail", ""),
            "description": info.get("description", ""),
        }
        videos = []
        for e in (info.get("entries") or []):
            if not e:
                continue
            vid = e.get("id")
            if not vid:
                continue
            videos.append({
                "id":        vid,
                "title":     e.get("title", ""),
                "channel":   e.get("uploader") or e.get("channel") or info.get("uploader", ""),
                "duration":  e.get("duration") or 0,
                "thumbnail": e.get("thumbnail") or f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                "url":       f"https://www.youtube.com/watch?v={vid}",
            })
        return jsonify({"playlist": playlist, "videos": videos, "has_more": False})
    except Exception as e:
        logger.error(f"/api/youtube/playlist failed: {e}")
        status_code = 429 if is_bot_check_error(e) else 500
        return jsonify({"error": format_yt_error(e)}), status_code

#### Come back to this
@app.route("/api/play/youtube/<video_id>")
def api_play_youtube(video_id):
    try:
        stream_url, title, artist = youtube.get_stream_url(video_id)
        if not stream_url:
            return jsonify({"error": "Stream unavailable for this video"}), 404
        return jsonify({
            "stream_url": stream_url,
            "title": title,
            "artist": artist,
            "provider": "youtube",
        })
    except Exception as e:
        logger.error(f"/api/play/youtube failed: {e}")
        return jsonify({"error": str(e)}), 500


@app.route("/api/play/spotify")
def api_play_spotify():
    query = request.args.get("q", "").strip()
    if not query:
        return jsonify({"error": "q required"}), 400
    try:
        results = youtube.search(query, limit=1)
        if not results:
            return jsonify({"error": "Not found on YouTube"}), 404
        video_id = results[0]["id"]
        stream_url, title, artist = youtube.get_stream_url(video_id)
        if not stream_url:
            return jsonify({"error": "Stream unavailable"}), 404
        return jsonify({
            "stream_url": stream_url,
            "title": title or query,
            "artist": artist or "",
            "provider": "spotify",
        })
    except Exception as e:
        logger.error(f"/api/play/spotify failed: {e}")
        return jsonify({"error": str(e)}), 500


# ---------------- Downloads ----------------
@app.route("/api/download/track", methods=["POST"])
def download_track():
    body = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip()
    artist = (body.get("artist") or "").strip()
    if not title or not artist:
        return jsonify({"error": "title and artist required"}), 400
    job_id = downloader.create_job(
        "track", [{"title": title, "artist": artist}], f"{artist} — {title}",
    )
    return jsonify({"job_id": job_id})

@app.route("/api/download/artist", methods=["POST"])
def download_artist():
    body = request.get_json(silent=True) or {}
    artist_id = body.get("artist_id")
    limit = min(int(body.get("limit", 20)), 100)
    if not artist_id:
        return jsonify({"error": "artist_id required"}), 400
    try:
        artist = spotify.artist_details(artist_id)["artist"]
        tracks = spotify.top_tracks(artist_id, artist["name"], limit=limit)
        if not tracks:
            return jsonify({"error": "No tracks found"}), 404
        items = [{"title": t["name"], "artist": artist["name"]} for t in tracks]
        job_id = downloader.create_job(
            "artist", items, f"{artist['name']} — top {len(items)}",
        )
        return jsonify({"job_id": job_id, "count": len(items)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/download/album", methods=["POST"])
def download_album():
    body = request.get_json(silent=True) or {}
    album_id = body.get("album_id")
    if not album_id:
        return jsonify({"error": "album_id required"}), 400
    try:
        data = spotify.album_details(album_id)
        album = data["album"]
        items = [{"title": t["name"], "artist": t["artists"]} for t in data["tracks"]]
        job_id = downloader.create_job(
            "album", items, f"{album['artist']} — {album['name']}",
        )
        return jsonify({"job_id": job_id, "count": len(items)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/download/bulk", methods=["POST"])
def download_bulk():
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not items:
        return jsonify({"error": "items array required"}), 400
    clean = []
    for it in items:
        if isinstance(it, dict):
            title = (it.get("title") or "").strip()
            artist = (it.get("artist") or "").strip()
            if title and artist:
                clean.append({"title": title, "artist": artist})
    if not clean:
        return jsonify({"error": "no valid items"}), 400
    label = body.get("label") or f"Spotify — {len(clean)} tracks"
    job_id = downloader.create_job("spotify_bulk", clean, label)
    return jsonify({"job_id": job_id, "count": len(clean)})

@app.route("/api/youtube/download", methods=["POST"])
def api_youtube_download():
    body = request.get_json(silent=True) or {}
    url = (body.get("url") or "").strip()
    title = (body.get("title") or "").strip()
    artist = (body.get("artist") or "").strip()
    if not url:
        return jsonify({"error": "url required"}), 400
    job_id = downloader.create_job(
        "youtube_track",
        [{"url": url, "title": title, "artist": artist}],
        f"YouTube — {title or url}",
        provider="youtube",
    )
    return jsonify({"job_id": job_id})

@app.route("/api/youtube/download-bulk", methods=["POST"])
def api_youtube_download_bulk():
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not items:
        return jsonify({"error": "items array required"}), 400
    clean = []
    for it in items:
        if isinstance(it, dict) and it.get("url"):
            clean.append({
                "url": it["url"],
                "title": it.get("title") or "",
                "artist": it.get("artist") or "",
            })
    if not clean:
        return jsonify({"error": "no valid items"}), 400
    label = body.get("label") or f"YouTube — {len(clean)} videos"
    job_id = downloader.create_job("youtube_bulk", clean, label, provider="youtube")
    return jsonify({"job_id": job_id, "count": len(clean)})


# ---------------- Job management ----------------
@app.route("/api/downloads")
def api_downloads():
    return jsonify(downloader.list_jobs())

@app.route("/api/downloads/<job_id>")
def api_download_status(job_id):
    job = downloader.get_job(job_id)
    return (jsonify(job), 200) if job else (jsonify({"error": "not found"}), 404)

@app.route("/api/downloads/<job_id>/cancel", methods=["POST"])
def api_download_cancel(job_id):
    return jsonify({"cancelled": downloader.cancel_job(job_id)})


# ---------------- History ----------------
@app.route("/api/history")
def api_history():
    limit = min(int(request.args.get("limit", 100)), 500)
    status = request.args.get("status") or None
    return jsonify(storage.list_jobs(limit=limit, status=status))

@app.route("/api/history/<job_id>", methods=["DELETE"])
def api_history_delete(job_id):
    storage.delete_job(job_id)
    return jsonify({"deleted": True})

@app.route("/api/history", methods=["DELETE"])
def api_history_clear():
    storage.clear()
    return jsonify({"cleared": True})

@app.route("/api/history/<job_id>/retry", methods=["POST"])
def api_history_retry(job_id):
    try:
        new_id = downloader.retry_job(job_id)
        return jsonify({"job_id": new_id})
    except ValueError as e:
        return jsonify({"error": str(e)}), 404
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# ---------------- Settings ----------------
@app.route("/api/settings")
def api_settings_get():
    return jsonify(settings.all())

@app.route("/api/settings", methods=["PATCH"])
def api_settings_patch():
    body = request.get_json(silent=True) or {}
    updated = settings.update(**body)
    return jsonify(updated)


# ---------------- Stats ----------------
@app.route("/api/stats")
def api_stats():
    jobs = storage.list_jobs(limit=10000)
    total_tracks = sum(j["total"] for j in jobs)
    completed = sum(j["completed"] for j in jobs)
    failed = sum(j["failed"] for j in jobs)
    size = 0
    if os.path.isdir(DOWNLOAD_DIR):
        for root, _, files in os.walk(DOWNLOAD_DIR):
            if os.path.basename(root) == ".covers":
                continue
            for f in files:
                try:
                    size += os.path.getsize(os.path.join(root, f))
                except OSError:
                    pass
    return jsonify({
        "total_jobs": len(jobs),
        "total_tracks": total_tracks,
        "completed_tracks": completed,
        "failed_tracks": failed,
        "storage_bytes": size,
    })


# ---------------- Local Files & Library ----------------
AUDIO_EXTENSIONS = {".mp3", ".m4a", ".flac", ".opus", ".wav", ".ogg"}


def _scan_local_tracks():
    if not os.path.isdir(DOWNLOAD_DIR):
        return []

    tracks = []
    for root, _, files in os.walk(DOWNLOAD_DIR):
        if os.path.basename(root) == ".covers":
            continue
        for f in files:
            if os.path.splitext(f)[1].lower() not in AUDIO_EXTENSIONS:
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, DOWNLOAD_DIR).replace("\\", "/")
            parts = rel.split("/")

            if parts[0] == "YouTube" and len(parts) >= 2:
                provider = "youtube"
                artist = parts[1] if len(parts) > 2 else "YouTube"
                album = None
                raw_title = os.path.splitext(parts[-1])[0]
                track_num = None
            elif len(parts) >= 2:
                provider = "spotify"
                artist = parts[0]
                album = parts[1] if len(parts) > 2 else None
                raw_title = os.path.splitext(parts[-1])[0]
                if ". " in raw_title and raw_title.split(". ")[0].isdigit():
                    track_num = int(raw_title.split(". ")[0])
                    raw_title = ". ".join(raw_title.split(". ")[1:])
                else:
                    track_num = None
            else:
                provider = "unknown"
                artist = "Unknown"
                album = None
                raw_title = os.path.splitext(f)[0]
                track_num = None

            try:
                stat = os.stat(full)
            except OSError:
                continue

            tracks.append({
                "path": rel,
                "title": raw_title,
                "artist": artist,
                "album": album,
                "provider": provider,
                "track_number": track_num,
                "size": stat.st_size,
                "mtime": stat.st_mtime,
            })

    tracks.sort(key=lambda t: (
        t["artist"].lower(),
        t["album"] or "",
        t["track_number"] if t["track_number"] is not None else 999,
        t["title"].lower(),
    ))
    return tracks


@app.route("/api/local/tracks")
def api_local_tracks():
    try:
        return jsonify(_scan_local_tracks())
    except Exception as e:
        logger.error(f"/api/local/tracks failed: {e}")
        return jsonify({"error": str(e)}), 500


@app.route("/files/<path:filepath>")
def serve_file(filepath):
    base = os.path.realpath(DOWNLOAD_DIR)
    safe = os.path.realpath(os.path.join(base, filepath))
    if not (safe == base or safe.startswith(base + os.sep)):
        abort(403)
    if not os.path.isfile(safe):
        abort(404)
    return send_from_directory(
        DOWNLOAD_DIR, filepath,
        mimetype=mimetypes.guess_type(filepath)[0] or "audio/mpeg",
        conditional=True,
    )


@app.route("/api/local/track", methods=["DELETE"])
def api_local_track_delete():
    filepath = request.args.get("path", "").strip()
    if not filepath:
        return jsonify({"error": "path required"}), 400

    base = os.path.realpath(DOWNLOAD_DIR)
    safe = os.path.realpath(os.path.join(base, filepath))
    if not safe.startswith(base + os.sep):
        return jsonify({"error": "invalid path"}), 403
    if not os.path.isfile(safe):
        return jsonify({"error": "not found"}), 404

    try:
        os.remove(safe)
        parent = os.path.dirname(safe)
        while parent != base and os.path.isdir(parent) and not os.listdir(parent):
            os.rmdir(parent)
            parent = os.path.dirname(parent)
        return jsonify({"deleted": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    app.run(debug=True, port=5000, threaded=True)