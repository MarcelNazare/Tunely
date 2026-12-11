# How Tunely Works

A technical walkthrough of what happens under the hood when you click a button in Tunely.

If you're looking for **installation instructions**, see [RUNNING.md](RUNNING.md). This document is about **the architecture**.

---

## 📖 Table of Contents

1. [High-Level Overview](#-high-level-overview)
2. [Tech Stack & Why](#-tech-stack--why)
3. [The Five Components](#-the-five-components)
4. [Authentication Flow](#-authentication-flow)
5. [Search Flows](#-search-flows)
6. [The Download Pipeline](#-the-download-pipeline)
7. [Two Providers, One Queue](#-two-providers-one-queue)
8. [Caching Strategy](#-caching-strategy)
9. [The "Top 100" Workaround](#-the-top-100-workaround)
10. [YouTube Typo Recovery](#-youtube-typo-recovery)
11. [File Storage Layout](#-file-storage-layout)
12. [Concurrency & Threading](#-concurrency--threading)
13. [Known Limitations](#-known-limitations)
14. [Design Decisions & Trade-offs](#-design-decisions--trade-offs)

---

## 🏔 High-Level Overview

Tunely is a **local web app** that unifies two discovery sources and two download engines behind a single interface:

```
┌─────────────┐     ┌─────────────────┐     ┌──────────────┐     ┌──────────────┐
│   Browser   │ ──► │ Flask (app.py)  │ ──► │ Spotify API  │     │              │
│   (UI)      │ ◄── │                 │ ◄── │              │     │              │
└─────────────┘     │  ┌───────────┐  │     └──────────────┘     │              │
                    │  │Download   │  │     ┌──────────────┐     │  downloads/  │
                    │  │Manager    │ ─┼───► │ spotDL + yt- │ ──► │  (your disk) │
                    │  └───────────┘  │     │ dl + FFmpeg  │     │              │
                    │                 │     └──────────────┘     │              │
                    │                 │     ┌──────────────┐     │              │
                    │  SpotifyService │ ──► │ YouTube      │     │              │
                    │  YouTubeService │ ──► │ (scraping,   │     │              │
                    │                 │ ◄── │  suggest)    │     │              │
                    └─────────────────┘     └──────────────┘     └──────────────┘
```

**In one sentence:** The browser asks Flask for search results or downloads; Flask fetches metadata from Spotify/YouTube and hands download work to a background thread pool that fetches audio via `spotDL` or `yt-dlp`, converts it with FFmpeg, and saves it to `downloads/`.

- **Discovery**: Spotify Web API for artists/albums/tracks + YouTube search (with typo recovery) for channels/videos
- **Downloads**: `spotDL` for Spotify-matched tracks + `yt-dlp` for direct YouTube downloads — both run through one shared background queue
- **Output**: metadata-rich 320 kbps MP3s on your local filesystem

**What it is NOT:**
- ❌ Not a cloud service — everything runs on your machine
- ❌ Not multi-user — one person, one browser tab
- ❌ Not a music streaming app — it *downloads* files, it doesn't *stream* them

---

## 🛠 Tech Stack & Why

| Layer | Choice | Why this, not something else |
|---|---|---|
| **Web framework** | Flask | Minimal, single-file friendly, no magic. FastAPI would work but is overkill for 15 routes. |
| **Spotify client** | Spotipy | Official-ish Python wrapper. Handles OAuth + token refresh. Alternatives (raw `requests`) mean re-implementing OAuth. |
| **YouTube download** | yt-dlp | The only actively maintained YouTube downloader in 2026. `pytube` is abandoned. `youtube-dl` is a fork of yt-dlp at this point. |
| **Spotify download** | spotDL | Wraps yt-dlp + FFmpeg with Spotify metadata matching. Without it, every download would need manual artist/album tagging. |
| **Audio conversion** | FFmpeg | The de facto standard. yt-dlp and spotDL both expect it. |
| **Concurrency** | `ThreadPoolExecutor` | Simple, built-in, thread-safe with explicit locks. Not async because spotDL/yt-dlp are blocking libs. |
| **Caching** | In-memory dict + TTL | No Redis, no Memcached. Single user, single process — the OS page cache is enough. |
| **Frontend** | Vanilla JS | No build step. One `.js` file. React would add 200 MB of `node_modules` for 40 KB of logic. |

---

## 🧩 The Five Components

### 1. `app.py` — The Router

**Responsibility:** Parse HTTP requests, validate input, delegate to services, return JSON.

Flask routes fall into four groups:

| Prefix | Purpose | Auth required? |
|---|---|---|
| `/login`, `/callback`, `/logout`, `/api/me` | OAuth + session state | — |
| `/api/autocomplete`, `/api/search`, `/api/artist/*`, `/api/album/*` | Spotify metadata | ✅ Yes |
| `/api/youtube/search`, `/api/youtube/search-full`, `/api/youtube/channel`, `/api/youtube/suggest` | YouTube metadata | ❌ No |
| `/api/download/*` | Queue downloads | — |

**Key design rule:** Routes never do heavy work. They either:
- Return cached data (instant), or
- Spawn a job and return a job ID (instant), or
- Block for the length of one API call (max ~2 seconds)

**No route ever downloads audio** — that's always a background job.

### 2. `spotify_service.py` — The Spotify Wrapper

**Responsibility:** Talk to Spotify. Shape responses. Cache aggressively.

**Key methods:**

| Method | Returns | Cache TTL |
|---|---|---|
| `autocomplete(q)` | 6 mixed artist/track suggestions | 3 min |
| `search_full(q)` | 10 artists + 20 tracks | 5 min |
| `artist_details(id)` | Profile + discography | 10 min |
| `top_tracks(id, name, limit)` | Up to 100 tracks, sorted by popularity | **None** (expensive, called rarely) |
| `album_details(id)` | Album + tracklist | 10 min |

**Caching pattern** — the `@ttl_cache` decorator:

```python
def ttl_cache(seconds):
    def decorator(func):
        def wrapper(*args, **kwargs):
            key = (func.__name__, args, tuple(sorted(kwargs.items())))
            with _cache_lock:
                if key in _cache and time.time() - _cache[key][1] < seconds:
                    return _cache[key][0]
            result = func(*args, **kwargs)
            with _cache_lock:
                _cache[key] = (result, time.time())
            return result
        return wrapper
    return decorator
```

Two properties matter:
- **Thread-safe** — uses `_cache_lock`
- **Keyed on function name + args** — so `autocomplete("chris")` and `search_full("chris")` don't collide

### 3. `youtube_service.py` — The YouTube Wrapper

**Responsibility:** Talk to YouTube via yt-dlp (search) and YouTube's suggest endpoint (typo recovery).

**Key methods:**

| Method | Returns | Source |
|---|---|---|
| `search(q, limit)` | Video metadata (no download) | `yt-dlp ytsearchN:q` |
| `search_full(q, limit)` | `{channels[], videos[]}` with typo retry | `yt-dlp` + suggest fallback |
| `get_channel(url, offset, limit)` | Channel + paginated videos | `yt-dlp {channel}/videos` |
| `suggest(q)` | Text suggestions | `suggestqueries.google.com` |
| `download_audio(url, title, artist)` | Local MP3 path | `yt-dlp` + FFmpeg |

**Two non-obvious details:**

1. **`extract_flat: True`** for searches — yt-dlp returns metadata from the search results page without opening each video page. **10× faster** than the default.
2. **`ytsearchN:query`** is yt-dlp's pseudo-URL syntax — it tells yt-dlp "search YouTube for this string and return the first N results."

### 4. `downloader.py` — The Queue

**Responsibility:** Accept jobs, run them in the background, track progress, expose status.

See [Two Providers, One Queue](#-two-providers-one-queue) below for the full picture.

### 5. `static/app.js` — The UI

**Responsibility:** Everything the user sees. ~700 lines of vanilla JS.

**Structure:**

```
State (isLoggedIn, activeTab, lastSearchQuery)
   │
   ├── Utilities (esc, toast, api, formatDuration)
   ├── Auth (checkAuth)
   ├── Tab switching
   ├── Search input + debounced autocomplete
   ├── Enter → full search
   ├── Renderers (renderArtist, renderAlbum, renderYouTubeChannel, …)
   ├── Download triggers (downloadTrack, downloadArtist, …)
   ├── Downloads panel (startPolling, refreshDownloads)
   └── Preview player (playPreview)
```

**The single polling loop** for downloads:

```javascript
setInterval(refreshDownloads, 2500);   // only while jobs are active
```

Stops polling once every job is `completed`/`failed`/`cancelled` — so a background tab doesn't hammer your server forever.

---

## 🔐 Authentication Flow

Tunely uses **Spotify's Authorization Code Flow** (not Client Credentials) because:
- Client Credentials can't access `/me`
- User login lets future features access private playlists
- It matches how Spotify expects apps to behave in 2026

**The sequence:**

```
1.  Browser → GET /login
2.  Flask → 302 redirect to accounts.spotify.com/authorize
                    ?client_id=...
                    &redirect_uri=http://127.0.0.1:5000/callback
                    &scope=user-read-private user-read-email
                    &state=<random>
3.  User logs in on Spotify, clicks "Agree"
4.  Spotify → 302 redirect to http://127.0.0.1:5000/callback?code=XYZ
5.  Flask /callback:
        → spotify.auth_manager.get_access_token(code)
        → Writes token to .spotify_cache (JSON, 0600 perms)
6.  Flask → 302 redirect to /
7.  Browser loads the UI
8.  Browser → GET /api/me → sees user in cache → "logged_in: true"
```

**Token lifetime:** access token = 1 hour; refresh token = indefinitely (until revoked). Spotipy auto-refreshes when the access token expires — the user stays logged in until they click "Logout."

**The `.spotify_cache` file** is a plain JSON file with your refresh + access tokens:

```json
{
  "access_token": "...",
  "refresh_token": "...",
  "expires_at": 1750000000,
  "scope": "user-read-private user-read-email"
}
```

⚠️ **Never commit this.** It's in `.gitignore`.

**Why "127.0.0.1" not "localhost"?**
Spotify's OAuth server treats them as **different hosts** — a redirect to `localhost:5000` fails if the dashboard has `127.0.0.1:5000` registered (and vice versa). Pick one and use it everywhere: `.env`, dashboard, browser.

---

## 🔍 Search Flows

### Autocomplete (while typing)

```
User types "chris"
    │
    ▼
250ms debounce (don't fire on every keystroke)
    │
    ▼
Frontend decides which endpoint:
    │
    ├── Spotify tab → GET /api/autocomplete?q=chris
    │                     → spotipy.search(type="artist,track")
    │                     → 6 results
    │
    └── YouTube tab → GET /api/youtube/search?q=chris (videos)
                     + GET /api/youtube/suggest?q=chris (text)
                     → merged in frontend
```

**Debounce value: 250ms.** Shorter feels laggy (fires too many requests), longer feels unresponsive.

### Full Search (pressing Enter)

```
User presses Enter
    │
    ├── Spotify tab → GET /api/search?q=...
    │                     → spotipy.search(type="artist,track", limit=20)
    │                     → { artists: [...], tracks: [...] }
    │                     → renderSearchResults() → two grids
    │
    └── YouTube tab → GET /api/youtube/search-full?q=...
                          → yt-dlp ytsearch20:q
                          → group results by channel_id
                          → { channels: [...], videos: [...] }
                          → renderYouTubeResults() → two grids
```

Both endpoints return the **same shape** from the frontend's perspective — one object with two arrays. That's why the two tabs feel identical even though the backends differ.

---

## 📥 The Download Pipeline

This is the core of Tunely. Every download goes through the same four stages, regardless of provider.

### Stage 1 — Enqueue (instant)

```
POST /api/download/track
    { "title": "Under the Influence", "artist": "Chris Brown" }
    │
    ▼
app.py → downloader.create_job(...)
    │
    ├── Creates DownloadJob object
    ├── Stores it in self.jobs (dict keyed by UUID)
    ├── Submits self._run(job) to ThreadPoolExecutor
    └── Returns job_id immediately (no waiting!)
```

**The route returns in <10ms.** The user sees a toast "Queued: …" and can immediately start another search.

### Stage 2 — Download (background)

```
ThreadPoolExecutor worker → DownloadManager._run(job)
    │
    ├── job.status = "downloading"
    ├── job.started_at = now
    │
    └── For each item in job.items:
            ├── job.current = "Artist — Title"
            ├── Attempt 1: spotDL.download() or yt-dlp
            ├── If it raises: sleep 1s, retry
            ├── If it raises again: job.failed += 1, log error
            └── If it succeeds: job.completed += 1
```

**Retry strategy:** one retry, 1-second delay. That's enough for transient network hiccups without wasting time on a genuinely missing track.

**Per-track isolation:** if track 5 of 20 fails, tracks 6–20 still attempt. One failure never aborts the batch.

### Stage 3 — Post-process (inside spotDL/yt-dlp)

```
Raw audio (Opus from YouTube, etc.)
    │
    ▼
FFmpeg:
    ├── Transcode to MP3 at 320 kbps
    ├── Embed ID3 tags (title, artist, album, year)
    ├── Embed cover art (thumbnail from YouTube/Spotify)
    └── Write to downloads/{artist}/{album}/{track}.mp3
```

Both `spotDL` and `yt-dlp` call FFmpeg under the hood. **That's why FFmpeg is required** — none of this works without it.

### Stage 4 — Poll & Report (frontend)

```
Browser → GET /api/downloads (every 2.5s while any job is active)
    │
    ▼
downloader.list_jobs() → [job.to_dict() for each job]
    │
    ▼
renderJobs() → updates progress bars, badges, "Currently downloading: X"
    │
    └── When all jobs finish: setInterval clears itself
```

The frontend polls rather than using WebSockets/SSE because:
- **Simpler** — no extra dependency
- **Stateless** — no long-lived connections to manage
- **Plenty fast** — 2.5s latency for a 3-minute download is invisible

---

## ⚙️ Two Providers, One Queue

`DownloadJob` has a `provider` field that determines which download path runs:

```python
class DownloadJob:
    def __init__(self, job_type, items, label, provider="spotdl"):
        self.provider = provider   # ← this decides everything
        ...
```

Inside `_run()`:

```python
if job.provider == "youtube":
    self.youtube.download_audio(item["url"], title, artist)
else:  # default: "spotdl"
    self._download_spotdl(title, artist)
```

**Why this design?**

| Alternative | Why we rejected it |
|---|---|
| Two separate managers (`SpotifyDownloader`, `YouTubeDownloader`) | Duplicated retry logic, progress tracking, cancellation |
| Two separate queues | User sees two panels, two pollers — bad UX |
| Provider as a subclass of `DownloadJob` | Over-engineered for two cases |

The single queue means **both Spotify and YouTube jobs appear in the same panel** and share the same progress semantics.

**Spotify jobs** carry `{ title, artist }` — the downloader re-searches via spotDL to find the best match, verifying the primary artist matches.

**YouTube jobs** carry `{ url, title, artist }` — the URL is already known from the search result, so no re-search needed. This is why YouTube downloads start faster.

---

## 🚀 Caching Strategy

Tunely uses **three layers of caching**, each solving a different problem:

### Layer 1 — Frontend debounce (250ms)

Prevents a burst of API calls when the user types fast. Server never sees the intermediate states.

### Layer 2 — Server TTL cache (3–10 min)

The `@ttl_cache` decorator in both `spotify_service.py` and `youtube_service.py`:

```python
@ttl_cache(seconds=180)
def autocomplete(self, query: str):
    ...
```

| Endpoint | TTL | Why |
|---|---|---|
| `autocomplete` | 180s | Same user types "chris", then deletes "s", then re-adds — instant |
| `search_full` | 300s | Enter is pressed once per query; TTL mainly helps re-clicks |
| `artist_details` | 600s | Artist data almost never changes |
| `album_details` | 600s | Same |
| `top_tracks` | **none** | Expensive (paginated search); called only on the artist page |

**Cache is process-wide**, not per-user. Single-user app, so this is safe. If we ever go multi-user, this becomes a leak — the cache would need a user dimension.

### Layer 3 — OS page cache (implicit)

Once a file is in `downloads/`, re-opening it (e.g., in a music player) doesn't hit the network. This isn't a Tunely feature — it's how your OS works — but it's the reason subsequent downloads feel instant for the same file.

**What we don't cache:** audio files themselves, Spotify auth tokens, YouTube video streams. Those are either security-sensitive or size-prohibitive.

---

## 🎯 The "Top 100" Workaround

In February 2026, Spotify **removed** the `GET /artists/{id}/top-tracks` endpoint from the Web API. Tunely reproduces it manually.

### The algorithm

```python
def top_tracks(self, artist_id, artist_name, limit=100):
    seen, results = set(), []
    offset = 0
    while len(results) < limit and offset < 1000:
        # 1. Search for the artist's tracks
        page = self.sp.search(q=f'artist:"{artist_name}"', type="track",
                              limit=50, offset=offset)
        for t in page["tracks"]["items"]:
            # 2. Filter: only keep tracks where THIS artist is #1
            if t["artists"][0]["id"] != artist_id:
                continue
            # 3. Deduplicate
            if t["id"] in seen:
                continue
            seen.add(t["id"])
            results.append(t)
        if not page["tracks"]["next"]:
            break
        offset += 50
    # 4. Sort by popularity and truncate
    results.sort(key=lambda x: x["popularity"], reverse=True)
    return results[:limit]
```

### Why each step matters

| Step | Without it |
|---|---|
| **Primary-artist filter** | "Chris Brown" results include features where he's a guest (Lil Wayne ft. Chris Brown) — the artist page becomes a playlist of other people's songs |
| **Deduplication** | Spotify search returns the same track multiple times if it appears on multiple albums (single, album, deluxe, compilation) |
| **Popularity sort** | Search results are ranked by relevance, not popularity — the actual hits end up buried |
| **Pagination loop** | Some artists have 200+ tracks matching the query — without pagination we'd get the top 50 only |

### The trade-off

The result is **close to** the old `/top-tracks` endpoint but not identical:

| | Old API | Tunely's workaround |
|---|---|---|
| Feature appearances | Included | **Excluded** |
| Exact ranking | Spotify's internal algorithm | Popularity score |
| Compilation tracks | Sometimes filtered | Included (if primary artist) |
| Speed | One call | Up to 20 calls (paginated) |

For the purpose of "show me this artist's hits," the workaround is **indistinguishable to users** in practice.

---

## 🩹 YouTube Typo Recovery

Search "chris browm" on YouTube and you'll usually get results — but sometimes zero, especially with foreign names or unusual characters. Tunely handles this with **a three-stage fallback**:

### Stage 1 — Try the original query

```python
result = self._raw_search_full(query, limit)
if result["videos"]:
    return {**result, "corrected": False}
```

Fast path. Most queries succeed here.

### Stage 2 — Ask YouTube what it would have typed

```python
for suggestion in self._suggest_queries(query, limit=3):
    if suggestion.lower() == query.lower():
        continue
    result = self._raw_search_full(suggestion, limit)
    if result["videos"]:
        return {**result, "corrected": True, "query": suggestion}
```

The `suggestqueries.google.com` endpoint is **the exact same service** behind YouTube's "Did you mean…?" feature. It's free, no API key, and returns spell corrections in <50ms.

### Stage 3 — Extract the longest word

```python
words = [w for w in query.split() if len(w) >= 4]
for word in sorted(words, key=len, reverse=True)[:2]:
    result = self._raw_search_full(word, limit)
    if result["videos"]:
        return {**result, "corrected": True, "query": word}
```

If the user typed "chris browm songs pls," and the suggest endpoint fails, try "chris" and "songs" individually. Word-level search is more forgiving than phrase-level.

### The user-facing result

When `corrected: true` comes back, the frontend shows a **yellow banner**:

> ⚠️ No results for "chris browm". Showing results for "**chris brown**". [Search original anyway]

The "Search original anyway" button re-runs the query with `corrected=False` forced, so power users can bypass the correction.

### Why not just use the suggest endpoint directly?

Because **YouTube's suggest is not a search engine** — it returns related queries, not matching videos. "chris brown" → suggest returns ["chris brown songs", "chris brown under the influence", …]. Those are *queries*, not *results*. We still need yt-dlp to actually find videos.

The suggest endpoint's role is **query rewriting**, not searching.

---

## 📁 File Storage Layout

Every download lands in a predictable path:

```
downloads/
├── Chris Brown/
│   └── Indigo/
│       ├── 01. Under the Influence.mp3
│       ├── 02. Take You Down.mp3
│       └── ...
├── Trey Songz/
│   └── Trigga/
│       └── ...
└── YouTube/
    ├── ChrisBrownVEVO/
    │   ├── Chris Brown - Under The Influence.mp3
    │   └── ...
    └── some-other-channel/
        └── ...
```

**Path templates:**

| Provider | Template |
|---|---|
| Spotify (via spotDL) | `{artist}/{album}/{track-number}. {title}.mp3` |
| YouTube (via yt-dlp) | `YouTube/{channel}/{title}.mp3` |

**Why separate trees?**

- Spotify structure matches **music library conventions** (folder-per-album)
- YouTube structure preserves **channel identity** — useful because YouTube channels aren't 1:1 with music artists (VEVO, topic channels, fan uploads)
- The `YouTube/` prefix means music players won't accidentally scan random YouTube videos as album tracks

**Metadata in every file:**

```
Title:       Under the Influence
Artist:      Chris Brown
Album:       Indigo
Year:        2019
Track:       01
Cover:       (embedded 500×500 JPEG)
Bitrate:     320 kbps MP3
```

Because metadata is **embedded in the file** (not just the folder name), you can move any file anywhere and it'll still show correctly in iTunes, VLC, Plex, etc.

---

## 🧵 Concurrency & Threading

Tunely is **multi-threaded but not async** — important nuance.

### The thread pools

```
Main thread (Flask dev server)
    │
    ├── Handles HTTP requests
    ├── Never blocks on downloads
    │
    └── Spawns worker threads in:
         └── ThreadPoolExecutor (max_workers=2, configurable)
               │
               ├── Worker 1: runs a download job
               └── Worker 2: runs another download job
```

### What's protected by locks

| Shared state | Lock | Why |
|---|---|---|
| `_cache` in `spotify_service.py` | `_cache_lock` | Multiple threads may cache simultaneously |
| `_cache` in `youtube_service.py` | `_cache_lock` | Same |
| `self.jobs` in `DownloadManager` | `self.lock` | Created, read, and cancelled from different threads |

**What's NOT protected (safely):**

- Individual `DownloadJob` state (`completed`, `failed`, `current`) — each job is written by **exactly one worker thread**, and read (never written) by the polling thread. No race condition.
- The download itself — each worker has its own `yt-dlp` / `spotDL` instance via the shared client, which is thread-safe per yt-dlp's docs.

### Why not `asyncio`?

Because `spotDL` and `yt-dlp` are **blocking libraries**. Wrapping them in `async` would require `run_in_executor()` on every call, which is exactly what `ThreadPoolExecutor` does — just with more ceremony.

Flask + threading is the right tool for "small number of long-running blocking tasks."

### Why `max_workers=2` by default?

- **1 worker**: too slow for batch downloads (they serialize)
- **2 workers**: good balance — audio downloads are I/O-bound, two threads saturate most home connections
- **5+ workers**: YouTube starts rate-limiting, sometimes IP-blocking. Downloads fail more than they succeed.

The `.env` exposes it as `MAX_DOWNLOAD_WORKERS` for users on fast connections.

---

## ⚠️ Known Limitations

Explicitly documented so future contributors don't re-discover them the hard way:

| Limitation | Why | Workaround |
|---|---|---|
| **Single-user only** | `jobs` dict is in-memory, per-process. Multiple users would collide. | Run on localhost, don't expose to the internet |
| **No job persistence** | Restart the server → all jobs lost | Future: SQLite-backed queue |
| **Spotify Premium required** | 2026 policy change (see [Authentication](#-authentication-flow)) | None — upgrade the app owner's account |
| **Only fetches first 100 tracks** | Spotify's `/search` API caps at 100 per query | Good enough for "top hits"; deep catalogue needs a different approach |
| **YouTube downloads may need cookies** | Age-restricted content requires sign-in | Export `cookies.txt`, set `YT_COOKIES_FILE` in `.env` |
| **No playlist support** | Only artist/album/track-level | Future feature |
| **No parallel pagination** | `top_tracks` calls are serial | Future: `asyncio.gather` over pages |
| **Chromium required for some flows** | Spotify's `/callback` on some browsers needs same-site cookies disabled | Use `127.0.0.1` in `.env`, Chrome usually works |
| **`spotDL` version pinning** | The library changes its API between minor versions | `requirements.txt` pins `==4.4.3` |

---

## 🎨 Design Decisions & Trade-offs

A quick tour of "why is it like that?":

### "Why Flask, not FastAPI?"

FastAPI's main win is async I/O + automatic OpenAPI docs. Tunely has **zero async code** (spotDL and yt-dlp are blocking) and **one developer** who doesn't need OpenAPI docs for a 15-route app. Flask's simpler mental model wins.

### "Why vanilla JS, not React?"

The UI has **one view at a time** (search results OR artist OR album OR channel) and **one global state** (`activeTab`, `isLoggedIn`, `lastSearchQuery`). React's component tree and virtual DOM solve problems Tunely doesn't have. Vanilla JS keeps the total frontend at **~700 lines, ~40 KB**.

### "Why store jobs in a Python dict, not a database?"

**Restart survival isn't a requirement** for a local tool. If you restart the server, you probably want to re-download anyway. A dict is:
- Zero config
- Zero disk I/O
- Trivially debuggable (just `print(downloader.jobs)`)

### "Why is `top_tracks` not cached?"

Because it makes **up to 20 sequential API calls** (pagination). Caching would mean holding 100 tracks × N artists in memory. And the artist page is visited once per session — cache hit rate would be near zero anyway.

If Tunely ever gets "browse this artist over and over" usage, this is the first thing to cache.

### "Why does the frontend poll instead of using WebSockets?"

WebSockets add:
- A second protocol to the server
- Connection state management
- Reconnect logic on the client

For **2.5s latency on a 3-minute download**, polling is invisible to the user. The added complexity of WebSockets would double the frontend code for zero user-perceptible gain.

### "Why does the callback fix matter so much?"

The previous version of `/callback` was:

```python
def callback():
    return redirect("/")   # ❌ Never consumed the code!
```

Spotipy's OAuth flow is **stateful** — it *requires* `auth_manager.get_access_token(code)` to be called in the callback. Without it, the code expires unused, no token is saved, and `/api/me` always returns `logged_in: false`.

This is a subtle but catastrophic bug — the login *appears* to succeed (you don't get an error) but nothing actually works. That's why the fix is documented prominently in the README troubleshooting.

---

## 🔗 Further Reading

- [RUNNING.md](RUNNING.md) — How to install and run on your system
- [README.md](../README.md) — Feature overview + troubleshooting
- [Spotify Web API docs](https://developer.spotify.com/documentation/web-api)
- [yt-dlp README](https://github.com/yt-dlp/yt-dlp)
- [spotDL docs](https://spotdl.readthedocs.io/)

---

*Last updated: December 2026. If this document drifts out of sync with the code, the code is authoritative.*
```

---

## 📁 Where to place it

```
tunely/
├── README.md
├── docs/
│   ├── RUNNING.md           ← installation guide
│   └── HOW-IT-WORKS.md      ← this file
├── app.py
├── ...
```

Then link from the main README right after the intro, alongside the RUNNING.md link:

```markdown
> 📖 **New here?**
> - [docs/RUNNING.md](docs/RUNNING.md) — install and run on Windows, macOS, Linux, or Docker
> - [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) — technical deep-dive on architecture, flows, and design decisions
```
