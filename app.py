import os
import logging
from flask import Flask, render_template, request, jsonify, redirect, url_for, send_from_directory
from dotenv import load_dotenv
from spotdl import Spotdl

from spotify_service import SpotifyService
from youtube_service import YouTubeService
from downloader import DownloadManager

logging.basicConfig(level=logging.INFO)
logging.getLogger("urllib3").setLevel(logging.WARNING)
logger = logging.getLogger("tunely")

load_dotenv()

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False
app.secret_key = os.urandom(24)

DOWNLOAD_DIR = os.getenv("DOWNLOAD_DIR", "downloads")

# --- Services ---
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
    spotdl_client,
    youtube,
    max_workers=int(os.getenv("MAX_DOWNLOAD_WORKERS", "2")),
)

@app.route("/favicon.ico")
def favicon():
    return send_from_directory("static", "favicon.ico", mimetype="image/vnd.microsoft.icon")

# --- Auth Routes ---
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
        logger.warning(f"Failed to fetch user profile: {e}")
        return jsonify({"logged_in": False})


# --- Pages ---
@app.route("/")
def index():
    return render_template("index.html")


# --- Spotify Search & Discovery ---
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
        return jsonify({"artists": [], "tracks": []})
    try:
        return jsonify(spotify.search_full(q))
    except Exception as e:
        logger.error(f"Full search failed: {e}")
        return jsonify({"error": str(e)}), 500

@app.route("/api/artist/<artist_id>")
def api_artist(artist_id):
    try:
        data = spotify.artist_details(artist_id)
        data["top_tracks"] = spotify.top_tracks(artist_id, data["artist"]["name"], limit=100)
        return jsonify(data)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/album/<album_id>")
def api_album(album_id):
    try:
        return jsonify(spotify.album_details(album_id))
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# --- YouTube Search & Download ---
@app.route("/api/youtube/search")
def api_youtube_search():
    q = request.args.get("q", "").strip()
    limit = min(int(request.args.get("limit", 10)), 25)
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(youtube.search(q, limit=limit))
    except Exception as e:
        logger.error(f"YouTube search failed: {e}")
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
        logger.error(f"YouTube full search failed: {e}")
        return jsonify({"error": str(e)}), 500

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

@app.route("/api/youtube/suggest")
def api_youtube_suggest():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(youtube.suggest(q, limit=8))
    except Exception as e:
        logger.warning(f"YouTube suggest failed: {e}")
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
        logger.error(f"YouTube channel fetch failed: {e}")
        return jsonify({"error": str(e)}), 500


@app.route("/api/youtube/download-bulk", methods=["POST"])
def api_youtube_download_bulk():
    body = request.get_json(silent=True) or {}
    items = body.get("items") or []
    if not items or not isinstance(items, list):
        return jsonify({"error": "items array required"}), 400
    # Normalize each item
    clean = []
    for it in items:
        if not isinstance(it, dict) or not it.get("url"):
            continue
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


# --- Spotify Downloads ---
@app.route("/api/download/track", methods=["POST"])
def download_track():
    body = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip()
    artist = (body.get("artist") or "").strip()
    if not title or not artist:
        return jsonify({"error": "title and artist required"}), 400
    job_id = downloader.create_job("track", [{"title": title, "artist": artist}], f"{artist} — {title}")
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
        job_id = downloader.create_job("artist", items, f"{artist['name']} — top {len(items)}")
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
        job_id = downloader.create_job("album", items, f"{album['artist']} — {album['name']}")
        return jsonify({"job_id": job_id, "count": len(items)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# --- Job Management ---
@app.route("/api/downloads")
def api_downloads():
    return jsonify(downloader.list_jobs())

@app.route("/api/downloads/<job_id>")
def api_download_status(job_id):
    job = downloader.get_job(job_id)
    return (jsonify(job), 200) if job else (jsonify({"error": "not found"}), 404)

@app.route("/api/downloads/<job_id>/cancel", methods=["POST"])
def api_download_cancel(job_id):
    ok = downloader.cancel_job(job_id)
    return jsonify({"cancelled": ok})


if __name__ == "__main__":
    app.run(debug=True, port=5000, threaded=True)