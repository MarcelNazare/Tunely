import os
from flask import Flask, render_template, request, jsonify
from dotenv import load_dotenv
from spotdl import Spotdl

from spotify_service import SpotifyService
from downloader import DownloadManager

load_dotenv()

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False

# --- Services (initialized once) ---
spotify = SpotifyService()

spotdl_client = Spotdl(
    client_id=os.getenv("SPOTIPY_CLIENT_ID"),
    client_secret=os.getenv("SPOTIPY_CLIENT_SECRET"),
    user_auth=False,
    downloader_settings={
        "output": os.path.join(
            os.getenv("DOWNLOAD_DIR", "downloads"),
            "{artist}/{album}/{track-number}. {title}",
        ),
        "format": "mp3",
        "bitrate": "320k",
    },
)
downloader = DownloadManager(
    spotdl_client,
    max_workers=int(os.getenv("MAX_DOWNLOAD_WORKERS", "2")),
)

# --- Pages ---

@app.route("/")
def index():
    return render_template("index.html")


# --- API: Search & Discovery ---

@app.route("/api/autocomplete")
def api_autocomplete():
    q = request.args.get("q", "").strip()
    if len(q) < 2:
        return jsonify([])
    try:
        return jsonify(spotify.autocomplete(q))
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/artist/<artist_id>")
def api_artist(artist_id):
    try:
        data = spotify.artist_details(artist_id)
        top = spotify.top_tracks(artist_id, data["artist"]["name"], limit=100)
        data["top_tracks"] = top
        return jsonify(data)
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/album/<album_id>")
def api_album(album_id):
    try:
        return jsonify(spotify.album_details(album_id))
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# --- API: Downloads ---

@app.route("/api/download/track", methods=["POST"])
def download_track():
    body = request.get_json(silent=True) or {}
    title = (body.get("title") or "").strip()
    artist = (body.get("artist") or "").strip()
    if not title or not artist:
        return jsonify({"error": "title and artist required"}), 400
    job_id = downloader.create_job(
        "track", [{"title": title, "artist": artist}], f"{artist} — {title}"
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
            "artist", items, f"{artist['name']} — top {len(items)}"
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
        items = [
            {"title": t["name"], "artist": t["artists"]} for t in data["tracks"]
        ]
        job_id = downloader.create_job(
            "album", items, f"{album['artist']} — {album['name']}"
        )
        return jsonify({"job_id": job_id, "count": len(items)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


# --- API: Job Management ---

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