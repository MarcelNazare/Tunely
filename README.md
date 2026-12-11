# Tunely

![Tunely UI Snapshot](public/tunely-snapshot.jpeg)


[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.9+](https://img.shields.io/badge/python-3.9+-blue.svg)](https://www.python.org/downloads/)
[![Flask](https://img.shields.io/badge/Flask-3.0.3-green.svg)](https://flask.palletsprojects.com/)
[![yt-dlp](https://img.shields.io/badge/yt--dlp-2026.3+-red.svg)](https://github.com/yt-dlp/yt-dlp)

> **Search Spotify. Explore YouTube. Download both.**
>
> A dual-source music discovery and downloader — browse artist catalogues, albums, and YouTube channels inside a single dark-themed web app, then queue metadata-rich 320 kbps MP3s with one click.

Tunely is a local Flask app that sits between your browser, the **Spotify Web API**, and **YouTube** (via `yt-dlp`). It combines discovery (autocomplete, top-100 tracks, discographies, channel catalogues), playback (30-second Spotify previews), and downloading (background job queue with live progress) into a single interface.

Downloads land on your filesystem fully tagged — title, artist, album, year, and embedded cover art — organized as `downloads/{artist}/{album}/{track}.mp3` for Spotify and `downloads/YouTube/{channel}/{title}.mp3` for YouTube.

**Key capabilities at a glance:**

| Discover | Download | Infrastructure |
|---|---|---|
| 🎤 Artist profiles + top 100 tracks | ⬇ Single tracks, albums, artist top-N | 🧵 Background thread pool |
| 💿 Album tracklists | ⬇ YouTube videos and channel bulk | 📊 Live progress + cancellation |
| 📺 YouTube channels + videos | ⬇ 320 kbps MP3 + embedded art | ⚡ 3-layer caching |
| 🔍 Live autocomplete, both sources | 🎯 Smart artist-matching on Spotify | 🩹 Typo-tolerant YouTube search |
| ▶ 30-second previews | 🔁 One auto-retry per track | 🐳 Docker + cross-platform install |

---

## 📚 Documentation

| Document | Covers |
|---|---|
| **[docs/RUNNING.md](docs/RUNNING.md)** | Installation on Windows, macOS, Linux, Docker |
| **[docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md)** | Architecture, auth flow, download pipeline, design decisions |

---

## 📖 Table of Contents

- [Features](#-features)
- [Tech Stack](#-tech-stack)
.spotify_cache- [Prerequisites](#-prerequisites)
- [Installation](#-installation)
- [Configuration](#-configuration)
- [Running the App](#-running-the-app)
- [Usage Guide](#-usage-guide)
- [Project Structure](#-project-structure)
- [API Reference](#-api-reference)
- [How It Works](#-how-it-works)
- [Troubleshooting](#-troubleshooting)
- [Legal Disclaimer](#%EF%B8%8F-legal-disclaimer)
- [Contributing](#-contributing)
- [License](#-license)

---

## ✨ Features

### Discovery
- 🔍 **Live autocomplete** — instant suggestions for both artists and tracks as you type (debounced, rate-limit friendly)
- 🎤 **Artist profiles** — photo, follower count, genres, and full discography
- 🔥 **Top 100 tracks** — ranked by Spotify popularity, with a strict primary-artist filter so features/collabs don't pollute the results
- 💿 **Album drill-down** — click any album to browse its tracklist with durations

### Playback
- ▶ **30-second previews** — native `<audio>` player for any track that has a Spotify preview URL

### Downloads
- ⬇️ **Multiple scopes** — download a single track, an artist's top N tracks (20 / 50 / 100), or a full album
- 🧵 **Non-blocking queue** — downloads run in a background `ThreadPoolExecutor`; the UI never freezes
- 📊 **Live progress** — per-job progress bar, currently downloading track, per-track error log
- ❌ **Cancellation** — abort any in-flight job
- 🔁 **Automatic retry** — every track gets one retry before being marked failed
- 🎯 **Smart matching** — results are verified against the requested artist to avoid wrong downloads
- 🖼 **Rich metadata** — every file gets 320 kbps MP3 encoding, ID3 tags, and embedded cover art via FFmpeg
- 📁 **Organized output** — saved as `downloads/{artist}/{album}/{track-number}. {title}.mp3`

### Infrastructure
- ⚡ **TTL caching** — artist, album, and autocomplete responses are cached in-memory for 3–10 minutes to conserve Spotify API quota
- 🛡 **Thread-safe** — shared cache and job registry use explicit locks
- 🧪 **Graceful degradation** — cancelled jobs, failed downloads, and API errors all surface as UI toasts

---

## 🛠 Tech Stack

| Layer | Technology |
|---|---|
| Backend framework | [Flask 3](https://flask.palletsprojects.com/) |
| Spotify API client | [Spotipy 2.24](https://spotipy.readthedocs.io/) |
| Download engine | [spotDL 4.4](https://spotdl.readthedocs.io/) |
| Audio metadata | [FFmpeg](https://ffmpeg.org/) |
| Concurrency | `concurrent.futures.ThreadPoolExecutor` |
| Config | [python-dotenv](https://pypi.org/project/python-dotenv/) |
| Frontend | Vanilla HTML / CSS / JS (no build step) |

---

## 📋 Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| **Python** | 3.9+ | 3.10 or 3.11 recommended |
| **FFmpeg** | Any recent build | **Required** — spotDL uses it to merge audio + cover art and write ID3 tags |
| **Spotify account** | Free tier works | Needed to register a developer app |
| **Internet connection** | — | Both Spotify API and spotDL (YouTube backend) require it |

### Installing FFmpeg

```bash
# macOS
brew install ffmpeg

# Ubuntu / Debian
sudo apt update && sudo apt install ffmpeg

# Fedora
sudo dnf install ffmpeg

# Windows (using winget)
winget install ffmpeg
# — or download from https://ffmpeg.org/download.html and add the bin/ folder to PATH
```

Verify it's on your PATH:
```bash
ffmpeg -version
```

---

## 🚀 Installation

### 1. Clone the repository

```bash
git clone https://github.com/yourname/tunely.git
cd tunely
```

### 2. Create a virtual environment

```bash
python -m venv venv

# Activate
source venv/bin/activate      # macOS / Linux
venv\Scripts\activate         # Windows (PowerShell)
```

### 3. Install Python dependencies

```bash
pip install -r requirements.txt
```

### 4. Get Spotify API credentials

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
2. Click **Create app**
3. Fill in any name/description, set the redirect URI to `http://localhost:5000/callback` (not actually used for Client Credentials flow, but required by the form)
4. Copy your **Client ID** and **Client Secret** from the app settings

### 5. Configure environment variables

Create a `.env` file in the project root (see [Configuration](#-configuration) below).

### 6. Run

```bash
python app.py
```

Open **http://localhost:5000** in your browser.

---

## ⚙️ Configuration

Tunely is configured entirely through environment variables in `.env`:

```env
# --- Required ---
SPOTIPY_CLIENT_ID=your_spotify_client_id_here
SPOTIPY_CLIENT_SECRET=your_spotify_client_secret_here

# --- Optional ---
# Where downloaded files are saved (relative to project root)
DOWNLOAD_DIR=downloads

# How many tracks can download in parallel (each worker = one FFmpeg process)
MAX_DOWNLOAD_WORKERS=2
```

| Variable | Default | Description |
|---|---|---|
| `SPOTIPY_CLIENT_ID` | — | **Required.** From the Spotify Developer Dashboard |
| `SPOTIPY_CLIENT_SECRET` | — | **Required.** From the Spotify Developer Dashboard |
| `DOWNLOAD_DIR` | `downloads` | Output directory for downloaded music |
| `MAX_DOWNLOAD_WORKERS` | `2` | Concurrency of the download queue. Raise on fast connections, lower if you hit rate limits |

> **Note:** `MAX_DOWNLOAD_WORKERS=2` is conservative — spotDL makes several network calls per track and YouTube may throttle parallel downloads. Only increase if downloads feel slow **and** you aren't seeing failures.

---

## ▶️ Running the App

### Development

```bash
python app.py
```

The server starts at **http://localhost:5000** in Flask's debug mode (auto-reload on file save).

### Production

Flask's built-in server is fine for single-user local use. For anything else, use a WSGI server:

```bash
pip install gunicorn
gunicorn -w 2 -k gthread --threads 8 -b 0.0.0.0:5000 app:app
```

> 📖 Need detailed per-platform setup instructions?
> See [docs/RUNNING.md](docs/RUNNING.md) — covers Windows, macOS, Linux, and Docker.

> ⚠️ **Important:** Tunely is designed for **single-user, local use**. The download manager stores jobs in memory, so running multiple worker processes will split the job registry across processes. If you need multi-user support, swap the in-memory `DownloadManager` for a Redis or SQLite-backed queue.

---

## 📖 Usage Guide

### Search and browse

1. Type an **artist** or **song** name into the search bar
2. Pick a result from the autocomplete dropdown
3. If it's an artist, you're taken to their profile with **Top Tracks** and **Albums**

### Downloading

| Action | Where to click |
|---|---|
| Download a single track | ⬇ icon on any track card |
| Download an artist's top 20 / 50 / 100 | Buttons in the artist header |
| Download a full album | **Download Full Album** button on the album view |

### Monitoring downloads

The **Downloads** panel (bottom right) shows:
- Live progress bar
- Currently downloading track
- Completed / failed counts
- Cancel button for in-flight jobs

The panel auto-refreshes every 2.5 seconds while jobs are running and stops polling once everything finishes.

### Previewing tracks

Click **▶** on any track card to play its 30-second Spotify preview. Only tracks that have a preview URL will show this button.

---

## 📁 Project Structure

```
tunely/
├── .env                    # Your credentials (gitignored)
├── .env.example            # Template for contributors
├── .gitignore
├── LICENSE                 # MIT License file
├── requirements.txt
├── README.md
├── app.py                  # Flask app + routes
├── spotify_service.py      # Spotify API wrapper with TTL cache
├── downloader.py           # Background download manager
├── templates/
│   └── index.html
├── static/
│   ├── style.css
│   └── app.js
└── downloads/              # Output — organized by artist/album
    └── {artist}/
        └── {album}/
            └── {NN}. {title}.mp3
```

| File | Purpose |
|---|---|
| `app.py` | Flask routes, request validation, wiring between services |
| `spotify_service.py` | All Spotify API calls, response shaping, and TTL caching |
| `downloader.py` | `DownloadJob` state machine + `DownloadManager` thread pool |
| `static/app.js` | All frontend logic — autocomplete, rendering, polling, toasts |

---

## 🔌 API Reference

### Discovery

#### `GET /api/autocomplete?q={query}`

Returns artist and track suggestions for a query string (min 2 chars).

```json
[
  {
    "type": "artist",
    "id": "7n2Ycct7Beij7Dj7meI4X0",
    "name": "Chris Brown",
    "image": "https://i.scdn.co/image/...",
    "subtitle": "12,345,678 followers"
  },
  {
    "type": "track",
    "id": "3V7fWj1l3eWtQe6k9i3Q2j",
    "name": "Under the Influence",
    "artist": "Chris Brown",
    "image": "https://i.scdn.co/image/...",
    "subtitle": "Indigo"
  }
]
```

#### `GET /api/artist/{artist_id}`

Returns the artist's profile, top 100 tracks, and discography.

```json
{
  "artist": { "id": "...", "name": "...", "image": "...", "followers": 12345678, "genres": [...] },
  "top_tracks": [
    {
      "id": "...",
      "name": "Under the Influence",
      "album": "Indigo",
      "cover": "https://...",
      "preview_url": "https://...",
      "popularity": 89,
      "duration_ms": 207000,
      "explicit": false
    }
  ],
  "albums": [
    {
      "id": "...",
      "name": "Indigo",
      "release_date": "2019-06-28",
      "cover": "https://...",
      "total_tracks": 32,
      "type": "album"
    }
  ]
}
```

#### `GET /api/album/{album_id}`

Returns album metadata and its full tracklist.

---

### Downloads

All download endpoints return immediately with a **job ID** — you then poll `/api/downloads/{job_id}` for status.

#### `POST /api/download/track`

```json
{ "title": "Under the Influence", "artist": "Chris Brown" }
```
→ `{ "job_id": "uuid" }`

#### `POST /api/download/artist`

```json
{ "artist_id": "7n2Ycct7Beij7Dj7meI4X0", "limit": 20 }
```
→ `{ "job_id": "uuid", "count": 20 }`

`limit` is clamped between 1 and 100.

#### `POST /api/download/album`

```json
{ "album_id": "4Q4kPxbYUuTF7eepq9tbYn" }
```
→ `{ "job_id": "uuid", "count": 32 }`

#### `GET /api/downloads`

Returns all jobs, newest first.

#### `GET /api/downloads/{job_id}`

```json
{
  "id": "uuid",
  "type": "artist",
  "label": "Chris Brown — top 20",
  "status": "downloading",
  "total": 20,
  "completed": 7,
  "failed": 0,
  "progress": 35.0,
  "current": "Chris Brown — Under the Influence",
  "errors": []
}
```

Status values: `pending`, `downloading`, `completed`, `failed`, `cancelled`.

#### `POST /api/downloads/{job_id}/cancel`

Sets a cancellation flag. The current track will finish downloading before the job stops cleanly.

→ `{ "cancelled": true }`

---

## 🧠 How It Works

### The "Top 100" workaround

Spotify [removed the `/artists/{id}/top-tracks` endpoint](https://developer.spotify.com/documentation/web-api) in February 2026. Tunely reconstructs it:

1. Paginated `GET /search?q=artist:"{name}"&type=track` — up to 1000 results
2. Filter to tracks where the **requested artist is the first credited artist** (so "feat." appearances don't crowd out real hits)
3. Deduplicate by track ID
4. Sort by the `popularity` field
5. Take the top N

This is a reasonable approximation of the old top-tracks response, but it's not identical — a track where the artist is a featured guest *will* appear on Spotify's real top-tracks but *won't* here.

### Download pipeline

```
POST /api/download/* ──► DownloadManager.create_job()
                              │
                              ▼
                    ThreadPoolExecutor (N workers)
                              │
              ┌───────────────┴───────────────┐
              ▼                               ▼
        Job 1 (track list)              Job 2 (track list)
              │                               │
        For each track:                 For each track:
          1. spotDL.search()               ...
          2. Verify artist match
          3. spotDL.download(song)
          4. FFmpeg embeds tags + cover
          5. Save to downloads/{artist}/{album}/
```

Frontend polls `/api/downloads` every 2.5 s while jobs are active.

---

## 🔧 Troubleshooting

### `spotdl: command not found`
You installed the Python package but not the CLI entry point. Run `pip install --upgrade spotdl` inside your venv.

### `FileNotFoundError: ffmpeg`
FFmpeg isn't on your PATH. Run `ffmpeg -version` in the **same shell** you launch `python app.py` from. If it fails, fix your PATH.

### Downloads hang at 0%
- YouTube is rate-limiting you. Lower `MAX_DOWNLOAD_WORKERS` to `1`.
- Or the track genuinely has no matching source. Check the failed-tracks log in the Downloads panel.

### `401 Unauthorized` from Spotify
Your `.env` variables aren't being loaded. Confirm:
```bash
python -c "import os; from dotenv import load_dotenv; load_dotenv(); print(os.getenv('SPOTIPY_CLIENT_ID'))"
```
should print your client ID (not `None`).

### `429 Too Many Requests`
You're hitting Spotify's rate limit. Wait ~60 seconds. The built-in TTL cache prevents most of these, but a scripted mass-query can still trigger it.

### Top 100 tracks don't include obvious hits
The primary-artist filter (`t["artists"][0]["id"] == artist_id`) drops tracks where the target artist is only featured. Loosen this in `spotify_service.py` → `top_tracks()` if you want features included.

### Files downloaded but no cover art
FFmpeg is present but older. Run `ffmpeg -version` — you want a 2022+ build. Upgrade if in doubt.

### Progress bar stuck
The frontend polls every 2.5 s. If nothing updates for 30+ seconds, check the Flask console for tracebacks.

---

## ⚠️ Legal Disclaimer

Tunely is provided **for educational and personal use only**.

- Downloading copyrighted music without permission may be **illegal in your jurisdiction** (for example, under the DMCA in the US, or equivalent laws in the EU and elsewhere).
- `spotDL` sources audio from YouTube, which violates YouTube's Terms of Service for many use cases.
- **Do not** use Tunely to distribute, resell, or publicly share copyrighted material.
- Respect the licenses of the artists you listen to. If you can afford it, subscribe to Spotify and buy music on Bandcamp — this tool is for offline access to content you already have legitimate rights to.

The author(s) of this project accept **no liability** for how you use it.

---

## 🤝 Contributing

Contributions are welcome. Some ideas if you're looking for a starting point:

- **Persistent job storage** — swap `DownloadManager.jobs` for SQLite so jobs survive restarts
- **Playlist import** — allow users to paste a Spotify playlist URL and download all tracks
- **Download history** — browse and re-download past jobs
- **Better matching** — use Spotify's `/audio-features` or ISRC codes for exact matches
- **i18n** — the UI strings are all in English; a translation layer would be trivial to add
- **Windows service / Docker** — a `Dockerfile` and `docker-compose.yml` would make deployment easier
- **Tests** — `pytest` coverage for `SpotifyService`, `DownloadManager`, and API routes

### Development workflow

```bash
# 1. Fork, then clone your fork
git clone https://github.com/yourname/tunely.git
cd tunely

# 2. Set up venv + dependencies
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
pip install pytest pytest-cov

# 3. Configure .env (see Configuration)

# 4. Create a feature branch
git checkout -b feature/my-improvement

# 5. Make changes, run the app, and test manually
python app.py

# 6. Commit and push
git commit -m "Add: my improvement"
git push origin feature/my-improvement

# 7. Open a pull request
```

### Code style

- Python: follow [PEP 8](https://peps.python.org/pep-0008/). Prefer `black` for formatting.
- JS/CSS: 4-space indent, semicolons in JS, CSS custom properties for theming.
- Keep API responses JSON-serializable — no ORM objects, no `datetime` without ISO strings.

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

---

## 🙏 Acknowledgements

- [Spotipy](https://github.com/spotipy-dev/spotipy) for the Pythonic Spotify API wrapper
- [spotDL](https://github.com/spotDL/spotify-downloader) for the download engine
- [FFmpeg](https://ffmpeg.org/) for the audio tooling that makes metadata possible
- [Flask](https://flask.palletsprojects.com/) for staying out of the way

---

<p align="center">
  Built with ☕ and a deep respect for liner notes.
  <br>
  <sub>If Tunely saved you some time, consider starring the repo ⭐</sub>
</p>
