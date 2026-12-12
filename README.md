# Tunely

![Tunely UI Snapshot](public/tunely-snapshot.jpeg)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Python 3.9+](https://img.shields.io/badge/python-3.9+-blue.svg)](https://www.python.org/downloads/)
[![Flask](https://img.shields.io/badge/Flask-3.0.3-green.svg)](https://flask.palletsprojects.com/)
[![yt-dlp](https://img.shields.io/badge/yt--dlp-2026.3+-red.svg)](https://github.com/yt-dlp/yt-dlp)
[![spotDL](https://img.shields.io/badge/spotDL-4.4.3-orange.svg)](https://spotdl.readthedocs.io/)

> **Search Spotify. Explore YouTube. Download both.**
>
> A dual-source music discovery and downloader — browse artist catalogues, albums, playlists, and YouTube channels inside a single dark-themed web app, then queue metadata-rich MP3s with one click.

Tunely is a local Flask app that sits between your browser, the **Spotify Web API**, and **YouTube** (via `yt-dlp`). It combines discovery (autocomplete, top-100 tracks, discographies, channel catalogues, your own library), playback (30-second Spotify previews), and downloading (background job queue with persistent history) into a single interface.

Downloads land on your filesystem fully tagged — title, artist, album, year, and embedded cover art — organized as `downloads/{artist}/{album}/{track}.mp3` for Spotify and `downloads/YouTube/{channel}/{title}.mp3` for YouTube.

**Key capabilities at a glance:**

| Discover | Download | Manage |
|---|---|---|
| 🎤 Artist profiles + top 100 tracks | ⬇ Single tracks, albums, artist top-N | 💾 Persistent history (SQLite) |
| 💿 Album tracklists with pagination | ⬇ YouTube videos and channel bulk | 🔁 Retry failed jobs |
| 📺 YouTube channels + videos | ✅ Multi-select for bulk download | ⚙️ Format + quality settings |
| 📁 Playlists, Liked Songs, Top Artists | 🎯 Smart artist-matching on Spotify | 📊 Stats dashboard |
| 🔍 Live autocomplete, both sources | 🖼 320 kbps MP3 + embedded art | 🔔 Desktop notifications |
| ▶ 30-second Spotify previews | 🔁 Auto-retry per track (configurable) | ⌨️ Keyboard shortcuts |
| 🩹 Typo-tolerant search (both sources) | 🧵 Non-blocking background queue | 🕒 Search history |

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
- [Prerequisites](#-prerequisites)
- [Installation](#-installation)
- [Configuration](#-configuration)
- [Running the App](#-running-the-app)
- [Usage Guide](#-usage-guide)
- [Keyboard Shortcuts](#-keyboard-shortcuts)
- [Project Structure](#-project-structure)
- [API Reference](#-api-reference)
- [How It Works](#-how-it-works)
- [Troubleshooting](#-troubleshooting)
- [Legal Disclaimer](#%EF%B8%8F-legal-disclaimer)
- [Contributing](#-contributing)
- [License](#-license)

---

## ✨ Features

### Discovery — Spotify
- 🔍 **Live autocomplete** — instant suggestions for artists and tracks as you type (debounced, rate-limit friendly)
- 🎤 **Artist profiles** — photo, follower count, genres, and full discography with **paginated albums**
- 🔥 **Top 100 tracks** — ranked by Spotify popularity with a strict primary-artist filter
- 💿 **Album drill-down** — full tracklist with durations, previews, and **pagination for 50+ track compilations**
- 🔗 **Related artists** — discovery grid on every artist page
- 🩹 **Typo recovery** — `chris browm` auto-corrects via word fallback + edit distance, with a "Search original anyway" escape hatch

### Discovery — YouTube
- 🔍 **Live autocomplete** — video suggestions + text suggestions from YouTube's own suggest API
- 📺 **Channel catalogues** — click a channel card to browse its `/videos` tab **inside the app**, with pagination
- 🎬 **Video search** — full results page with channels and videos side by side
- 🩹 **Typo recovery** — three-stage fallback: original → YouTube suggest → longest-word search

### Library (requires Spotify login)
- 📁 **Your playlists** — browse and download any playlist
- ❤️ **Liked Songs** — special visual card with full track list
- 🏆 **Your top artists** — with time-range selector (4 weeks / 6 months / all time)
- 🕒 **Recently played** — last 20 tracks with one-click re-download

### Playback
- ▶ **30-second previews** — native `<audio>` player for any track with a preview URL

### Downloads
- ⬇️ **Multiple scopes** — single track, artist top-N (20/50/100), full album, full playlist, Liked Songs, YouTube channel top-20, YouTube video
- ✅ **Multi-select** — checkboxes on every card, sticky "Download N selected" bar, **mixes Spotify and YouTube** in one action
- 🧵 **Non-blocking queue** — downloads run in a background `ThreadPoolExecutor`; the UI never freezes
- 📊 **Live progress** — per-job progress bar, currently downloading track, per-track error log
- ❌ **Cancellation** — abort any in-flight job
- 🔁 **Auto-retry** — failed items retry once automatically (configurable)
- 🎯 **Smart matching** — Spotify results verified against the primary artist to avoid wrong downloads
- 🖼 **Rich metadata** — MP3 (or M4A/FLAC/Opus), ID3 tags, embedded cover art via FFmpeg
- 📁 **Organized output** — `downloads/{artist}/{album}/{track}.mp3` or `downloads/YouTube/{channel}/{title}.mp3`

### History & Persistence
- 💾 **SQLite-backed** — job history survives server restarts
- 🔁 **Retry any past job** — one-click re-queue from the History view
- 🛟 **Interrupted job recovery** — in-flight jobs marked as `interrupted` on startup, with retry
- 📊 **Stats dashboard** — total jobs, completed/failed tracks, disk usage
- 🗑 **Filtering & cleanup** — filter by status, delete individual jobs, or clear all history

### Settings
- 🎚 **Format** — MP3, M4A, FLAC, or Opus
- 🎚 **Quality** — 128k / 192k / 256k / 320k (for MP3)
- 🧵 **Concurrent downloads** — 1-5 workers
- 🔁 **Auto-retry** toggle
- 🔔 **Browser notifications** toggle

### Infrastructure
- ⚡ **3-layer caching** — frontend debounce, in-memory TTL, OS page cache
- 🛡 **Thread-safe** — shared caches, job registry, and SQLite writes use explicit locks
- 🎨 **Favicon** — SVG musical note icon
- ⌨️ **Keyboard-first** — press `/` or `Cmd/Ctrl+K` to search anywhere
- 🐳 **Docker-ready** — `Dockerfile` + `docker-compose.yml` in `docs/RUNNING.md`
- 🧪 **Graceful degradation** — cancelled jobs, failed downloads, and API errors all surface as UI toasts

---

## 🛠 Tech Stack

| Layer | Technology |
|---|---|
| Backend framework | [Flask 3](https://flask.palletsprojects.com/) |
| Spotify API client | [Spotipy 2.24](https://spotipy.readthedocs.io/) |
| Spotify download | [spotDL 4.4](https://spotdl.readthedocs.io/) |
| YouTube download | [yt-dlp 2026.3+](https://github.com/yt-dlp/yt-dlp) + EJS + PO Token plugins |
| Audio metadata | [FFmpeg](https://ffmpeg.org/) |
| Persistence | SQLite (stdlib `sqlite3`) |
| Concurrency | `concurrent.futures.ThreadPoolExecutor` |
| Config | [python-dotenv](https://pypi.org/project/python-dotenv/) |
| Frontend | Vanilla HTML / CSS / JS (no build step) |

---

## 📋 Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| **Python** | 3.9+ | 3.10 or 3.11 recommended |
| **FFmpeg** | Any recent build | **Required** — both spotDL and yt-dlp use it to merge audio + cover art and write ID3 tags |
| **Spotify account** | **Premium** | Since early 2026, the *owner* of the developer app must have an active Premium subscription |
| **Internet connection** | — | Both Spotify API and YouTube require it |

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

### YouTube plugin installation

As of 2026, yt-dlp requires two plugins to reliably download from YouTube:

```bash
pip install -U yt-dlp yt-dlp-ejs bgutil-ytdlp-pot-provider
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

Or with `uv` (faster, reproducible — matches `uv.lock`):

```bash
uv sync
```

### 4. Get Spotify API credentials

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
2. Click **Create app**
3. Set the **Redirect URI** to exactly: **`http://127.0.0.1:5000/callback`**
   - ⚠️ Use `127.0.0.1`, **not** `localhost` — Spotify treats them as different hosts
4. Copy your **Client ID** and **Client Secret** from the app settings

### 5. Configure environment variables

Copy the template and fill it in:

```bash
cp .env.example .env
```

Edit `.env` (see [Configuration](#-configuration) below).

### 6. Run

```bash
python app.py
```

Open **http://127.0.0.1:5000** in your browser.

> ⚠️ **Important:** You must use `127.0.0.1` in the URL bar — not `localhost` — or Spotify login will fail with `INVALID_CLIENT: Invalid redirect URI`.

---

## ⚙️ Configuration

Tunely is configured through environment variables in `.env`:

```env
# --- Required ---
SPOTIPY_CLIENT_ID=your_spotify_client_id_here
SPOTIPY_CLIENT_SECRET=your_spotify_client_secret_here
SPOTIPY_REDIRECT_URI=http://127.0.0.1:5000/callback

# --- Optional ---
DOWNLOAD_DIR=downloads
MAX_DOWNLOAD_WORKERS=2

# Optional: Netscape-format cookies for age-restricted YouTube videos
# YT_COOKIES_FILE=C:\Users\you\Documents\Tunely\cookies.txt
```

| Variable | Default | Description |
|---|---|---|
| `SPOTIPY_CLIENT_ID` | — | **Required.** From the Spotify Developer Dashboard |
| `SPOTIPY_CLIENT_SECRET` | — | **Required.** From the Spotify Developer Dashboard |
| `SPOTIPY_REDIRECT_URI` | — | **Required.** Must match the dashboard exactly (`http://127.0.0.1:5000/callback`) |
| `DOWNLOAD_DIR` | `downloads` | Output directory for downloaded music |
| `MAX_DOWNLOAD_WORKERS` | `2` | Concurrency of the download queue |
| `YT_COOKIES_FILE` | *(unset)* | Path to a `cookies.txt` for age-restricted YouTube content |

> **OAuth scopes used:** `user-read-private`, `user-read-email`, `user-library-read`, `playlist-read-private`, `playlist-read-collaborative`, `user-read-recently-played`, `user-top-read`.
>
> 🔐 **After upgrading from a previous version**, you must **log out and back in** — the new scopes are only granted on a fresh OAuth flow.

### Runtime settings (`settings.json`)

The Settings page persists to `settings.json` in the project root. Editable via UI or file:

```json
{
  "format": "mp3",
  "quality": "320k",
  "max_workers": 2,
  "browser_notifications": true,
  "auto_retry_failed": true
}
```

### Persistent storage (`tunely.db`)

Download job history lives in `tunely.db` (SQLite). Delete this file to reset all history — your downloaded music files are unaffected.

Both `settings.json` and `tunely.db` are **gitignored**.

---

## ▶️ Running the App

### Development

```bash
python app.py
```

The server starts at **http://127.0.0.1:5000** in Flask's debug mode (auto-reload on file save).

### Production

```bash
pip install gunicorn
gunicorn -w 1 --threads 8 -b 0.0.0.0:5000 app:app
```

> ⚠️ **Use `-w 1`** — Tunely's in-memory download manager and TTL cache are per-process. Running multiple worker processes splits the job registry.

> 📖 Need detailed per-platform setup instructions?
> See [docs/RUNNING.md](docs/RUNNING.md) — covers Windows, macOS, Linux, and Docker.

---

## 📖 Usage Guide

### Search and browse

**Spotify tab** (login required):
1. Type an artist or song name
2. Press **Enter** (or click a suggestion) for full results
3. Click an artist to see their top 100 tracks, albums, and related artists

**YouTube tab** (no login required):
1. Type any query
2. Press **Enter** for channels + videos
3. Click a channel card to browse its catalogue inside the app

### Library (Spotify login required)

Click the **Library** tab to see:
- **❤️ Liked Songs** — special card, click to browse
- **📁 Your Playlists** — full list, click any to open
- **🏆 Your Top Artists** — with 4w / 6m / all-time toggle
- **🕒 Recently Played** — last 20 tracks

### Downloading

| Action | How |
|---|---|
| Single track | ⬇ icon on any track card |
| Artist top N | **Download Top 20 / 50 / 100** buttons in the artist header |
| Full album | **Download Full Album** button on the album view |
| Full playlist | **Download All** button on the playlist view |
| YouTube channel top 20 | **Download Top 20** on the channel header |
| **Multiple tracks** | Check boxes on cards → click **⬇ Download N tracks** in the sticky bar |
| **Select all visible** | **Select all** button in the sticky bar |
| **Mix sources** | Check Spotify AND YouTube items — they'll route to the correct provider |

### Monitoring downloads

The **Downloads** panel (bottom right) shows live progress, current track, and cancel buttons. It auto-refreshes every 2.5 seconds and stops polling when idle.

### History

Click the **⏱** icon in the header (or press `g h`) to see:
- Stats: total jobs, tracks downloaded, failed count, disk usage
- Filter by status: All / Completed / Failed / Interrupted
- **Retry** any job with one click
- **Delete** individual jobs or clear all history

### Settings

Click the **⚙** icon in the header (or press `g ,`) to configure:
- Format (MP3 / M4A / FLAC / Opus)
- Quality (128k / 192k / 256k / 320k)
- Concurrent downloads (1-5)
- Auto-retry failed tracks
- Browser notifications

### Selection

Hover any track or video card to reveal its checkbox. Click to select. The sticky bar appears showing the count. **Selection persists across navigation** — you can mix items from different albums, playlists, and even YouTube channels before clicking Download.

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `/` or `Cmd/Ctrl+K` | Focus search bar |
| `Esc` | Clear search / close modal / blur input |
| `g` `s` | Go to Spotify tab |
| `g` `y` | Go to YouTube tab |
| `g` `l` | Go to Library |
| `g` `h` | Open History |
| `g` `,` | Open Settings |
| `?` | Show shortcuts modal |

---

## 📁 Project Structure

```
tunely/
├── .env                    # Your credentials (gitignored)
├── .env.example            # Template for contributors
├── .gitignore
├── .spotify_cache          # OAuth token (gitignored, auto-created)
├── LICENSE                 # MIT License
├── README.md
├── requirements.txt
├── pyproject.toml
├── uv.lock
├── app.py                  # Flask app + routes
├── spotify_service.py      # Spotify API wrapper with TTL cache
├── youtube_service.py      # yt-dlp wrapper + suggest API
├── downloader.py           # Background download manager
├── storage.py              # SQLite job history + settings
├── tunely.db               # Job history (gitignored, auto-created)
├── settings.json           # Runtime settings (gitignored, auto-created)
├── docs/
│   ├── RUNNING.md          # Cross-platform install
│   └── HOW-IT-WORKS.md     # Technical architecture
├── templates/
│   └── index.html
├── static/
│   ├── style.css
│   ├── app.js
│   └── favicon.svg
└── downloads/              # Output (gitignored)
    ├── {artist}/{album}/{NN}. {title}.mp3
    └── YouTube/{channel}/{title}.mp3
```

| File | Purpose |
|---|---|
| `app.py` | Flask routes, request validation, wiring between services |
| `spotify_service.py` | Spotify API calls, response shaping, TTL caching |
| `youtube_service.py` | yt-dlp wrapper: search, channel browsing, typo recovery, download |
| `downloader.py` | `DownloadJob` state machine + `DownloadManager` thread pool |
| `storage.py` | `Storage` (SQLite history) + `Settings` (persistent JSON) |
| `static/app.js` | All frontend logic — selection, autocomplete, rendering, polling, shortcuts |

---

## 🔌 API Reference

### Auth

| Route | Purpose |
|---|---|
| `GET /login` | Redirect to Spotify OAuth |
| `GET /callback` | Exchange code for token |
| `GET /logout` | Clear cached token |
| `GET /api/me` | Current user (or `{ logged_in: false }`) |

### Spotify Discovery

| Route | Returns |
|---|---|
| `GET /api/autocomplete?q=` | Up to 6 mixed artist/track suggestions |
| `GET /api/search?q=` | `{ artists[], tracks[], query, corrected }` |
| `GET /api/artist/{id}` | Profile + top 100 tracks + first 20 albums |
| `GET /api/artist/{id}/albums?offset=&limit=` | Paginated albums |
| `GET /api/artist/{id}/related` | Up to 20 related artists |
| `GET /api/album/{id}` | Album + first 50 tracks |
| `GET /api/album/{id}/tracks?offset=&limit=` | Paginated tracks |

### Spotify Library

| Route | Returns |
|---|---|
| `GET /api/user/playlists` | User's playlists |
| `GET /api/playlist/{id}` | Playlist + all tracks |
| `GET /api/user/liked` | First 50 liked songs |
| `GET /api/user/top/artists?time_range=` | Top 20 artists |
| `GET /api/user/recent` | Last 20 played tracks |

### YouTube

| Route | Returns |
|---|---|
| `GET /api/youtube/search?q=&limit=` | Video metadata (for autocomplete) |
| `GET /api/youtube/search-full?q=&limit=` | `{ channels[], videos[], query, corrected }` |
| `GET /api/youtube/suggest?q=` | Text suggestions from YouTube's suggest API |
| `GET /api/youtube/channel?url=&offset=&limit=` | Channel metadata + paginated videos |

### Downloads

All download endpoints return immediately with a **job ID**.

| Route | Body | Provider |
|---|---|---|
| `POST /api/download/track` | `{ title, artist }` | Spotify |
| `POST /api/download/artist` | `{ artist_id, limit }` | Spotify |
| `POST /api/download/album` | `{ album_id }` | Spotify |
| `POST /api/download/bulk` | `{ items: [{title, artist}], label }` | Spotify |
| `POST /api/youtube/download` | `{ url, title, artist }` | YouTube |
| `POST /api/youtube/download-bulk` | `{ items: [{url, title, artist}], label }` | YouTube |

### Job Management

| Route | Purpose |
|---|---|
| `GET /api/downloads` | All in-memory jobs (newest first) |
| `GET /api/downloads/{id}` | Status for a single job |
| `POST /api/downloads/{id}/cancel` | Cancel in-flight job |

### History

| Route | Purpose |
|---|---|
| `GET /api/history?limit=&status=` | All past jobs from SQLite |
| `DELETE /api/history/{id}` | Delete a single job |
| `DELETE /api/history` | Clear all history |
| `POST /api/history/{id}/retry` | Re-queue a past job |

### Stats & Settings

| Route | Purpose |
|---|---|
| `GET /api/stats` | Total jobs, tracks, failures, disk usage |
| `GET /api/settings` | Current settings |
| `PATCH /api/settings` | Update one or more settings |

---

## 🧠 How It Works

### Dual-provider download queue

Both Spotify and YouTube jobs share a single `DownloadManager` and appear in the same panel:

```
POST /api/download/* ──► DownloadManager.create_job(provider=…)
                                 │
                                 ▼
                       ThreadPoolExecutor (N workers)
                                 │
                    ┌────────────┴────────────┐
                    ▼                         ▼
              provider="spotdl"        provider="youtube"
                    │                         │
              spotDL.search()              yt-dlp
              spotDL.download()            FFmpeg → MP3
                    │                         │
                    └───────────┬─────────────┘
                                ▼
                    downloads/{artist}/{album}/ or
                    downloads/YouTube/{channel}/
```

`DownloadJob` state is persisted to SQLite after every completion and failure — so a server crash mid-download leaves jobs recoverable.

### The "Top 100" workaround

Spotify [removed the `/artists/{id}/top-tracks` endpoint](https://developer.spotify.com/documentation/web-api) in February 2026. Tunely reconstructs it:

1. Paginated `GET /search?q=artist:"{name}"&type=track` — up to 1000 results
2. Filter to tracks where the **requested artist is the first credited artist**
3. Deduplicate by track ID
4. Sort by `popularity`
5. Take the top N

The trade-off: feature appearances where the artist is a guest *will* appear in Spotify's real top-tracks but *won't* here.

### Typo recovery — Spotify

- Try original query
- Try longest-word fallback (`chris browm songs` → `chris`)
- Try **delete-one-character** variations (`browm` → `brown`)

### Typo recovery — YouTube

- Try original query
- Try YouTube's own suggest API (the exact engine behind "Did you mean…?")
- Try longest-word fallback

When a correction happens, the UI shows a yellow banner: *"Showing results for **chris brown**. [Search original anyway]"*

### Caching

Three layers:
1. **Frontend debounce** (250 ms) — prevents a burst of requests while typing
2. **Server TTL cache** (3-10 min) — artist/album/autocomplete responses cached in-memory
3. **OS page cache** — files in `downloads/` don't re-hit the network

`top_tracks` is **not cached** — it makes up to 20 paginated calls, and caching 100 tracks × N artists would be wasteful for a single-user app.

---

## 🔧 Troubleshooting

### `INVALID_CLIENT: Invalid redirect URI`
`127.0.0.1` vs `localhost` mismatch. Confirm **all three** places match exactly:
- `.env` → `SPOTIPY_REDIRECT_URI`
- Dashboard → Settings → Redirect URIs
- Browser URL bar (use `127.0.0.1:5000`, not `localhost`)

### Login succeeds but `/api/me` returns `logged_in: false`
The callback didn't exchange the code. Check Flask console for "✅ Successfully logged in" — if absent, the `/callback` route has a bug. See `app.py` → `callback()`.

### `403 Forbidden` — "Active premium subscription required"
The owner of the Spotify developer app needs Premium. **It can take a few hours** after upgrading for Spotify's systems to propagate the change.

### `spotdl: command not found`
```bash
pip install --upgrade spotdl
```

### `FileNotFoundError: ffmpeg`
FFmpeg isn't on your PATH. Run `ffmpeg -version` in the **same shell** you launch `python app.py` from.

### YouTube: `"Only images are available for download"`
Missing EJS solver or PO Token provider:
```bash
pip install -U yt-dlp yt-dlp-ejs bgutil-ytdlp-pot-provider
```
Use the **pip** version of yt-dlp, not the standalone zipapp.

### YouTube: `Sign in to confirm you're not a bot`
Export `cookies.txt` (via the "Get cookies.txt LOCALLY" browser extension) and set `YT_COOKIES_FILE` in `.env`.

### Downloads hang at 0%
- YouTube rate-limiting — lower `MAX_DOWNLOAD_WORKERS` to `1`
- Or the track genuinely has no matching source — check the failed log in the Downloads panel

### `401 Unauthorized` from Spotify
`.env` isn't loading. Verify:
```bash
python -c "import os; from dotenv import load_dotenv; load_dotenv(); print(os.getenv('SPOTIPY_CLIENT_ID'))"
```

### `429 Too Many Requests`
Hit Spotify's rate limit. Wait ~60 seconds. The TTL cache prevents most of these.

### Jobs stuck as `interrupted` after restart
This is **expected behavior**. Jobs that were `pending` or `downloading` when the server stopped get marked `interrupted` for safety. Use the **Retry** button in History to re-queue them.

### Files downloaded but no cover art
FFmpeg is present but older. Run `ffmpeg -version` — you want a 2022+ build.

### Selection bar doesn't appear
The selection bar lives in `templates/index.html`. If you're upgrading from an earlier version, ensure you've added:
```html
<div id="selection-bar" class="selection-bar" style="display:none">…</div>
```

### Progress bar stuck
The frontend polls every 2.5s. If nothing updates for 30+ seconds, check the Flask console for tracebacks.

---

## ⚠️ Legal Disclaimer

Tunely is provided **for educational and personal use only**.

- Downloading copyrighted music without permission may be **illegal in your jurisdiction** (DMCA in the US, or equivalent laws elsewhere).
- `spotDL` and `yt-dlp` source audio from YouTube, which violates YouTube's Terms of Service for many use cases.
- **Do not** use Tunely to distribute, resell, or publicly share copyrighted material.
- Respect the licenses of the artists you listen to. If you can afford it, subscribe to Spotify and buy music on Bandcamp — this tool is for offline access to content you already have legitimate rights to.

The author(s) of this project accept **no liability** for how you use it.

---

## 🤝 Contributing

Contributions welcome. Areas that could use improvement:

- **Authentication** — swap `.spotify_cache` for a proper user session table for multi-user deployments
- **Playlist import** — paste a Spotify playlist URL, download all tracks in one shot
- **Better matching** — use Spotify's ISRC codes for exact-match downloads
- **i18n** — all UI strings are English-only
- **Windows service** — install as a scheduled task on Windows
- **Tests** — `pytest` coverage for `SpotifyService`, `YouTubeService`, `DownloadManager`, and API routes
- **Export/import** — backup jobs + settings between machines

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

# 5. Make changes, run the app, test manually
python app.py

# 6. Commit and push
git commit -m "Add: my improvement"
git push origin feature/my-improvement

# 7. Open a pull request
```

### Code style

- **Python** — PEP 8, `black` for formatting
- **JS/CSS** — 4-space indent, semicolons, CSS custom properties for theming
- **API responses** — always JSON-serializable; ISO strings for datetimes

---

## 📄 License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.

---

## 🙏 Acknowledgements

- [Spotipy](https://github.com/spotipy-dev/spotipy) — Pythonic Spotify API wrapper
- [spotDL](https://github.com/spotDL/spotify-downloader) — Spotify metadata + YouTube download
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — YouTube downloader
- [FFmpeg](https://ffmpeg.org/) — audio tooling that makes metadata possible
- [Flask](https://flask.palletsprojects.com/) — staying out of the way

---

<p align="center">
  Built with ☕ and a deep respect for liner notes.
  <br>
  <sub>If Tunely saved you some time, consider starring the repo ⭐</sub>
</p>
```

---



