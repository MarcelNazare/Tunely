# Running Tunely on Multiple Systems

This guide walks you through installing and running Tunely on **Windows**, **macOS**, **Linux**, or **Docker**.

If you're just trying to get started quickly, jump to your platform:

- [Windows](#-windows-1011)
- [macOS](#-macos-1213-intel--apple-silicon)
- [Linux](#-linux-ubuntu--debian--fedora--arch)
- [Docker](#-docker-any-os)

---

## 📋 What You Need (all platforms)

| Requirement | Why | Minimum |
|---|---|---|
| **Python 3.9+** | Runs the Flask server | 3.10+ recommended |
| **FFmpeg** | Converts audio + embeds cover art | Any 2022+ build |
| **Git** | Clones the repo | Any |
| **Spotify Developer Account** | Provides API credentials | Free to create |
| **~500 MB disk** | Python venv + dependencies | — |

> ⚠️ **Spotify Premium is required.** Since early 2026, Spotify requires the *owner of the developer app* to have an active Premium subscription. Free accounts will get `403 Forbidden` errors on every API call.

---

## 🪟 Windows (10/11)

### 1. Install Python

Download **Python 3.11** or **3.12** from [python.org](https://www.python.org/downloads/windows/).

During install:
- ✅ Check **"Add python.exe to PATH"**
- ✅ Check **"Install pip"**

Verify in PowerShell:

```powershell
python --version
pip --version
```

If `python` isn't recognized, close and reopen PowerShell.

### 2. Install FFmpeg

**Option A — winget (fastest):**

```powershell
winget install Gyan.FFmpeg
```

**Option B — Chocolatey:**

```powershell
choco install ffmpeg
```

**Option C — manual:**

1. Download a **release full build** from [ffmpeg.org/download.html](https://ffmpeg.org/download.html#build-windows) (grab the `ffmpeg-release-full.7z` archive)
2. Extract to `C:\ffmpeg\`
3. Add `C:\ffmpeg\bin` to your **System PATH**:
   - Win + S → "Environment Variables" → **Edit the system environment variables**
   - **Environment Variables…** → under **System variables**, select `Path` → **Edit**
   - **New** → paste `C:\ffmpeg\bin` → **OK** on every dialog

Verify in a **new** PowerShell window:

```powershell
ffmpeg -version
```

### 3. Install uv (recommended) or pip

**uv** (fast, reproducible — matches the project's `uv.lock`):

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
```

Close and reopen PowerShell, then verify:

```powershell
uv --version
```

> 📝 **Skip uv** if you prefer plain pip — see [Manual pip method](#manual-pip-method-alternative) at the bottom.

### 4. Clone and configure

```powershell
cd $HOME\Documents\Projects
git clone https://github.com/yourname/tunely.git
cd tunely
```

Copy the env template:

```powershell
Copy-Item .env.example .env
```

Open `.env` in Notepad (or your editor) and fill in:

```env
SPOTIPY_CLIENT_ID=your_client_id_here
SPOTIPY_CLIENT_SECRET=your_client_secret_here
SPOTIPY_REDIRECT_URI=http://127.0.0.1:5000/callback
DOWNLOAD_DIR=downloads
MAX_DOWNLOAD_WORKERS=2
```

> 🔑 Get credentials at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) → create app → copy Client ID + Secret. Add the exact redirect URI `http://127.0.0.1:5000/callback`.

### 5. Install dependencies and run

```powershell
uv sync
uv run app.py
```

You should see:

```
 * Running on http://127.0.0.1:5000
```

Open **http://127.0.0.1:5000** in your browser.

### 🐛 Windows-specific gotchas

| Symptom | Fix |
|---|---|
| `python: command not found` | Reinstall Python with "Add to PATH" checked, or use `py` instead of `python` |
| `ffmpeg: command not found` | FFmpeg not in PATH — verify with a **new** PowerShell window |
| `Running scripts is disabled on this system` | Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once |
| Long paths fail during `uv sync` | Enable long paths: `Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name LongPathsEnabled -Value 1` (admin required) |
| Antivirus blocks `.venv\Scripts\*.exe` | Add an exclusion for the project folder |

---

## 🍎 macOS (12/13, Intel & Apple Silicon)

### 1. Install Homebrew (if you don't have it)

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

Follow the "Next steps" printed at the end (usually two `echo >> ~/.zprofile` commands).

### 2. Install Python, FFmpeg, and Git

```bash
brew install python@3.12 ffmpeg git
```

Verify:

```bash
python3 --version    # should be 3.12.x
ffmpeg -version
```

> 📝 Homebrew installs Python as `python3`, **not** `python`. `uv` handles this automatically — if you use pip instead, substitute `python3` / `pip3` everywhere.

### 3. Install uv (recommended)

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Add uv to your PATH (the installer prints this):

```bash
echo 'eval "$(uv generate-shell-completion zsh)"' >> ~/.zshrc
source ~/.zshrc
```

Verify:

```bash
uv --version
```

### 4. Clone and configure

```bash
cd ~/Documents/Projects
git clone https://github.com/yourname/tunely.git
cd tunely
cp .env.example .env
```

Edit `.env`:

```bash
open -e .env        # opens in TextEdit
# or
nano .env
```

Fill in your Spotify credentials (same as Windows above).

### 5. Install dependencies and run

```bash
uv sync
uv run app.py
```

Open **http://127.0.0.1:5000**.

### 🐛 macOS-specific gotchas

| Symptom | Fix |
|---|---|
| `xcrun: error: invalid active developer path` | Run `xcode-select --install` |
| `ffmpeg: command not found` on Apple Silicon | Ensure `/opt/homebrew/bin` is in PATH: `echo 'export PATH="/opt/homebrew/bin:$PATH"' >> ~/.zshrc` |
| `Permission denied` on `.venv/bin/*` | `chmod +x .venv/bin/*` |
| Homebrew `python@3.12` is keg-only | `uv` finds it automatically; if using pip: `brew link --overwrite python@3.12` |
| Gatekeeper blocks downloading audio | Tunely only writes to your `downloads/` folder — no Gatekeeper prompt unless you move files to Applications |

---

## 🐧 Linux (Ubuntu / Debian / Fedora / Arch)

### 1. Install system dependencies

**Ubuntu / Debian:**

```bash
sudo apt update
sudo apt install -y python3 python3-venv python3-pip ffmpeg git curl
```

**Fedora:**

```bash
sudo dnf install -y python3 python3-pip ffmpeg git curl
```

**Arch / Manjaro:**

```bash
sudo pacman -S python python-pip ffmpeg git curl
```

Verify:

```bash
python3 --version
ffmpeg -version
```

> 📝 On Ubuntu 22.04+, FFmpeg is in `universe` — usually enabled by default. If `apt` says "package not found": `sudo add-apt-repository universe && sudo apt update`.

### 2. Install uv

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
source $HOME/.cargo/env
```

Verify:

```bash
uv --version
```

### 3. Clone and configure

```bash
cd ~/Projects
git clone https://github.com/yourname/tunely.git
cd tunely
cp .env.example .env
nano .env
```

Fill in Spotify credentials.

### 4. Install dependencies and run

```bash
uv sync
uv run app.py
```

Open **http://127.0.0.1:5000** in your browser.

### 🐛 Linux-specific gotchas

| Symptom | Fix |
|---|---|
| `ERROR: Could not build wheels for ...` | Install build tools: `sudo apt install build-essential python3-dev` |
| No audio playback in browser | Check that your system's audio works — Chrome/Firefox play through PulseAudio/PipeWire normally |
| `permission denied` running `uv run app.py` | Don't use `sudo` — run as your normal user |
| Running on a headless server | Use `ssh -L 5000:127.0.0.1:5000 user@host` then open `http://localhost:5000` locally |
| `ffmpeg` installed but `spotdl` can't find it | Confirm `which ffmpeg` returns a path (not an alias), and run `spotdl --version` to test |

---

## 🐳 Docker (Any OS)

If you have [Docker Desktop](https://www.docker.com/products/docker-desktop/) installed, you can skip every dependency above — the image bundles Python, FFmpeg, and everything else.

### 1. Create a `Dockerfile` in the project root

```dockerfile
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg curl git \
 && rm -rf /var/lib/apt/lists/*

# Install uv
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:$PATH"

WORKDIR /app

# Install dependencies first (better layer caching)
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

# Copy the rest of the app
COPY . .

EXPOSE 5000

# Tunely binds to 0.0.0.0 so the port is reachable from the host
CMD ["uv", "run", "app.py", "--host", "0.0.0.0"]
```

### 2. Create a `docker-compose.yml`

```yaml
services:
  tunely:
    build: .
    ports:
      - "5000:5000"
    env_file:
      - .env
    volumes:
      - ./downloads:/app/downloads
      - ./.spotify_cache:/app/.spotify_cache
    restart: unless-stopped
```

> 📝 `app.py` runs on `127.0.0.1:5000` by default. When running in Docker, change `app.run(...)` to `app.run(host="0.0.0.0", ...)` or pass `--host 0.0.0.0`. The `.env` redirect URI stays `http://127.0.0.1:5000/callback` because your **browser** is on the host — Docker just forwards the port.

### 3. Build and run

```bash
docker compose up --build
```

Open **http://127.0.0.1:5000**.

### 4. Update after pulling new code

```bash
git pull
docker compose up --build -d
```

### 🐛 Docker gotchas

| Symptom | Fix |
|---|---|
| Browser can't reach `127.0.0.1:5000` | Ensure `app.run(host="0.0.0.0")` in `app.py` |
| `.spotify_cache` becomes a *directory* on the host | Pre-create it: `touch .spotify_cache` **before** `docker compose up` |
| Spotify login redirects to a dead page | Redirect URI in the developer dashboard must be `http://127.0.0.1:5000/callback` **exactly** |
| Downloads end up empty in `./downloads` | On macOS/Windows, Docker volume mounts can be slow — expect slower downloads |
| `permission denied` writing to `downloads/` | `chmod -R 777 downloads` (or run the container with `--user $(id -u):$(id -g)`) |

---

## 🔁 Manual pip method (alternative)

If you don't want to use `uv`, every platform can use plain pip:

### Windows (PowerShell)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

### macOS / Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

To deactivate later: `deactivate`.

---

## 🎯 After the First Run — Sanity Checks

Open **http://127.0.0.1:5000** and verify:

| Check | Expected result |
|---|---|
| Click **Login with Spotify** | Redirects to Spotify, then back to Tunely with your name + avatar in the header |
| Type `chris brown` in the Spotify tab + Enter | Results page shows 🎤 Artists and 🎵 Songs |
| Switch to **YouTube** tab, type `chris brown` + Enter | Results page shows 📺 Channels and 🎬 Videos |
| Click a channel card | Loads that channel's catalog **inside Tunely** |
| Click **⬇ Download** on any item | The Downloads panel (bottom-right) shows a live progress bar |
| Files appear in `downloads/` | `downloads/YouTube/{channel}/{title}.mp3` or `downloads/{artist}/{album}/…` |

If any of these fail, jump to the [Troubleshooting section in the README](../README.md#-troubleshooting).

---

## 🆚 Quick Comparison — Which Method Should I Use?

| Your situation | Recommended |
|---|---|
| Personal laptop, just want it running | **uv** (fast, matches `uv.lock`) |
| Contributing code / running tests | **uv** + `uv sync --dev` |
| Corporate laptop with locked-down PATH | **Docker** |
| Server / NAS / Raspberry Pi | **Docker** |
| Minimal tools, prefer traditional Python | **Manual pip** |
| CI pipeline | **uv** (`uv sync --frozen`) |

---

## 🆘 Still Stuck?

Gather these before opening an issue:

```bash
python --version         # or python3 --version
ffmpeg -version | head -1
uv --version
git log -1 --oneline
```

Plus the **full stack trace** from the terminal, and the **exact URL** shown in your browser when something fails. Nine times out of ten the answer is:

1. FFmpeg not on PATH
2. Redirect URI mismatch in the Spotify dashboard
3. `127.0.0.1` vs `localhost` mismatch

Welcome to Tunely 🎵
```

---

## 📁 Where to put it in your repo

```
tunely/
├── README.md
├── docs/
│   └── RUNNING.md        ← this file
├── app.py
├── ...
```






