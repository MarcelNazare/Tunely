// ============================================================
// Tunely — Frontend
// ============================================================

// ---------------- State ----------------
let currentPreview = null;
let pollingInterval = null;
let isLoggedIn = false;
let activeTab = "spotify";
let lastSearchQuery = "";
let libraryCache = null;
let currentSettings = null;
let jobStateCache = {};
let gPending = false;
let gTimer = null;

// ============================================================
// Utilities
// ============================================================
const el = (html) => {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstChild;
};

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

function toast(message, type = 'info') {
    const t = el(`<div class="toast ${type}">${esc(message)}</div>`);
    document.getElementById('toasts').appendChild(t);
    setTimeout(() => t.remove(), 5000);
}

async function api(url, options = {}) {
    const res = await fetch(url, options);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

function formatDuration(sec) {
    if (!sec) return '--:--';
    const m = Math.floor(sec / 60);
    const s = String(Math.floor(sec % 60)).padStart(2, '0');
    return `${m}:${s}`;
}
function formatMs(ms) { return formatDuration(Math.floor(ms / 1000)); }

function formatCount(n) {
    if (n == null) return null;
    if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
    if (n >= 1_000_000)     return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1_000)         return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(n);
}

function formatBytes(b) {
    if (b == null) return '—';
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatRelative(iso) {
    if (!iso) return '—';
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString();
}

// ============================================================
// Playlist / Channel / Video URL parsers
// ============================================================
function parseSpotifyPlaylistUrl(text) {
    const t = String(text || '').trim();
    const urlMatch = t.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([a-zA-Z0-9]{15,})/);
    if (urlMatch) return urlMatch[1];
    const embedMatch = t.match(/open\.spotify\.com\/embed\/playlist\/([a-zA-Z0-9]{15,})/);
    if (embedMatch) return embedMatch[1];
    const uriMatch = t.match(/^spotify:playlist:([a-zA-Z0-9]{15,})$/);
    if (uriMatch) return uriMatch[1];
    const shortMatch = t.match(/^playlist[\/:]([a-zA-Z0-9]{15,})$/);
    if (shortMatch) return shortMatch[1];
    return null;
}

function parseYouTubePlaylistUrl(text) {
    const t = String(text || '').trim();
    try {
        const url = new URL(t);
        if (url.hostname.includes('youtube.com') || url.hostname === 'youtu.be') {
            const list = url.searchParams.get('list');
            if (list) return list;
        }
    } catch { /* not a URL */ }
    if (/^(PL|UU|LL|FL|OL)[a-zA-Z0-9_-]{10,}$/.test(t)) return t;
    return null;
}

function parseYouTubeChannelUrl(text) {
    const t = String(text || '').trim();
    try {
        const url = new URL(t);
        if (url.hostname.includes('youtube.com')) {
            const p = url.pathname;
            if (/^\/(@|c\/|channel\/|user\/)/.test(p)) {
                const parts = p.split('/').filter(Boolean);
                const name = (parts[parts.length - 1] || 'Channel').replace(/^@/, '');
                return { url: t, name };
            }
        }
    } catch { /* not a URL */ }
    return null;
}

function parseYouTubeVideoUrl(text) {
    const t = String(text || '').trim();
    try {
        const url = new URL(t);
        const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

        // https://youtu.be/<id>?si=...
        if (host === 'youtu.be') {
            const id = url.pathname.split('/').filter(Boolean)[0];
            if (id && /^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
        }

        // https://youtube.com/watch?v=<id> or /shorts/<id> or /live/<id> or /embed/<id>
        if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
            const vParam = url.searchParams.get('v');
            if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
                if (/^[a-zA-Z0-9_-]{11}$/.test(parts[1])) return parts[1];
            }
        }
    } catch { /* not a URL */ }

    if (/^[a-zA-Z0-9_-]{11}$/.test(t)) return t;
    return null;
}

function confirmLargeBulkDownload(count, label) {
    if (count <= 20) return true;
    const plural = count === 1 ? '' : 's';
    let msg = `Download ${count} track${plural} from "${label}"?`;
    if (count > 100) {
        msg += '\n\n⚠️ This is a large playlist — downloading will take a long time.';
    }
    return confirm(msg);
}

// ============================================================
// Player — unified audio player (local | preview | stream)
// ============================================================
const Player = {
    audio: null,
    queue: [],
    index: 0,
    mode: 'local',
    initialised: false,

    init() {
        if (this.initialised) return;
        this.initialised = true;

        this.audio = new Audio();
        this.audio.preload = 'metadata';
        this.audio.volume = 1;

        this.audio.addEventListener('ended', () => this.next());
        this.audio.addEventListener('timeupdate', () => this.updateProgress());
        this.audio.addEventListener('loadedmetadata', () => {
            document.getElementById('player-duration').textContent =
                this.formatTime(this.audio.duration);
        });
        this.audio.addEventListener('play', () => this.updatePlayButton());
        this.audio.addEventListener('pause', () => this.updatePlayButton());
        this.audio.addEventListener('error', () => {
            if (!this.audio.src) return;
            toast('Playback error — file may be missing', 'error');
            this.next();
        });

        document.getElementById('player-play').onclick = () => this.toggle();
        document.getElementById('player-prev').onclick = () => this.prev();
        document.getElementById('player-next').onclick = () => this.next();
        document.getElementById('player-close').onclick = () => this.close();
        document.getElementById('player-seek').oninput = (e) => {
            if (this.audio.duration) {
                this.audio.currentTime = (parseFloat(e.target.value) / 100) * this.audio.duration;
            }
        };
        document.getElementById('player-vol').oninput = (e) => {
            this.audio.volume = parseFloat(e.target.value);
            document.getElementById('player-vol-icon').textContent =
                this.audio.volume === 0 ? '🔇' :
                this.audio.volume < 0.5 ? '🔉' : '🔊';
        };
    },

    current() { return this.queue[this.index] || null; },

    playTrack(track, queue, index) {
        this.mode = 'local';
        this.queue = queue || [track];
        this.index = index || 0;
        this._load();
    },

    playPreview(url, title, artist) {
        this.mode = 'preview';
        this.queue = [{ isPreview: true, preview_url: url, title, artist }];
        this.index = 0;
        this._load();
    },

    async playStream(provider, identifier, title, artist) {
        try {
            document.getElementById('player-bar').style.display = 'flex';
            document.body.classList.add('has-player');
            document.getElementById('player-title').textContent = title || 'Loading…';
            document.getElementById('player-artist').textContent = artist || 'Resolving stream…';
            document.getElementById('player-cover').textContent =
                provider === 'youtube' ? '📺' : '🎵';
            document.getElementById('player-mode-badge').style.display = 'none';
            document.getElementById('player-controls').style.display = 'flex';

            let endpoint;
            if (provider === 'youtube') {
                endpoint = `/api/play/youtube/${encodeURIComponent(identifier)}`;
            } else {
                endpoint = `/api/play/spotify?q=${encodeURIComponent(identifier)}`;
            }

            const res = await fetch(endpoint);
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Stream failed');
            }
            const data = await res.json();

            this.mode = 'stream';
            this.queue = [{
                provider,
                stream_url: data.stream_url,
                title: data.title || title,
                artist: data.artist || artist,
                video_id: provider === 'youtube' ? identifier : null,
            }];
            this.index = 0;

            this.audio.src = data.stream_url;
            this.audio.play().catch(err => {
                toast(`Cannot play: ${err.message}`, 'error');
            });
            this._renderNowPlaying();
            this._updateModeUI();
            this._highlightCurrentCard();
        } catch (e) {
            document.getElementById('player-bar').style.display = 'none';
            document.body.classList.remove('has-player');
            toast(`Stream failed: ${e.message}`, 'error');
        }
    },

    _load() {
        const t = this.current();
        if (!t) return;

        let src;
        if (t.isPreview) {
            src = t.preview_url;
        } else if (t.stream_url) {
            src = t.stream_url;
        } else {
            const encoded = t.path.split('/').map(encodeURIComponent).join('/');
            src = `/files/${encoded}`;
        }

        this.audio.src = src;
        this.audio.play().catch(err => {
            toast(`Cannot play: ${err.message}`, 'error');
        });

        this._renderNowPlaying();
        this._updateModeUI();
        document.getElementById('player-bar').style.display = 'flex';
        document.body.classList.add('has-player');
        this._highlightCurrentCard();
    },

    toggle() {
        if (!this.audio.src) return;
        if (this.audio.paused) this.audio.play();
        else this.audio.pause();
    },

    next() {
        if (this.index < this.queue.length - 1) {
            this.index++;
            this._load();
        } else if (this.mode === 'local') {
            this.audio.pause();
            this.audio.currentTime = 0;
        }
    },

    prev() {
        if (this.audio.currentTime > 3) {
            this.audio.currentTime = 0;
            return;
        }
        if (this.index > 0) {
            this.index--;
            this._load();
        }
    },

    close() {
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.audio.load();
        document.getElementById('player-bar').style.display = 'none';
        document.body.classList.remove('has-player');
        this.queue = [];
        this.index = 0;
        this._highlightCurrentCard();
    },

    _renderNowPlaying() {
        const t = this.current();
        if (!t) return;
        document.getElementById('player-title').textContent = t.title || '—';
        const parts = [t.artist, t.album].filter(Boolean);
        document.getElementById('player-artist').textContent = parts.join(' — ') || '—';

        const coverEl = document.getElementById('player-cover');
        const emoji = t.provider === 'youtube' ? '📺' :
                      t.provider === 'spotify' ? '🎵' : '💾';
        const coverUrl = t.cover
            ? t.cover
            : (t.path ? `/api/local/cover?path=${encodeURIComponent(t.path)}` : null);

        if (coverUrl) {
            coverEl.innerHTML = `<img src="${esc(coverUrl)}" alt=""
                onerror="this.style.display='none';this.parentElement.textContent='${emoji}'">`;
        } else {
            coverEl.textContent = emoji;
        }
    },

    _updateModeUI() {
        const controls = document.getElementById('player-controls');
        const badge = document.getElementById('player-mode-badge');
        if (this.mode === 'preview') {
            controls.style.display = 'none';
            badge.style.display = 'inline-block';
            badge.textContent = 'PREVIEW · 30s';
        } else {
            controls.style.display = 'flex';
            badge.style.display = 'none';
        }
    },

    updatePlayButton() {
        document.getElementById('player-play').textContent = this.audio.paused ? '▶' : '⏸';
    },

    updateProgress() {
        const pct = this.audio.duration
            ? (this.audio.currentTime / this.audio.duration) * 100
            : 0;
        document.getElementById('player-seek').value = pct;
        document.getElementById('player-time').textContent =
            this.formatTime(this.audio.currentTime);
    },

    formatTime(sec) {
        if (!sec || isNaN(sec)) return '0:00';
        const m = Math.floor(sec / 60);
        const s = String(Math.floor(sec % 60)).padStart(2, '0');
        return `${m}:${s}`;
    },

    _highlightCurrentCard() {
        document.querySelectorAll('.card.playing').forEach(c => c.classList.remove('playing'));
        const t = this.current();
        if (!t) return;

        if (this.mode === 'local' && t.path) {
            document.querySelectorAll('.local-play').forEach(btn => {
                if (btn.dataset.path === t.path) {
                    btn.closest('.card')?.classList.add('playing');
                }
            });
        } else if (this.mode === 'stream' && t.video_id) {
            document.querySelectorAll('.play-track').forEach(btn => {
                if (btn.dataset.provider === 'youtube' && btn.dataset.identifier === t.video_id) {
                    btn.closest('.card')?.classList.add('playing');
                }
            });
        }
    },
};

// ============================================================
// Global .play-track handler
// ============================================================
document.addEventListener('click', (e) => {
    const btn = e.target.closest('.play-track');
    if (!btn) return;
    e.stopPropagation();
    Player.playStream(
        btn.dataset.provider,
        btn.dataset.identifier,
        btn.dataset.title,
        btn.dataset.artist,
    );
});

// ============================================================
// My Music (local library)
// ============================================================
async function loadMyMusic() {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Scanning your music…</p></div>`;
    try {
        const tracks = await api('/api/local/tracks');
        renderMyMusic(tracks);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderMyMusic(tracks) {
    const main = document.getElementById('main');

    if (!tracks.length) {
        main.innerHTML = `
            <div class="search-header">
                <h1>My Music</h1>
                <p>Nothing downloaded yet</p>
            </div>
            <div class="section">
                <p style="color:var(--muted);text-align:center;padding:40px">
                    Download some tracks from Spotify or YouTube — they'll appear here, ready to play.
                </p>
            </div>`;
        return;
    }

    const totalSize = tracks.reduce((sum, t) => sum + (t.size || 0), 0);
    const grouped = {};
    for (const t of tracks) (grouped[t.artist] = grouped[t.artist] || []).push(t);

    let html = `
        <div class="search-header">
            <h1>My Music</h1>
            <p>${tracks.length} track${tracks.length !== 1 ? 's' : ''} · ${Object.keys(grouped).length} artist${Object.keys(grouped).length !== 1 ? 's' : ''} · ${formatBytes(totalSize)}</p>
            <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn-primary" id="play-all-music">▶ Play All</button>
                <button class="btn-icon" id="shuffle-music">🔀 Shuffle</button>
            </div>
        </div>`;

    for (const [artist, list] of Object.entries(grouped)) {
        html += `
            <div class="section">
                <h2 class="section-title">${esc(artist)} <span style="color:var(--muted);font-size:13px;font-weight:400">(${list.length})</span></h2>
                <div class="grid">
                    ${list.map(t => renderLocalTrackCard(t)).join('')}
                </div>
            </div>`;
    }

    main.innerHTML = html;

    document.getElementById('play-all-music').onclick = () => {
        Player.playTrack(tracks[0], tracks, 0);
    };
    document.getElementById('shuffle-music').onclick = () => {
        const shuffled = [...tracks].sort(() => Math.random() - 0.5);
        Player.playTrack(shuffled[0], shuffled, 0);
    };

    main.querySelectorAll('.local-play').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            const idx = tracks.findIndex(t => t.path === btn.dataset.path);
            if (idx >= 0) Player.playTrack(tracks[idx], tracks, idx);
        };
    });
    main.querySelectorAll('.local-delete').forEach(btn => {
        btn.onclick = async (ev) => {
            ev.stopPropagation();
            if (!confirm(`Delete "${btn.dataset.title}"? This cannot be undone.`)) return;
            try {
                await api(`/api/local/track?path=${encodeURIComponent(btn.dataset.path)}`, { method: 'DELETE' });
                toast('File deleted.');
                loadMyMusic();
            } catch (e) { toast(`Error: ${e.message}`, 'error'); }
        };
    });

    Player._highlightCurrentCard();
}

function renderLocalTrackCard(t) {
    const isCurrent = Player.current()?.path === t.path;
    const emoji = t.provider === 'youtube' ? '📺' : '🎵';
    const coverUrl = t.cover
        ? t.cover
        : `/api/local/cover?path=${encodeURIComponent(t.path)}`;

    return `
        <div class="card ${isCurrent ? 'playing' : ''}">
            <div class="cover-wrap">
                <img src="${esc(coverUrl)}" loading="lazy" alt=""
                     onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">
                <div class="cover-fallback" style="display:none">${emoji}</div>
            </div>
            <h3 title="${esc(t.title)}">${esc(t.title)}</h3>
            <div class="sub" title="${esc(t.album || t.artist)}">${esc(t.album || t.artist)} · ${formatBytes(t.size)}</div>
            <div class="card-actions">
                <button class="btn-icon local-play" data-path="${esc(t.path)}">▶ Play</button>
                <button class="btn-icon local-delete"
                        data-path="${esc(t.path)}"
                        data-title="${esc(t.title)}">🗑</button>
            </div>
        </div>`;
}

// ============================================================
// Selection
// ============================================================
const Selection = {
    items: new Map(),
    key(item) { return `${item.provider || 'spotify'}::${item.title || ''}::${item.artist || ''}::${item.url || ''}`; },
    has(item) { return this.items.has(this.key(item)); },
    toggle(item) {
        const k = this.key(item);
        if (this.items.has(k)) this.items.delete(k);
        else this.items.set(k, item);
        this.render();
    },
    clear() { this.items.clear(); this.render(); },
    size() { return this.items.size; },
    list() { return Array.from(this.items.values()); },
    render() {
        const bar = document.getElementById('selection-bar');
        if (!bar) return;
        const n = this.items.size;
        if (n === 0) {
            bar.style.display = 'none';
            document.body.classList.remove('has-selection');
        } else {
            bar.style.display = 'flex';
            document.body.classList.add('has-selection');
            document.getElementById('selection-count').textContent =
                `${n} track${n !== 1 ? 's' : ''} selected`;
            document.getElementById('download-selected-btn').textContent =
                `⬇ Download ${n} track${n !== 1 ? 's' : ''}`;
        }
        document.querySelectorAll('.track-checkbox').forEach(cb => {
            const item = {
                provider: cb.dataset.provider || 'spotify',
                title: cb.dataset.title,
                artist: cb.dataset.artist,
                url: cb.dataset.url || null,
            };
            const checked = this.has(item);
            cb.checked = checked;
            cb.closest('.card')?.classList.toggle('selected', checked);
        });
    },
};

function trackCheckboxHTML(item) {
    const checked = Selection.has(item) ? 'checked' : '';
    return `
        <label class="track-select" aria-label="Select ${esc(item.title || '')}">
            <input type="checkbox" class="track-checkbox"
                   data-provider="${esc(item.provider || 'spotify')}"
                   data-title="${esc(item.title || '')}"
                   data-artist="${esc(item.artist || '')}"
                   data-url="${esc(item.url || '')}"
                   ${checked}>
            <span class="checkmark"></span>
        </label>`;
}

document.addEventListener('change', (e) => {
    if (!e.target.classList.contains('track-checkbox')) return;
    const cb = e.target;
    Selection.toggle({
        provider: cb.dataset.provider || 'spotify',
        title: cb.dataset.title,
        artist: cb.dataset.artist,
        url: cb.dataset.url || null,
    });
});

document.addEventListener('DOMContentLoaded', () => {
    const selectAll = document.getElementById('select-all-btn');
    const clearBtn = document.getElementById('clear-selection-btn');
    const dlBtn = document.getElementById('download-selected-btn');

    if (selectAll) selectAll.onclick = () => {
        document.querySelectorAll('.track-checkbox').forEach(cb => {
            const item = {
                provider: cb.dataset.provider || 'spotify',
                title: cb.dataset.title,
                artist: cb.dataset.artist,
                url: cb.dataset.url || null,
            };
            if (!Selection.has(item)) Selection.toggle(item);
        });
    };
    if (clearBtn) clearBtn.onclick = () => Selection.clear();
    if (dlBtn) dlBtn.onclick = async () => {
        const items = Selection.list();
        if (!items.length) return;
        const spotify = items.filter(i => i.provider === 'spotify');
        const youtube = items.filter(i => i.provider === 'youtube');
        let anySuccess = false;

        if (spotify.length) {
            try {
                const r = await api('/api/download/bulk', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        items: spotify.map(i => ({ title: i.title, artist: i.artist })),
                        label: `${spotify.length} selected track${spotify.length !== 1 ? 's' : ''}`,
                    }),
                });
                toast(`Queued ${r.count} Spotify tracks.`);
                anySuccess = true;
            } catch (e) { toast(`Spotify error: ${e.message}`, 'error'); }
        }
        if (youtube.length) {
            try {
                const r = await api('/api/youtube/download-bulk', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        items: youtube.map(i => ({ url: i.url, title: i.title, artist: i.artist })),
                        label: `${youtube.length} selected video${youtube.length !== 1 ? 's' : ''}`,
                    }),
                });
                toast(`Queued ${r.count} YouTube videos.`);
                anySuccess = true;
            } catch (e) { toast(`YouTube error: ${e.message}`, 'error'); }
        }
        if (anySuccess) {
            Selection.clear();
            startPolling();
        }
    };
});

// ============================================================
// Search History
// ============================================================
const SearchHistory = {
    KEY: 'tunely_search_history',
    MAX: 10,
    add(q) {
        if (!q || q.length < 2) return;
        const list = this.list().filter(x => x.toLowerCase() !== q.toLowerCase());
        list.unshift(q);
        try { localStorage.setItem(this.KEY, JSON.stringify(list.slice(0, this.MAX))); }
        catch {}
    },
    list() {
        try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); }
        catch { return []; }
    },
    clear() {
        try { localStorage.removeItem(this.KEY); } catch {}
    },
};

// ============================================================
// Notifications
// ============================================================
async function requestNotificationPermission() {
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    try {
        const p = await Notification.requestPermission();
        return p === 'granted';
    } catch { return false; }
}

function notifyCompletion(job) {
    if (!currentSettings?.browser_notifications) return;
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const title = job.failed > 0 ? `⚠️ ${job.label}` : `✅ ${job.label}`;
    const body = job.failed > 0
        ? `${job.completed}/${job.total} completed · ${job.failed} failed`
        : `${job.total} track${job.total !== 1 ? 's' : ''} downloaded`;
    try {
        new Notification(title, { body, icon: '/static/favicon.svg', tag: 'tunely-' + job.id });
    } catch {}
}

// ============================================================
// Auth
// ============================================================
async function checkAuth() {
    const authContainer = document.getElementById('auth-container');
    const searchInput = document.getElementById('search');
    const libraryTab = document.querySelector('.tab[data-tab="library"]');

    try {
        const data = await api('/api/me');
        if (data.logged_in) {
            isLoggedIn = true;
            if (libraryTab) libraryTab.style.display = '';
            if (activeTab === 'spotify') {
                searchInput.disabled = false;
                searchInput.placeholder = "Search artists, songs, or paste a Spotify playlist URL… (press Enter)";
            }
            authContainer.innerHTML = `
                <div class="user-profile">
                    ${data.image ? `<img src="${data.image}" alt="">` : '<div class="img-placeholder" style="width:32px;height:32px;border-radius:50%"></div>'}
                    <span>${esc(data.name)}</span>
                    <a href="/logout" class="logout-link">Logout</a>
                </div>`;
        } else {
            isLoggedIn = false;
            if (libraryTab) libraryTab.style.display = 'none';
            if (activeTab === 'spotify') {
                searchInput.disabled = false;
                searchInput.placeholder = "Paste a Spotify playlist URL… or log in to search";
            }
            authContainer.innerHTML = `<a href="/login" class="btn-primary login-btn">Login with Spotify</a>`;
        }
    } catch (e) {
        authContainer.innerHTML = `<a href="/login" class="btn-primary login-btn">Login with Spotify</a>`;
    }
}

// ============================================================
// Settings
// ============================================================
async function loadSettings() {
    try { currentSettings = await api('/api/settings'); }
    catch {
        currentSettings = {
            format: 'mp3', quality: '320k', max_workers: 2,
            browser_notifications: true, auto_retry_failed: true,
        };
    }
    return currentSettings;
}

// ============================================================
// Tabs — Single search/URL bar in header; clean empty hero
// ============================================================
function renderHeroEmptyState(name) {
    const main = document.getElementById('main');
    const searchInput = document.getElementById('search');

    if (name === 'youtube') {
        main.innerHTML = `
            <div class="hero">
                <h1>YouTube Search</h1>
                <p>Search YouTube to download audio, or paste a video, playlist, or channel URL in the search bar above.</p>
                <div style="margin-top:20px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
                    <button class="btn-primary" id="hero-focus-search">Search or Paste URL</button>
                    <button class="btn-icon" data-sample="lofi hip hop radio">Try "lofi hip hop radio"</button>
                    <button class="btn-icon" data-sample="synthwave mix">Try "synthwave mix"</button>
                </div>
                <p style="font-size:13px;color:var(--muted);margin-top:14px">
                    Supports <code>youtu.be/…</code> links, watch/playlist URLs (<code>?list=…</code>), and channel URLs (<code>youtube.com/@handle</code>) — no login required.
                </p>
            </div>`;
    } else {
        main.innerHTML = `
            <div class="hero">
                <h1>Spotify Discovery</h1>
                <p>Search an artist or song, or paste a Spotify playlist URL in the search bar above.</p>
                <div style="margin-top:20px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
                    <button class="btn-primary" id="hero-focus-search">${isLoggedIn ? 'Search or Paste URL' : 'Paste Playlist URL'}</button>
                    ${isLoggedIn ? `
                        <button class="btn-icon" data-sample="Daft Punk">Try "Daft Punk"</button>
                        <button class="btn-icon" data-sample="Tame Impala">Try "Tame Impala"</button>
                    ` : ''}
                </div>
                <p style="font-size:13px;color:var(--muted);margin-top:14px">
                    Public playlists work without login. Log in to search catalogues and access private playlists.
                </p>
            </div>`;
    }

    document.getElementById('hero-focus-search')?.addEventListener('click', () => {
        if (searchInput.disabled && name === 'spotify') {
            toast('Log in to search Spotify, or paste a public playlist URL into the search bar.');
            return;
        }
        searchInput.focus();
        searchInput.select();
    });

    main.querySelectorAll('[data-sample]').forEach(btn => {
        btn.addEventListener('click', () => {
            const q = btn.dataset.sample;
            searchInput.disabled = false;
            searchInput.value = q;
            performSearch(q);
        });
    });
}

function setActiveTab(name) {
    document.querySelectorAll('.tab').forEach(t =>
        t.classList.toggle('active', t.dataset.tab === name)
    );
    activeTab = name;

    const searchWrap = document.querySelector('.search-wrap');
    const searchInput = document.getElementById('search');

    document.getElementById('suggestions').classList.remove('show');
    searchInput.value = '';

    if (name === 'library') {
        searchWrap.style.visibility = 'hidden';
        loadLibrary();
        return;
    }
    if (name === 'music') {
        searchWrap.style.visibility = 'hidden';
        loadMyMusic();
        return;
    }
    searchWrap.style.visibility = 'visible';

    if (name === 'youtube') {
        searchInput.disabled = false;
        searchInput.placeholder = "Search YouTube, or paste a video / playlist / channel URL… (press Enter)";
    } else {
        searchInput.disabled = false;
        searchInput.placeholder = isLoggedIn
            ? "Search artists, songs, or paste a Spotify playlist URL… (press Enter)"
            : "Paste a Spotify playlist URL… or log in to search";
    }

    renderHeroEmptyState(name);
}

document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => setActiveTab(tab.dataset.tab));
});

document.getElementById('history-btn').onclick = () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelector('.search-wrap').style.visibility = 'hidden';
    loadHistory();
};
document.getElementById('settings-btn').onclick = () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelector('.search-wrap').style.visibility = 'hidden';
    loadSettingsView();
};

// ============================================================
// Keyboard shortcuts
// ============================================================
document.addEventListener('keydown', (e) => {
    const inInput = ['INPUT', 'TEXTAREA'].includes(e.target.tagName);

    if (e.key === 'Escape') {
        if (inInput) e.target.blur();
        document.querySelectorAll('.modal-backdrop').forEach(m => m.style.display = 'none');
        document.getElementById('suggestions').classList.remove('show');
        return;
    }
    if (inInput) return;

    if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
        e.preventDefault();
        document.getElementById('search').focus();
        document.getElementById('search').select();
        return;
    }
    if (e.key === '?') {
        e.preventDefault();
        document.getElementById('shortcut-help').style.display = 'flex';
        return;
    }
    if (e.key === ' ' && Player.audio && Player.audio.src) {
        e.preventDefault();
        Player.toggle();
        return;
    }
    if (gPending) {
        gPending = false;
        clearTimeout(gTimer);
        const map = { s: 'spotify', y: 'youtube', l: 'library', m: 'music' };
        if (map[e.key]) { setActiveTab(map[e.key]); return; }
        if (e.key === 'h') { document.getElementById('history-btn').click(); return; }
        if (e.key === ',') { document.getElementById('settings-btn').click(); return; }
        return;
    }
    if (e.key === 'g') {
        gPending = true;
        gTimer = setTimeout(() => { gPending = false; }, 1000);
    }
});

document.querySelectorAll('.modal-close, [data-modal-close]').forEach(b => {
    b.onclick = () => b.closest('.modal-backdrop').style.display = 'none';
});
document.querySelectorAll('.modal-backdrop').forEach(bd => {
    bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.style.display = 'none';
    });
});

// ============================================================
// Search input
// ============================================================
const search = document.getElementById('search');
const suggestionsBox = document.getElementById('suggestions');
let debounceTimer;

search.addEventListener('focus', () => {
    const q = search.value.trim();
    if (q || activeTab === 'library' || activeTab === 'music') return;
    const history = SearchHistory.list();
    if (!history.length) return;

    suggestionsBox.innerHTML = `
        <div class="suggestions-separator" style="display:flex;justify-content:space-between;align-items:center">
            <span>Recent searches</span>
            <button id="clear-search-history" style="background:none;border:none;color:var(--muted);cursor:pointer;font-size:11px;font-weight:600">Clear</button>
        </div>
        ${history.map(h => `
            <div class="suggestion text-suggestion" data-query="${esc(h)}">
                <div class="sug-icon">🕒</div>
                <div class="sug-info"><div class="sug-name">${esc(h)}</div></div>
            </div>
        `).join('')}`;
    suggestionsBox.classList.add('show');

    const clr = document.getElementById('clear-search-history');
    if (clr) clr.onclick = (e) => {
        e.stopPropagation();
        SearchHistory.clear();
        suggestionsBox.classList.remove('show');
    };
    suggestionsBox.querySelectorAll('.text-suggestion').forEach(x => {
        x.onclick = () => {
            search.value = x.dataset.query;
            suggestionsBox.classList.remove('show');
            performSearch(x.dataset.query);
        };
    });
});

search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const q = search.value.trim();
    if (q.length < 2) { suggestionsBox.classList.remove('show'); return; }

    if (activeTab === 'youtube') {
        if (parseYouTubeVideoUrl(q) || parseYouTubePlaylistUrl(q) || parseYouTubeChannelUrl(q)) {
            suggestionsBox.classList.remove('show');
            return;
        }
        debounceTimer = setTimeout(async () => {
            try {
                const [videos, textSuggestions] = await Promise.all([
                    api(`/api/youtube/search?q=${encodeURIComponent(q)}&limit=6`).catch(() => []),
                    api(`/api/youtube/suggest?q=${encodeURIComponent(q)}`).catch(() => []),
                ]);
                const html = [];
                if (Array.isArray(videos) && videos.length) {
                    html.push(...videos.map(r => `
                        <div class="suggestion yt-suggestion"
                             data-url="${esc(r.url)}" data-title="${esc(r.title)}" data-channel="${esc(r.channel)}">
                            ${r.thumbnail ? `<img src="${r.thumbnail}" loading="lazy">` : '<div class="img-placeholder"></div>'}
                            <div class="sug-info">
                                <div class="sug-name">${esc(r.title)}</div>
                                <div class="sug-sub">${esc(r.channel)} • ${formatDuration(r.duration)}</div>
                            </div>
                        </div>`));
                }
                if (Array.isArray(textSuggestions) && textSuggestions.length) {
                    const filtered = textSuggestions.filter(s => s.toLowerCase() !== q.toLowerCase()).slice(0, 4);
                    if (filtered.length) {
                        if (html.length) html.push(`<div class="suggestions-separator">Related searches</div>`);
                        html.push(...filtered.map(s => `
                            <div class="suggestion text-suggestion" data-query="${esc(s)}">
                                <div class="sug-icon">🔍</div>
                                <div class="sug-info">
                                    <div class="sug-name">${esc(s)}</div>
                                    <div class="sug-sub">Search YouTube</div>
                                </div>
                            </div>`));
                    }
                }
                if (!html.length) { suggestionsBox.classList.remove('show'); return; }
                suggestionsBox.innerHTML = html.join('');
                suggestionsBox.classList.add('show');
            } catch (e) { console.error(e); }
        }, 300);
        return;
    }

    if (!isLoggedIn) return;
    debounceTimer = setTimeout(async () => {
        try {
            const results = await api(`/api/autocomplete?q=${encodeURIComponent(q)}`);
            if (!results.length) { suggestionsBox.classList.remove('show'); return; }
            suggestionsBox.innerHTML = results.map(r => `
                <div class="suggestion" data-type="${r.type}" data-id="${r.id}" data-name="${esc(r.name)}">
                    ${r.image ? `<img src="${r.image}" loading="lazy">` : '<div class="img-placeholder"></div>'}
                    <div class="sug-info">
                        <div class="sug-name">
                            ${esc(r.name)}
                            ${r.type === 'track' ? ` <span style="color:var(--muted);font-weight:400">— ${esc(r.artist)}</span>` : ''}
                        </div>
                        <div class="sug-sub">${esc(r.subtitle || '')}</div>
                    </div>
                </div>`).join('');
            suggestionsBox.classList.add('show');
        } catch (e) { console.error(e); }
    }, 250);
});

search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        suggestionsBox.classList.remove('show');
        const q = search.value.trim();
        if (!q) return;
        performSearch(q);
    }
});

suggestionsBox.addEventListener('click', (e) => {
    const item = e.target.closest('.suggestion');
    if (!item) return;
    suggestionsBox.classList.remove('show');
    if (item.classList.contains('text-suggestion')) {
        search.value = item.dataset.query;
        performSearch(item.dataset.query);
        return;
    }
    if (item.classList.contains('yt-suggestion')) {
        downloadYouTube(item.dataset.url, item.dataset.title, item.dataset.channel);
        return;
    }
    search.value = item.dataset.name;
    if (item.dataset.type === 'artist') loadArtist(item.dataset.id);
});

document.addEventListener('click', (e) => {
    if (!search.contains(e.target) && !suggestionsBox.contains(e.target))
        suggestionsBox.classList.remove('show');
});

// ============================================================
// Full search — video, channel & playlist URL detection
// ============================================================
async function performSearch(query) {
    lastSearchQuery = query;
    SearchHistory.add(query);
    const main = document.getElementById('main');

    if (activeTab === 'spotify') {
        const playlistId = parseSpotifyPlaylistUrl(query);
        if (playlistId) {
            loadPlaylist(playlistId, { fromSearch: true });
            return;
        }
    }
    if (activeTab === 'youtube') {
        const ytPlaylist = parseYouTubePlaylistUrl(query);
        if (ytPlaylist) {
            loadYouTubePlaylist(query);
            return;
        }
        const ytChannel = parseYouTubeChannelUrl(query);
        if (ytChannel) {
            loadYouTubeChannel(ytChannel.url, ytChannel.name);
            return;
        }
        const ytVideoId = parseYouTubeVideoUrl(query);
        if (ytVideoId) {
            renderYouTubeDirectVideo(ytVideoId, query);
            return;
        }
    }

    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Searching…</p></div>`;

    if (activeTab === 'youtube') {
        try {
            const data = await api(`/api/youtube/search-full?q=${encodeURIComponent(query)}&limit=20`);
            renderYouTubeResults(query, data);
        } catch (e) {
            main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
        }
        return;
    }
    if (!isLoggedIn) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Please log in to search Spotify, or paste a playlist URL.</p></div>`;
        return;
    }
    try {
        const data = await api(`/api/search?q=${encodeURIComponent(query)}`);
        renderSearchResults(query, data);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderYouTubeDirectVideo(videoId, originalInput) {
    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const main = document.getElementById('main');
    const video = {
        id: videoId,
        title: `YouTube Video (${videoId})`,
        channel: 'YouTube',
        url: canonicalUrl,
        thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        duration: null,
    };

    main.innerHTML = `
        <div class="search-header">
            <h1>Direct YouTube Link</h1>
            <p>${esc(originalInput)}</p>
        </div>
        <div class="section">
            <div class="grid">
                ${renderChannelVideoCard(video)}
            </div>
        </div>`;

    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel);
        };
    });

    Selection.render();
}

// ============================================================
// Spotify search results
// ============================================================
function renderSearchResults(originalQuery, data) {
    const { artists, tracks, query: searchedQuery, corrected } = data;
    const main = document.getElementById('main');

    let banner = '';
    if (corrected && searchedQuery && searchedQuery.toLowerCase() !== originalQuery.toLowerCase()) {
        banner = `
            <div class="correction-banner">
                No results for "<b>${esc(originalQuery)}</b>".
                Showing results for "<b>${esc(searchedQuery)}</b>".
                <button class="btn-icon" id="search-original-btn" style="margin-left:12px">Search original anyway</button>
            </div>`;
    }

    let html = `
        <div class="search-header">
            <h1>Results for "${esc(searchedQuery || originalQuery)}"</h1>
            <p>${artists.length} artist${artists.length !== 1 ? 's' : ''} • ${tracks.length} song${tracks.length !== 1 ? 's' : ''}</p>
        </div>
        ${banner}`;

    if (artists.length) {
        html += `
            <div class="section">
                <h2 class="section-title">🎤 Artists</h2>
                <div class="grid">
                    ${artists.map(a => `
                        <div class="card artist-card" data-artist-id="${a.id}">
                            ${a.image ? `<img src="${a.image}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                            <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
                            <div class="sub">${a.followers.toLocaleString()} followers</div>
                        </div>`).join('')}
                </div>
            </div>`;
    }
    if (tracks.length) {
        html += `
            <div class="section">
                <h2 class="section-title">🎵 Songs</h2>
                <div class="grid">${tracks.map(t => renderSearchTrackCard(t)).join('')}</div>
            </div>`;
    }
    if (!artists.length && !tracks.length) {
        html += `<div class="section"><p style="color:var(--muted)">No results found for "${esc(originalQuery)}".</p></div>`;
    }

    main.innerHTML = html;

    const origBtn = document.getElementById('search-original-btn');
    if (origBtn) {
        origBtn.onclick = () => {
            main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Searching original…</p></div>`;
            api(`/api/search?q=${encodeURIComponent(originalQuery)}`)
                .then(d => { d.corrected = false; renderSearchResults(originalQuery, d); })
                .catch(e => {
                    main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
                });
        };
    }

    main.querySelectorAll('.artist-card').forEach(card => {
        card.addEventListener('click', () => loadArtist(card.dataset.artistId));
    });
    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
        };
    });

    Selection.render();
}

function renderSearchTrackCard(t) {
    const item = { provider: 'spotify', title: t.name, artist: t.artist_names, url: null };
    const playIdentifier = `${t.artist_names} ${t.name}`;
    return `
        <div class="card">
            ${trackCheckboxHTML(item)}
            ${t.cover ? `<img src="${t.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(t.name)}">${esc(t.name)}</h3>
            <div class="sub" title="${esc(t.artist_names)}">${esc(t.artist_names)} • ${formatMs(t.duration_ms)}</div>
            <div class="card-actions">
                <button class="btn-icon dl-track"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(t.artist_names)}">⬇</button>
                <button class="btn-icon play-track"
                        data-provider="spotify"
                        data-identifier="${esc(playIdentifier)}"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(t.artist_names)}">▶</button>
                ${t.preview_url
                    ? `<button class="btn-icon preview-track"
                               data-url="${t.preview_url}"
                               data-title="${esc(t.name)}"
                               data-artist="${esc(t.artist_names)}"
                               title="30s preview">🎧</button>`
                    : ''}
            </div>
        </div>`;
}

// ============================================================
// YouTube results
// ============================================================
function renderYouTubeResults(originalQuery, data) {
    const { channels, videos, query: searchedQuery, corrected } = data;
    const main = document.getElementById('main');

    let banner = '';
    if (corrected && searchedQuery && searchedQuery.toLowerCase() !== originalQuery.toLowerCase()) {
        banner = `
            <div class="correction-banner">
                No results for "<b>${esc(originalQuery)}</b>".
                Showing results for "<b>${esc(searchedQuery)}</b>".
                <button class="btn-icon" id="yt-orig-btn" style="margin-left:12px">Search original anyway</button>
            </div>`;
    }

    let html = `
        <div class="search-header">
            <h1>YouTube results for "${esc(searchedQuery || originalQuery)}"</h1>
            <p>${channels.length} channel${channels.length !== 1 ? 's' : ''} • ${videos.length} video${videos.length !== 1 ? 's' : ''}</p>
        </div>
        ${banner}`;

    if (channels.length) {
        html += `
            <div class="section">
                <h2 class="section-title">📺 Channels</h2>
                <div class="grid">
                    ${channels.map(c => `
                        <div class="card channel-card" data-channel-url="${esc(c.url || '')}" data-channel-name="${esc(c.name)}">
                            ${c.thumbnail ? `<img src="${c.thumbnail}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                            <h3 title="${esc(c.name)}">${esc(c.name)}</h3>
                            <div class="sub">${c.video_count} video${c.video_count !== 1 ? 's' : ''}</div>
                        </div>`).join('')}
                </div>
            </div>`;
    }
    if (videos.length) {
        html += `
            <div class="section">
                <h2 class="section-title">🎬 Videos</h2>
                <div class="grid">${videos.map(v => renderChannelVideoCard(v)).join('')}</div>
            </div>`;
    }
    if (!channels.length && !videos.length) {
        html += `<div class="section"><p style="color:var(--muted)">No results found for "${esc(originalQuery)}".</p><div id="yt-empty-suggestions"></div></div>`;
    }

    main.innerHTML = html;

    const origBtn = document.getElementById('yt-orig-btn');
    if (origBtn) {
        origBtn.onclick = () => {
            main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Searching original…</p></div>`;
            api(`/api/youtube/search-full?q=${encodeURIComponent(originalQuery)}&limit=20`)
                .then(d => { d.corrected = false; renderYouTubeResults(originalQuery, d); })
                .catch(e => {
                    main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
                });
        };
    }

    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel); };
    });
    main.querySelectorAll('.channel-card').forEach(card => {
        card.onclick = () => loadYouTubeChannel(card.dataset.channelUrl, card.dataset.channelName);
    });

    if (!channels.length && !videos.length) {
        fetch(`/api/youtube/suggest?q=${encodeURIComponent(originalQuery)}`)
            .then(r => r.json())
            .then(list => {
                if (!Array.isArray(list) || !list.length) return;
                const box = document.getElementById('yt-empty-suggestions');
                if (!box) return;
                box.innerHTML = `<h3 style="margin:16px 0 12px">Try one of these instead:</h3>` +
                    list.map(s => `
                        <div class="suggestion text-suggestion" data-query="${esc(s)}" style="margin-bottom:8px">
                            <div class="sug-icon">🔍</div>
                            <div class="sug-info">
                                <div class="sug-name">${esc(s)}</div>
                                <div class="sug-sub">Search YouTube</div>
                            </div>
                        </div>`).join('');
                box.querySelectorAll('.text-suggestion').forEach(elx => {
                    elx.onclick = () => {
                        search.value = elx.dataset.query;
                        performSearch(elx.dataset.query);
                    };
                });
            })
            .catch(() => {});
    }

    Selection.render();
}

async function loadYouTubeChannel(channelUrl, channelName, offset = 0, append = false) {
    const main = document.getElementById('main');
    if (!append) main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading ${esc(channelName || 'channel')}…</p></div>`;
    try {
        const data = await api(`/api/youtube/channel?url=${encodeURIComponent(channelUrl)}&offset=${offset}&limit=30`);
        if (append) renderMoreChannelVideos(data, channelUrl, channelName);
        else renderYouTubeChannel(data, channelUrl, channelName);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderYouTubeChannel(data, channelUrl, channelName) {
    const { channel, videos, has_more } = data;
    const main = document.getElementById('main');

    const backBtn = lastSearchQuery ? `<button class="btn-icon" id="channel-back-btn">← Back to results</button>` : '';
    const subsLine = channel.followers != null
        ? `${formatCount(channel.followers)} subscribers`
        : 'YouTube channel';

    main.innerHTML = `
        <div class="channel-page">
            ${backBtn}
            <div class="artist-header">
                ${channel.avatar ? `<img src="${channel.avatar}" class="channel-avatar" alt="">` : '<div class="img-placeholder channel-avatar"></div>'}
                <div class="artist-meta">
                    <h1>${esc(channel.name || channelName || 'Channel')}</h1>
                    <p>${esc(subsLine)}</p>
                    ${channel.description ? `<p class="channel-description">${esc(channel.description.slice(0, 200))}${channel.description.length > 200 ? '…' : ''}</p>` : ''}
                    <div class="artist-actions">
                        <button class="btn-primary" id="dl-channel-top">⬇ Download Top 20</button>
                        <a href="${esc(channelUrl)}" target="_blank" rel="noopener noreferrer"
                           class="btn-icon" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px">↗ Open on YouTube</a>
                    </div>
                </div>
            </div>
            <div class="section">
                <h2 class="section-title">🎬 Videos</h2>
                <div class="grid" id="channel-videos-grid">${videos.map(v => renderChannelVideoCard(v)).join('')}</div>
                <div id="channel-load-more-wrap" style="text-align:center;margin-top:32px">
                    ${has_more
                        ? `<button class="btn-primary" id="channel-load-more">Load more videos</button>`
                        : videos.length
                            ? `<p style="color:var(--muted);font-size:13px">End of recent uploads</p>`
                            : `<p style="color:var(--muted)">This channel has no public videos.</p>`}
                </div>
            </div>
        </div>`;

    const backBtnEl = document.getElementById('channel-back-btn');
    if (backBtnEl) backBtnEl.onclick = () => { if (lastSearchQuery) performSearch(lastSearchQuery); };

    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel); };
    });
    const dlTop = document.getElementById('dl-channel-top');
    if (dlTop) dlTop.onclick = () => {
        const top = videos.slice(0, 20);
        if (!confirmLargeBulkDownload(top.length, channel.name || channelName || 'Channel')) return;
        downloadYouTubeBulk(top, channel.name);
    };
    const lmBtn = document.getElementById('channel-load-more');
    if (lmBtn) {
        lmBtn.onclick = () => {
            lmBtn.disabled = true;
            lmBtn.innerHTML = '<span class="spinner"></span> Loading…';
            loadYouTubeChannel(channelUrl, channel.name, videos.length, true);
        };
    }

    Selection.render();
}

function renderChannelVideoCard(v) {
    const item = { provider: 'youtube', title: v.title, artist: v.channel || '', url: v.url || '' };
    return `
        <div class="card video-card">
            ${trackCheckboxHTML(item)}
            ${v.thumbnail ? `<img src="${v.thumbnail}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(v.title)}">${esc(v.title)}</h3>
            <div class="sub">${esc(v.channel || '')}${v.channel ? ' • ' : ''}${formatDuration(v.duration)}</div>
            <div class="card-actions">
                <button class="btn-icon play-track"
                        data-provider="youtube"
                        data-identifier="${esc(v.id || '')}"
                        data-title="${esc(v.title || '')}"
                        data-artist="${esc(v.channel || '')}">▶ Play</button>
                <button class="btn-icon yt-dl"
                        data-url="${esc(v.url || '')}"
                        data-title="${esc(v.title || '')}"
                        data-channel="${esc(v.channel || '')}">⬇</button>
            </div>
        </div>`;
}

function renderMoreChannelVideos(data, channelUrl, channelName) {
    const { videos, has_more } = data;
    const grid = document.getElementById('channel-videos-grid');
    const wrap = document.getElementById('channel-load-more-wrap');
    if (!grid || !wrap) return;

    const temp = document.createElement('div');
    temp.innerHTML = videos.map(v => renderChannelVideoCard(v)).join('');
    while (temp.firstChild) grid.appendChild(temp.firstChild);

    grid.querySelectorAll('.yt-dl').forEach(btn => {
        if (btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.onclick = (ev) => { ev.stopPropagation(); downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel); };
    });

    const totalNow = grid.children.length;
    wrap.innerHTML = has_more
        ? `<button class="btn-primary" id="channel-load-more">Load more videos</button>`
        : `<p style="color:var(--muted);font-size:13px">End of recent uploads (${totalNow} shown)</p>`;
    const lmBtn = document.getElementById('channel-load-more');
    if (lmBtn) {
        lmBtn.onclick = () => {
            lmBtn.disabled = true;
            lmBtn.innerHTML = '<span class="spinner"></span> Loading…';
            loadYouTubeChannel(channelUrl, channelName, totalNow, true);
        };
    }

    Selection.render();
}

// ============================================================
// YouTube playlist
// ============================================================
async function loadYouTubePlaylist(url) {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading playlist…</p></div>`;
    try {
        const data = await api(`/api/youtube/playlist?url=${encodeURIComponent(url)}`);
        renderYouTubePlaylist(data, url);
    } catch (e) {
        main.innerHTML = `
            <div class="hero">
                <p style="color:var(--danger)">Error: ${esc(e.message)}</p>
                <p style="color:var(--muted);margin-top:16px;font-size:13px">
                    Make sure it's a public playlist and the URL contains <code>?list=…</code>
                </p>
            </div>`;
    }
}

function renderYouTubePlaylist(data, url) {
    const { playlist = {}, videos = [] } = data;
    const main = document.getElementById('main');
    const totalSec = videos.reduce((s, v) => s + (v.duration || 0), 0);
    const showQuick = videos.length > 20;
    const plTitle = playlist.title || 'YouTube Playlist';

    main.innerHTML = `
        <div class="channel-page">
            <div class="artist-header">
                ${playlist.thumbnail
                    ? `<img src="${esc(playlist.thumbnail)}"
                            style="border-radius:12px;width:280px;aspect-ratio:16/9;object-fit:cover" alt="">`
                    : '<div class="img-placeholder" style="width:280px;aspect-ratio:16/9;border-radius:12px"></div>'}
                <div class="artist-meta">
                    <h1>${esc(plTitle)}</h1>
                    <p>${videos.length} video${videos.length !== 1 ? 's' : ''}${playlist.uploader ? ' • ' + esc(playlist.uploader) : ''}${totalSec ? ' • ' + formatDuration(totalSec) : ''}</p>
                    ${playlist.description
                        ? `<p class="channel-description">${esc(playlist.description.slice(0, 200))}${playlist.description.length > 200 ? '…' : ''}</p>` : ''}
                    <div class="artist-actions">
                        <button class="btn-primary" id="dl-yt-playlist-all">
                            ⬇ Download All (${videos.length})
                        </button>
                        ${showQuick ? `
                            <button class="btn-icon" id="dl-yt-first-20">First 20</button>
                            <button class="btn-icon" id="dl-yt-first-50">First 50</button>
                        ` : ''}
                        <a href="${esc(url)}" target="_blank" rel="noopener noreferrer"
                           class="btn-icon" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px">
                            ↗ Open on YouTube
                        </a>
                    </div>
                </div>
            </div>
            <div class="section">
                <h2 class="section-title">🎬 Videos</h2>
                <div class="grid">${videos.map(v => renderChannelVideoCard(v)).join('')}</div>
            </div>
        </div>`;

    document.getElementById('dl-yt-playlist-all').onclick = () => {
        if (!confirmLargeBulkDownload(videos.length, plTitle)) return;
        downloadYouTubeBulk(videos, plTitle);
    };
    if (showQuick) {
        document.getElementById('dl-yt-first-20').onclick = () =>
            downloadYouTubeBulk(videos.slice(0, 20), `${plTitle} (first 20)`);
        document.getElementById('dl-yt-first-50').onclick = () =>
            downloadYouTubeBulk(videos.slice(0, 50), `${plTitle} (first 50)`);
    }

    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel);
        };
    });

    Selection.render();
}

// ============================================================
// Artist
// ============================================================
async function loadArtist(artistId) {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div></div>`;
    try {
        const [data, related] = await Promise.all([
            api(`/api/artist/${artistId}`),
            api(`/api/artist/${artistId}/related`).catch(() => []),
        ]);
        renderArtist(data, related);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderArtist(data, related) {
    const { artist, top_tracks, albums, albums_has_more } = data;
    const main = document.getElementById('main');

    main.innerHTML = `
        <div class="artist-header">
            ${artist.image ? `<img src="${artist.image}" alt="${esc(artist.name)}">` : '<div class="img-placeholder" style="width:180px;height:180px;border-radius:50%"></div>'}
            <div class="artist-meta">
                <h1>${esc(artist.name)}</h1>
                <p>${artist.followers.toLocaleString()} followers${artist.genres.length ? ' • ' + artist.genres.slice(0, 2).join(', ') : ''}</p>
                <div class="artist-actions">
                    <button class="btn-primary" id="dl-artist-top">⬇ Download Top 20</button>
                    <button class="btn-icon" id="dl-artist-50">Top 50</button>
                    <button class="btn-icon" id="dl-artist-100">Top 100</button>
                </div>
            </div>
        </div>
        <div class="section">
            <h2 class="section-title">🔥 Top ${top_tracks.length} Tracks</h2>
            <div class="grid">${top_tracks.map(t => renderTrackCard(t, artist.name)).join('')}</div>
        </div>
        <div class="section">
            <h2 class="section-title">💿 Albums & Singles</h2>
            <div class="grid" id="artist-albums-grid">${albums.map(a => renderAlbumCard(a)).join('')}</div>
            <div id="artist-albums-more" style="text-align:center;margin-top:24px">
                ${albums_has_more
                    ? `<button class="btn-primary" id="artist-more-albums" data-artist-id="${artist.id}" data-offset="${albums.length}">Load more albums</button>`
                    : ''}
            </div>
        </div>
        ${related && related.length ? `
            <div class="section">
                <h2 class="section-title">🔗 Related Artists</h2>
                <div class="grid">
                    ${related.map(a => `
                        <div class="card artist-card" data-artist-id="${a.id}">
                            ${a.image ? `<img src="${a.image}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                            <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
                            <div class="sub">${a.followers.toLocaleString()} followers</div>
                        </div>`).join('')}
                </div>
            </div>` : ''}
    `;

    document.getElementById('dl-artist-top').onclick = () => downloadArtist(artist.id, 20);
    document.getElementById('dl-artist-50').onclick = () => downloadArtist(artist.id, 50);
    document.getElementById('dl-artist-100').onclick = () => downloadArtist(artist.id, 100);

    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
        };
    });
    main.querySelectorAll('.card[data-album-id]').forEach(card => {
        card.addEventListener('click', (ev) => {
            if (ev.target.closest('.dl-album') || ev.target.closest('.track-select')) return;
            loadAlbum(card.dataset.albumId);
        });
    });
    main.querySelectorAll('.dl-album').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadAlbum(btn.dataset.id); };
    });
    main.querySelectorAll('.artist-card').forEach(card => {
        card.addEventListener('click', () => loadArtist(card.dataset.artistId));
    });

    const moreBtn = document.getElementById('artist-more-albums');
    if (moreBtn) {
        moreBtn.onclick = async () => {
            moreBtn.disabled = true;
            moreBtn.innerHTML = '<span class="spinner"></span> Loading…';
            try {
                const moreData = await api(`/api/artist/${artist.id}/albums?offset=${moreBtn.dataset.offset}&limit=20`);
                const grid = document.getElementById('artist-albums-grid');
                const temp = document.createElement('div');
                temp.innerHTML = moreData.albums.map(a => renderAlbumCard(a)).join('');
                while (temp.firstChild) grid.appendChild(temp.firstChild);

                grid.querySelectorAll('.card[data-album-id]').forEach(card => {
                    if (card.dataset.wired) return;
                    card.dataset.wired = '1';
                    card.addEventListener('click', (ev) => {
                        if (ev.target.closest('.dl-album')) return;
                        loadAlbum(card.dataset.albumId);
                    });
                });
                grid.querySelectorAll('.dl-album').forEach(btn => {
                    if (btn.dataset.wired) return;
                    btn.dataset.wired = '1';
                    btn.onclick = (ev) => { ev.stopPropagation(); downloadAlbum(btn.dataset.id); };
                });

                const wrap = document.getElementById('artist-albums-more');
                const newOffset = parseInt(moreBtn.dataset.offset) + moreData.albums.length;
                wrap.innerHTML = moreData.has_more
                    ? `<button class="btn-primary" id="artist-more-albums" data-artist-id="${artist.id}" data-offset="${newOffset}">Load more albums</button>`
                    : `<p style="color:var(--muted);font-size:13px">All ${newOffset} releases shown</p>`;
                const newMore = document.getElementById('artist-more-albums');
                if (newMore) newMore.onclick = moreBtn.onclick;
            } catch (e) {
                toast(`Error: ${e.message}`, 'error');
                moreBtn.disabled = false;
                moreBtn.innerHTML = 'Load more albums';
            }
        };
    }

    Selection.render();
}

function renderAlbumCard(a) {
    return `
        <div class="card" data-album-id="${a.id}">
            ${a.cover ? `<img src="${a.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3>${esc(a.name)}</h3>
            <div class="sub">${a.release_date.slice(0, 4)} • ${a.total_tracks} tracks</div>
            <div class="card-actions">
                <button class="btn-icon dl-album" data-id="${a.id}">⬇ Album</button>
            </div>
        </div>`;
}

function renderTrackCard(t, artistName) {
    const item = { provider: 'spotify', title: t.name, artist: artistName, url: null };
    const playIdentifier = `${artistName} ${t.name}`;
    return `
        <div class="card">
            ${trackCheckboxHTML(item)}
            ${t.cover ? `<img src="${t.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(t.name)}">${esc(t.name)}</h3>
            <div class="sub">${esc(t.album)} • ${formatMs(t.duration_ms)}</div>
            <div class="card-actions">
                <button class="btn-icon dl-track"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(artistName)}">⬇</button>
                <button class="btn-icon play-track"
                        data-provider="spotify"
                        data-identifier="${esc(playIdentifier)}"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(artistName)}">▶</button>
                ${t.preview_url
                    ? `<button class="btn-icon preview-track"
                               data-url="${t.preview_url}"
                               data-title="${esc(t.name)}"
                               data-artist="${esc(artistName)}"
                               title="30s preview">🎧</button>`
                    : ''}
            </div>
        </div>`;
}

// ============================================================
// Album
// ============================================================
async function loadAlbum(albumId) {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div></div>`;
    try {
        const data = await api(`/api/album/${albumId}`);
        renderAlbum(data, albumId);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderAlbum(data, albumId) {
    const { album, tracks, tracks_has_more } = data;
    const main = document.getElementById('main');

    main.innerHTML = `
        <div class="artist-header">
            ${album.cover ? `<img src="${album.cover}" style="border-radius:12px" alt="">` : '<div class="img-placeholder" style="width:180px;height:180px"></div>'}
            <div class="artist-meta">
                <h1>${esc(album.name)}</h1>
                <p>${esc(album.artist)} • ${album.release_date} • ${album.total_tracks} tracks</p>
                <div class="artist-actions">
                    <button class="btn-primary" id="dl-album-full">⬇ Download Full Album</button>
                </div>
            </div>
        </div>
        <div class="section">
            <h2 class="section-title">Tracks</h2>
            <div class="grid" id="album-tracks-grid">${tracks.map(t => renderAlbumTrackCard(t)).join('')}</div>
            <div id="album-tracks-more" style="text-align:center;margin-top:24px">
                ${tracks_has_more
                    ? `<button class="btn-primary" id="album-more-tracks" data-album-id="${albumId}" data-offset="${tracks.length}">Load more tracks</button>`
                    : ''}
            </div>
        </div>`;

    document.getElementById('dl-album-full').onclick = () => downloadAlbum(albumId);

    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = () => downloadTrack(btn.dataset.title, btn.dataset.artist);
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = () => Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
    });

    const moreBtn = document.getElementById('album-more-tracks');
    if (moreBtn) {
        moreBtn.onclick = async () => {
            moreBtn.disabled = true;
            moreBtn.innerHTML = '<span class="spinner"></span> Loading…';
            try {
                const more = await api(`/api/album/${albumId}/tracks?offset=${moreBtn.dataset.offset}&limit=50`);
                const grid = document.getElementById('album-tracks-grid');
                const temp = document.createElement('div');
                temp.innerHTML = more.tracks.map(t => renderAlbumTrackCard(t)).join('');
                while (temp.firstChild) grid.appendChild(temp.firstChild);

                grid.querySelectorAll('.dl-track').forEach(btn => {
                    if (btn.dataset.wired) return;
                    btn.dataset.wired = '1';
                    btn.onclick = () => downloadTrack(btn.dataset.title, btn.dataset.artist);
                });
                grid.querySelectorAll('.preview-track').forEach(btn => {
                    if (btn.dataset.wired) return;
                    btn.dataset.wired = '1';
                    btn.onclick = () => Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
                });

                const wrap = document.getElementById('album-tracks-more');
                const newOffset = parseInt(moreBtn.dataset.offset) + more.tracks.length;
                wrap.innerHTML = more.has_more
                    ? `<button class="btn-primary" id="album-more-tracks" data-album-id="${albumId}" data-offset="${newOffset}">Load more tracks</button>`
                    : `<p style="color:var(--muted);font-size:13px">All ${newOffset} tracks shown</p>`;
                const newMore = document.getElementById('album-more-tracks');
                if (newMore) newMore.onclick = moreBtn.onclick;
            } catch (e) {
                toast(`Error: ${e.message}`, 'error');
                moreBtn.disabled = false;
                moreBtn.innerHTML = 'Load more tracks';
            }
        };
    }

    Selection.render();
}

function renderAlbumTrackCard(t) {
    const item = { provider: 'spotify', title: t.name, artist: t.artists, url: null };
    const playIdentifier = `${t.artists} ${t.name}`;
    return `
        <div class="card">
            ${trackCheckboxHTML(item)}
            <h3>${t.track_number}. ${esc(t.name)}</h3>
            <div class="sub">${formatMs(t.duration_ms)}</div>
            <div class="card-actions">
                <button class="btn-icon dl-track"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(t.artists)}">⬇</button>
                <button class="btn-icon play-track"
                        data-provider="spotify"
                        data-identifier="${esc(playIdentifier)}"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(t.artists)}">▶</button>
                ${t.preview_url
                    ? `<button class="btn-icon preview-track"
                               data-url="${t.preview_url}"
                               data-title="${esc(t.name)}"
                               data-artist="${esc(t.artists)}"
                               title="30s preview">🎧</button>`
                    : ''}
            </div>
        </div>`;
}

// ============================================================
// Library
// ============================================================
async function loadLibrary() {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading your library…</p></div>`;
    if (!isLoggedIn) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Please log in to view your library.</p></div>`;
        return;
    }
    try {
        const [playlists, topArtists, recent] = await Promise.all([
            api('/api/user/playlists').catch(() => []),
            api('/api/user/top/artists?time_range=medium_term').catch(() => []),
            api('/api/user/recent').catch(() => []),
        ]);
        libraryCache = { playlists, topArtists, recent, topRange: 'medium_term' };
        renderLibrary();
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderLibrary() {
    const { playlists, topArtists, recent, topRange } = libraryCache;
    const main = document.getElementById('main');

    main.innerHTML = `
        <div class="search-header">
            <h1>Your Library</h1>
            <p>${playlists.length} playlists • ${topArtists.length} top artists • ${recent.length} recently played</p>
        </div>
        <div class="section">
            <h2 class="section-title">❤️ Liked Songs</h2>
            <div class="grid">
                <div class="card liked-songs-card" id="liked-songs-card">
                    <div class="img-placeholder" style="background:linear-gradient(135deg,#4f0fb8,#e2215a);display:flex;align-items:center;justify-content:center;font-size:56px">❤️</div>
                    <h3>Liked Songs</h3>
                    <div class="sub">Open to browse</div>
                </div>
            </div>
        </div>
        <div class="section">
            <h2 class="section-title">📁 Your Playlists</h2>
            ${playlists.length ? `
                <div class="grid">
                    ${playlists.map(p => `
                        <div class="card playlist-card" data-playlist-id="${p.id}">
                            ${p.image ? `<img src="${p.image}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                            <h3 title="${esc(p.name)}">${esc(p.name)}</h3>
                            <div class="sub">${p.track_count} tracks</div>
                        </div>`).join('')}
                </div>` : `<p style="color:var(--muted)">No playlists found.</p>`}
        </div>
        <div class="section">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;flex-wrap:wrap;gap:12px">
                <h2 class="section-title" style="margin:0">🏆 Your Top Artists</h2>
                <div class="time-range-buttons">
                    <button class="btn-icon ${topRange === 'short_term' ? 'active' : ''}" data-range="short_term">4 weeks</button>
                    <button class="btn-icon ${topRange === 'medium_term' ? 'active' : ''}" data-range="medium_term">6 months</button>
                    <button class="btn-icon ${topRange === 'long_term' ? 'active' : ''}" data-range="long_term">All time</button>
                </div>
            </div>
            <div class="grid" id="top-artists-grid">
                ${topArtists.map(a => `
                    <div class="card artist-card" data-artist-id="${a.id}">
                        ${a.image ? `<img src="${a.image}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                        <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
                        <div class="sub">${a.followers.toLocaleString()} followers</div>
                    </div>`).join('')}
            </div>
        </div>
        <div class="section">
            <h2 class="section-title">🕒 Recently Played</h2>
            <div class="grid">${recent.map(t => renderSearchTrackCard(t)).join('')}</div>
        </div>`;

    document.getElementById('liked-songs-card').onclick = () => loadLikedSongs();
    main.querySelectorAll('.playlist-card').forEach(card => {
        card.onclick = () => loadPlaylist(card.dataset.playlistId);
    });
    main.querySelectorAll('.artist-card').forEach(card => {
        card.onclick = () => loadArtist(card.dataset.artistId);
    });
    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.time-range-buttons .btn-icon').forEach(btn => {
        btn.onclick = async () => {
            const range = btn.dataset.range;
            btn.parentElement.querySelectorAll('.btn-icon').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            try {
                const newArtists = await api(`/api/user/top/artists?time_range=${range}`);
                libraryCache.topArtists = newArtists;
                libraryCache.topRange = range;
                const grid = document.getElementById('top-artists-grid');
                grid.innerHTML = newArtists.map(a => `
                    <div class="card artist-card" data-artist-id="${a.id}">
                        ${a.image ? `<img src="${a.image}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                        <h3 title="${esc(a.name)}">${esc(a.name)}</h3>
                        <div class="sub">${a.followers.toLocaleString()} followers</div>
                    </div>`).join('');
                grid.querySelectorAll('.artist-card').forEach(card => {
                    card.onclick = () => loadArtist(card.dataset.artistId);
                });
            } catch (e) { toast(`Error: ${e.message}`, 'error'); }
        };
    });

    Selection.render();
}

// ============================================================
// Spotify playlist
// ============================================================
async function loadPlaylist(playlistId, options = {}) {
    const { fromSearch = false } = options;
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading playlist…</p></div>`;
    try {
        const data = await api(`/api/playlist/${playlistId}`);
        const { playlist, tracks } = data;

        const totalMs = tracks.reduce((s, t) => s + (t.duration_ms || 0), 0);
        const totalSec = Math.floor(totalMs / 1000);
        const showQuick = tracks.length > 20;

        main.innerHTML = `
            <button class="btn-icon" id="playlist-back" style="margin:20px 32px 0">
                ${fromSearch ? '← Back' : '← Back to library'}
            </button>
            <div class="artist-header">
                ${playlist.cover
                    ? `<img src="${playlist.cover}" style="border-radius:12px" alt="">`
                    : '<div class="img-placeholder" style="width:180px;height:180px"></div>'}
                <div class="artist-meta">
                    <h1>${esc(playlist.name)}</h1>
                    <p>${esc(playlist.owner)} • ${playlist.total_tracks} track${playlist.total_tracks !== 1 ? 's' : ''}${totalSec ? ' • ' + formatDuration(totalSec) : ''}</p>
                    ${playlist.description
                        ? `<p class="channel-description">${esc(playlist.description.slice(0, 200))}${playlist.description.length > 200 ? '…' : ''}</p>` : ''}
                    <div class="artist-actions">
                        <button class="btn-primary" id="dl-playlist-all">
                            ⬇ Download All (${tracks.length})
                        </button>
                        ${showQuick ? `
                            <button class="btn-icon" id="dl-playlist-first-20">First 20</button>
                            <button class="btn-icon" id="dl-playlist-first-50">First 50</button>
                        ` : ''}
                        ${playlist.url ? `
                            <a href="${esc(playlist.url)}" target="_blank" rel="noopener noreferrer"
                               class="btn-icon" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px">
                                ↗ Open on Spotify
                            </a>` : ''}
                    </div>
                </div>
            </div>
            <div class="section">
                <h2 class="section-title">Tracks</h2>
                <div class="grid">${tracks.map(t => renderSearchTrackCard(t)).join('')}</div>
            </div>`;

        document.getElementById('playlist-back').onclick = () => {
            if (fromSearch) setActiveTab('spotify');
            else loadLibrary();
        };
        document.getElementById('dl-playlist-all').onclick = () => {
            const items = tracks.map(t => ({ title: t.name, artist: t.artist_names }));
            if (!confirmLargeBulkDownload(items.length, playlist.name)) return;
            downloadBulk(items, `${playlist.name} (${items.length})`);
        };
        if (showQuick) {
            document.getElementById('dl-playlist-first-20').onclick = () => {
                const items = tracks.slice(0, 20).map(t => ({ title: t.name, artist: t.artist_names }));
                downloadBulk(items, `${playlist.name} (first 20)`);
            };
            document.getElementById('dl-playlist-first-50').onclick = () => {
                const items = tracks.slice(0, 50).map(t => ({ title: t.name, artist: t.artist_names }));
                downloadBulk(items, `${playlist.name} (first 50)`);
            };
        }
        main.querySelectorAll('.dl-track').forEach(btn => {
            btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
        });
        main.querySelectorAll('.preview-track').forEach(btn => {
            btn.onclick = (ev) => { ev.stopPropagation(); Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist); };
        });

        Selection.render();
    } catch (e) {
        const msg = e.message || 'Unknown error';
        const lower = msg.toLowerCase();
        const isNotFound = lower.includes('not found') || lower.includes('404') || lower.includes('private');
        main.innerHTML = `
            <div class="hero">
                <p style="color:var(--danger)">Error: ${esc(msg)}</p>
                ${isNotFound
                    ? `<p style="color:var(--muted);margin-top:12px">If it's a private playlist, log in to Spotify first. Public playlists work without login.</p>`
                    : ''}
                <button class="btn-primary" style="margin-top:20px" onclick="setActiveTab('spotify')">← Back to Spotify</button>
            </div>`;
    }
}

async function loadLikedSongs() {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading Liked Songs…</p></div>`;
    try {
        const data = await api('/api/user/liked');
        const { tracks, total } = data;

        main.innerHTML = `
            <button class="btn-icon" id="liked-back" style="margin:20px 32px 0">← Back to library</button>
            <div class="artist-header">
                <div style="width:180px;height:180px;border-radius:12px;background:linear-gradient(135deg,#4f0fb8,#e2215a);display:flex;align-items:center;justify-content:center;font-size:90px">❤️</div>
                <div class="artist-meta">
                    <h1>Liked Songs</h1>
                    <p>${total} tracks total • showing first ${tracks.length}</p>
                    <div class="artist-actions">
                        <button class="btn-primary" id="dl-liked-all">⬇ Download First ${tracks.length}</button>
                    </div>
                </div>
            </div>
            <div class="section">
                <h2 class="section-title">Tracks</h2>
                <div class="grid">${tracks.map(t => renderSearchTrackCard(t)).join('')}</div>
            </div>`;

        document.getElementById('liked-back').onclick = () => loadLibrary();
        document.getElementById('dl-liked-all').onclick = () => {
            const items = tracks.map(t => ({ title: t.name, artist: t.artist_names }));
            if (!confirmLargeBulkDownload(items.length, 'Liked Songs')) return;
            downloadBulk(items, `Liked Songs (${items.length})`);
        };
        main.querySelectorAll('.dl-track').forEach(btn => {
            btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
        });
        main.querySelectorAll('.preview-track').forEach(btn => {
            btn.onclick = (ev) => { ev.stopPropagation(); Player.playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist); };
        });

        Selection.render();
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

// ============================================================
// Download triggers
// ============================================================
async function downloadTrack(title, artist) {
    try {
        await api('/api/download/track', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, artist }),
        });
        toast(`Queued: ${artist} — ${title}`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadArtist(artistId, limit) {
    try {
        const r = await api('/api/download/artist', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ artist_id: artistId, limit }),
        });
        toast(`Queued ${r.count} tracks.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadAlbum(albumId) {
    try {
        const r = await api('/api/download/album', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ album_id: albumId }),
        });
        toast(`Queued ${r.count} tracks.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadBulk(items, label) {
    if (!items.length) { toast('Nothing to download', 'error'); return; }
    try {
        const r = await api('/api/download/bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items, label: `Spotify — ${label}` }),
        });
        toast(`Queued ${r.count} tracks from ${label}.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadYouTube(url, title, channel) {
    try {
        await api('/api/youtube/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, title, artist: channel }),
        });
        toast(`Queued YouTube: ${title}`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadYouTubeBulk(videos, channelName) {
    if (!videos.length) { toast('No videos to download', 'error'); return; }
    const items = videos.map(v => ({ url: v.url, title: v.title, artist: v.channel || channelName }));
    try {
        const r = await api('/api/youtube/download-bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items, label: `YouTube — ${channelName} (${items.length})` }),
        });
        toast(`Queued ${r.count} videos.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

// ============================================================
// History
// ============================================================
async function loadHistory(statusFilter = '') {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading history…</p></div>`;

    try {
        const [jobs, stats] = await Promise.all([
            api(`/api/history?limit=200${statusFilter ? '&status=' + statusFilter : ''}`),
            api('/api/stats'),
        ]);
        renderHistory(jobs, stats, statusFilter);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderHistory(jobs, stats, statusFilter) {
    const main = document.getElementById('main');

    main.innerHTML = `
        <div class="search-header">
            <h1>Download History</h1>
            <p>${jobs.length} job${jobs.length !== 1 ? 's' : ''} shown</p>
        </div>
        <div class="section">
            <div class="history-stats">
                <div class="stat-card"><div class="stat-value">${stats.total_jobs}</div><div class="stat-label">Total jobs</div></div>
                <div class="stat-card"><div class="stat-value">${formatCount(stats.completed_tracks)}</div><div class="stat-label">Tracks downloaded</div></div>
                <div class="stat-card ${stats.failed_tracks > 0 ? 'stat-danger' : ''}"><div class="stat-value">${formatCount(stats.failed_tracks)}</div><div class="stat-label">Failed tracks</div></div>
                <div class="stat-card"><div class="stat-value">${formatBytes(stats.storage_bytes)}</div><div class="stat-label">On disk</div></div>
            </div>
            <div class="history-toolbar">
                <div class="filter-buttons">
                    <button class="btn-icon ${!statusFilter ? 'active' : ''}" data-filter="">All</button>
                    <button class="btn-icon ${statusFilter === 'completed' ? 'active' : ''}" data-filter="completed">Completed</button>
                    <button class="btn-icon ${statusFilter === 'failed' ? 'active' : ''}" data-filter="failed">Failed</button>
                    <button class="btn-icon ${statusFilter === 'interrupted' ? 'active' : ''}" data-filter="interrupted">Interrupted</button>
                </div>
                <button class="btn-icon" id="history-clear-all" style="color:var(--danger)">Clear all history</button>
            </div>
            ${jobs.length ? `
                <div class="history-list">
                    ${jobs.map(j => `
                        <div class="history-row" data-id="${j.id}">
                            <div class="history-info">
                                <div class="history-label" title="${esc(j.label)}">${esc(j.label)}</div>
                                <div class="history-meta">
                                    <span class="history-badge ${j.status}">${j.status}</span>
                                    <span>${j.provider === 'youtube' ? '📺 YouTube' : '🎵 Spotify'}</span>
                                    <span>${j.completed}/${j.total} done${j.failed ? ` · ${j.failed} failed` : ''}</span>
                                    <span>${formatRelative(j.created_at)}</span>
                                </div>
                            </div>
                            <div class="history-actions">
                                <button class="btn-icon history-retry" data-id="${j.id}" title="Retry this job">🔁 Retry</button>
                                <button class="btn-icon history-delete" data-id="${j.id}" title="Delete from history">🗑</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
            ` : `<p style="color:var(--muted);padding:32px;text-align:center">No jobs match this filter.</p>`}
        </div>
    `;

    main.querySelectorAll('.filter-buttons .btn-icon').forEach(b => {
        b.onclick = () => loadHistory(b.dataset.filter);
    });
    main.querySelectorAll('.history-retry').forEach(b => {
        b.onclick = async () => {
            try {
                await api(`/api/history/${b.dataset.id}/retry`, { method: 'POST' });
                toast('Retry queued.');
                startPolling();
                setTimeout(() => loadHistory(statusFilter), 500);
            } catch (e) { toast(`Error: ${e.message}`, 'error'); }
        };
    });
    main.querySelectorAll('.history-delete').forEach(b => {
        b.onclick = async () => {
            if (!confirm('Delete this job from history?')) return;
            try {
                await api(`/api/history/${b.dataset.id}`, { method: 'DELETE' });
                b.closest('.history-row').remove();
            } catch (e) { toast(`Error: ${e.message}`, 'error'); }
        };
    });
    const clearBtn = document.getElementById('history-clear-all');
    if (clearBtn) {
        clearBtn.onclick = async () => {
            if (!confirm('Delete ALL history? This cannot be undone.')) return;
            try {
                await api('/api/history', { method: 'DELETE' });
                loadHistory();
            } catch (e) { toast(`Error: ${e.message}`, 'error'); }
        };
    }
}

// ============================================================
// Settings
// ============================================================
async function loadSettingsView() {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div></div>`;
    try {
        currentSettings = await api('/api/settings');
        renderSettings();
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderSettings() {
    const s = currentSettings;
    const main = document.getElementById('main');
    main.innerHTML = `
        <div class="search-header">
            <h1>Settings</h1>
            <p>Changes apply to new downloads immediately.</p>
        </div>
        <div class="settings-view">
            <div class="settings-section">
                <h2 class="section-title">Audio</h2>
                <div class="settings-row">
                    <div>
                        <div class="settings-label">Format</div>
                        <div class="settings-hint">MP3 works everywhere. FLAC is lossless but large.</div>
                    </div>
                    <select id="set-format" class="settings-select">
                        ${['mp3', 'm4a', 'flac', 'opus'].map(f => `
                            <option value="${f}" ${s.format === f ? 'selected' : ''}>${f.toUpperCase()}</option>
                        `).join('')}
                    </select>
                </div>
                <div class="settings-row" id="quality-row" style="${s.format !== 'mp3' ? 'opacity:0.4' : ''}">
                    <div>
                        <div class="settings-label">MP3 Quality</div>
                        <div class="settings-hint">320 kbps is transparent for most listeners.</div>
                    </div>
                    <select id="set-quality" class="settings-select" ${s.format !== 'mp3' ? 'disabled' : ''}>
                        ${['128k', '192k', '256k', '320k'].map(q => `
                            <option value="${q}" ${s.quality === q ? 'selected' : ''}>${q.replace('k', ' kbps')}</option>
                        `).join('')}
                    </select>
                </div>
            </div>
            <div class="settings-section">
                <h2 class="section-title">Behavior</h2>
                <div class="settings-row">
                    <div>
                        <div class="settings-label">Auto-retry failed tracks</div>
                        <div class="settings-hint">If a batch partially fails, retry the failed items once.</div>
                    </div>
                    <label class="toggle">
                        <input type="checkbox" id="set-auto-retry" ${s.auto_retry_failed ? 'checked' : ''}>
                        <span class="toggle-slider"></span>
                    </label>
                </div>
                <div class="settings-row">
                    <div>
                        <div class="settings-label">Browser notifications</div>
                        <div class="settings-hint">Show a desktop notification when a job completes.</div>
                    </div>
                    <label class="toggle">
                        <input type="checkbox" id="set-notifications" ${s.browser_notifications ? 'checked' : ''}>
                        <span class="toggle-slider"></span>
                    </label>
                </div>
                <div class="settings-row">
                    <div>
                        <div class="settings-label">Concurrent downloads</div>
                        <div class="settings-hint">Requires server restart. Higher = faster but more likely to be rate-limited.</div>
                    </div>
                    <select id="set-workers" class="settings-select">
                        ${[1, 2, 3, 4, 5].map(n => `
                            <option value="${n}" ${s.max_workers === n ? 'selected' : ''}>${n}</option>
                        `).join('')}
                    </select>
                </div>
            </div>
        </div>
    `;

    document.getElementById('set-format').onchange = async (e) => {
        const fmt = e.target.value;
        currentSettings = await api('/api/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ format: fmt }),
        });
        renderSettings();
        toast(`Format set to ${fmt.toUpperCase()}`);
    };
    document.getElementById('set-quality').onchange = async (e) => {
        currentSettings = await api('/api/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quality: e.target.value }),
        });
        toast(`Quality set to ${e.target.value}`);
    };
    document.getElementById('set-auto-retry').onchange = async (e) => {
        currentSettings = await api('/api/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ auto_retry_failed: e.target.checked }),
        });
    };
    document.getElementById('set-notifications').onchange = async (e) => {
        if (e.target.checked) await requestNotificationPermission();
        currentSettings = await api('/api/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ browser_notifications: e.target.checked }),
        });
    };
    document.getElementById('set-workers').onchange = async (e) => {
        await api('/api/settings', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ max_workers: parseInt(e.target.value) }),
        });
        toast('Restart the server for this to take effect.');
    };
}

// ============================================================
// Downloads panel
// ============================================================
function startPolling() {
    if (currentSettings?.browser_notifications) requestNotificationPermission();
    refreshDownloads();
    if (!pollingInterval) pollingInterval = setInterval(refreshDownloads, 2500);
}

async function refreshDownloads() {
    try {
        const jobs = await api('/api/downloads');
        renderJobs(jobs);
        const active = jobs.some(j => ['pending', 'downloading'].includes(j.status));
        if (!active && pollingInterval) {
            clearInterval(pollingInterval);
            pollingInterval = null;
        }
    } catch (e) { console.error(e); }
}

function renderJobs(jobs) {
    jobs.forEach(j => {
        const prev = jobStateCache[j.id];
        if (prev && ['pending', 'downloading'].includes(prev)
            && !['pending', 'downloading'].includes(j.status)
            && j.status !== 'cancelled') {
            notifyCompletion(j);
            if (j.status === 'completed' && activeTab === 'music') loadMyMusic();
        }
        jobStateCache[j.id] = j.status;
    });

    const list = document.getElementById('downloads-list');
    if (!jobs.length) {
        list.innerHTML = `<div style="color:var(--muted);font-size:12px;text-align:center;padding:20px">No downloads yet.</div>`;
        return;
    }
    list.innerHTML = jobs.map(j => {
        const badgeClass = j.provider === 'youtube' ? 'job-badge youtube' : `job-badge ${j.status}`;
        return `
            <div class="job">
                <div class="job-top">
                    <div class="job-label" title="${esc(j.label)}">${esc(j.label)}</div>
                    <span class="${badgeClass}">${esc(j.provider === 'youtube' ? 'YouTube' : j.status)}</span>
                </div>
                <div class="job-progress"><div class="job-progress-bar" style="width:${j.progress}%"></div></div>
                <div class="job-current">
                    ${j.current ? '⬇ ' + esc(j.current) : `${j.completed}/${j.total} done${j.failed ? ` • ${j.failed} failed` : ''}`}
                </div>
                ${['pending', 'downloading'].includes(j.status) ? `<button class="job-cancel" data-id="${j.id}">Cancel</button>` : ''}
            </div>`;
    }).join('');
    list.querySelectorAll('.job-cancel').forEach(b => {
        b.onclick = async () => {
            await fetch(`/api/downloads/${b.dataset.id}/cancel`, { method: 'POST' });
            refreshDownloads();
        };
    });
}

document.getElementById('panel-toggle').onclick = () => {
    document.getElementById('downloads-panel').classList.toggle('collapsed');
};

// ============================================================
// Init
// ============================================================
(async () => {
    Player.init();
    await Promise.all([checkAuth(), loadSettings()]);
    refreshDownloads();
    if (currentSettings?.browser_notifications) requestNotificationPermission();
})();
