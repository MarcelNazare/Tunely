// ---------------- State ----------------
let currentPreview = null;
let pollingInterval = null;
let isLoggedIn = false;
let activeTab = "spotify";
let lastSearchQuery = "";     // for ← Back button on channel page

// ---------------- Utilities ----------------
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

function formatCount(n) {
    if (n == null) return null;
    if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
    if (n >= 1_000_000)     return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1_000)         return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(n);
}

// ---------------- Auth ----------------
async function checkAuth() {
    const authContainer = document.getElementById('auth-container');
    const searchInput = document.getElementById('search');

    try {
        const data = await api('/api/me');
        if (data.logged_in) {
            isLoggedIn = true;
            if (activeTab === 'spotify') {
                searchInput.disabled = false;
                searchInput.placeholder = "Search artists or songs… (press Enter)";
            }
            authContainer.innerHTML = `
                <div class="user-profile">
                    ${data.image ? `<img src="${data.image}" alt="">` : '<div class="img-placeholder" style="width:32px;height:32px;border-radius:50%"></div>'}
                    <span>${esc(data.name)}</span>
                    <a href="/logout" class="logout-link">Logout</a>
                </div>`;
        } else {
            isLoggedIn = false;
            if (activeTab === 'spotify') {
                searchInput.disabled = true;
                searchInput.placeholder = "Log in to search...";
            }
            authContainer.innerHTML = `<a href="/login" class="btn-primary login-btn">Login with Spotify</a>`;
        }
    } catch (e) {
        authContainer.innerHTML = `<a href="/login" class="btn-primary login-btn">Login with Spotify</a>`;
    }
}

// ---------------- Tab Switching ----------------
document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        activeTab = tab.dataset.tab;

        document.getElementById('suggestions').classList.remove('show');
        document.getElementById('search').value = '';

        document.getElementById('main').innerHTML = `
            <div class="hero">
                <h1>${activeTab === 'spotify' ? 'Spotify Discovery' : 'YouTube Search'}</h1>
                <p>${activeTab === 'spotify'
                    ? 'Search an artist to see their top 100 tracks and full discography.'
                    : 'Search YouTube to download audio directly with metadata embedded.'}</p>
            </div>`;

        const searchInput = document.getElementById('search');
        if (activeTab === 'youtube') {
            searchInput.disabled = false;
            searchInput.placeholder = "Search YouTube… (press Enter)";
        } else {
            searchInput.disabled = !isLoggedIn;
            searchInput.placeholder = isLoggedIn
                ? "Search artists or songs… (press Enter)"
                : "Log in to search...";
        }
    });
});

// ---------------- Search Input ----------------
const search = document.getElementById('search');
const suggestionsBox = document.getElementById('suggestions');
let debounceTimer;

search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const q = search.value.trim();
    if (q.length < 2) {
        suggestionsBox.classList.remove('show');
        return;
    }

    if (activeTab === 'youtube') {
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
                             data-url="${esc(r.url)}"
                             data-title="${esc(r.title)}"
                             data-channel="${esc(r.channel)}">
                            ${r.thumbnail ? `<img src="${r.thumbnail}" loading="lazy">` : '<div class="img-placeholder"></div>'}
                            <div class="sug-info">
                                <div class="sug-name">${esc(r.title)}</div>
                                <div class="sug-sub">${esc(r.channel)} • ${formatDuration(r.duration)}</div>
                            </div>
                        </div>
                    `));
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
                            </div>
                        `));
                    }
                }

                if (!html.length) {
                    suggestionsBox.classList.remove('show');
                    return;
                }
                suggestionsBox.innerHTML = html.join('');
                suggestionsBox.classList.add('show');
            } catch (e) { console.error(e); }
        }, 300);
        return;
    }

    // Spotify autocomplete
    if (!isLoggedIn) return;
    debounceTimer = setTimeout(async () => {
        try {
            const results = await api(`/api/autocomplete?q=${encodeURIComponent(q)}`);
            if (!results.length) {
                suggestionsBox.classList.remove('show');
                return;
            }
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
                </div>
            `).join('');
            suggestionsBox.classList.add('show');
        } catch (e) { console.error(e); }
    }, 250);
});

// ---------------- Enter → full search, Escape → clear ----------------
search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        suggestionsBox.classList.remove('show');
        const q = search.value.trim();
        if (q.length < 2) return;
        performSearch(q);
    } else if (e.key === 'Escape') {
        search.value = '';
        suggestionsBox.classList.remove('show');
        document.getElementById('main').innerHTML = `
            <div class="hero">
                <h1>${activeTab === 'spotify' ? 'Spotify Discovery' : 'YouTube Search'}</h1>
                <p>${activeTab === 'spotify'
                    ? 'Search an artist to see their top 100 tracks and full discography.'
                    : 'Search YouTube to download audio directly with metadata embedded.'}</p>
            </div>`;
    }
});

// ---------------- Suggestion clicks ----------------
suggestionsBox.addEventListener('click', (e) => {
    const item = e.target.closest('.suggestion');
    if (!item) return;
    suggestionsBox.classList.remove('show');

    if (item.classList.contains('text-suggestion')) {
        const query = item.dataset.query;
        search.value = query;
        performSearch(query);
        return;
    }

    if (item.classList.contains('yt-suggestion')) {
        downloadYouTube(item.dataset.url, item.dataset.title, item.dataset.channel);
        return;
    }

    search.value = item.dataset.name;
    if (item.dataset.type === 'artist') {
        loadArtist(item.dataset.id);
    } else {
        toast('Tip: click an artist result to browse their catalogue.', 'info');
    }
});

document.addEventListener('click', (e) => {
    if (!search.contains(e.target) && !suggestionsBox.contains(e.target)) {
        suggestionsBox.classList.remove('show');
    }
});

// ---------------- Full search ----------------
async function performSearch(query) {
    lastSearchQuery = query;
    const main = document.getElementById('main');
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
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Please log in to search Spotify.</p></div>`;
        return;
    }
    try {
        const data = await api(`/api/search?q=${encodeURIComponent(query)}`);
        renderSearchResults(query, data);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderSearchResults(query, data) {
    const { artists, tracks } = data;
    const main = document.getElementById('main');

    let html = `
        <div class="search-header">
            <h1>Results for "${esc(query)}"</h1>
            <p>${artists.length} artist${artists.length !== 1 ? 's' : ''} • ${tracks.length} song${tracks.length !== 1 ? 's' : ''}</p>
        </div>`;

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
                        </div>
                    `).join('')}
                </div>
            </div>`;
    }

    if (tracks.length) {
        html += `
            <div class="section">
                <h2 class="section-title">🎵 Songs</h2>
                <div class="grid">
                    ${tracks.map(t => renderSearchTrackCard(t)).join('')}
                </div>
            </div>`;
    }

    if (!artists.length && !tracks.length) {
        html += `<div class="section"><p style="color:var(--muted)">No results found for "${esc(query)}".</p></div>`;
    }

    main.innerHTML = html;

    main.querySelectorAll('.artist-card').forEach(card => {
        card.addEventListener('click', () => loadArtist(card.dataset.artistId));
    });
    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist); };
    });
}

function renderSearchTrackCard(t) {
    const mins = Math.floor(t.duration_ms / 60000);
    const secs = String(Math.floor((t.duration_ms % 60000) / 1000)).padStart(2, '0');
    return `
        <div class="card">
            ${t.cover ? `<img src="${t.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(t.name)}">${esc(t.name)}</h3>
            <div class="sub" title="${esc(t.album)}">${esc(t.artist_names)} • ${mins}:${secs}</div>
            <div class="card-actions">
                <button class="btn-icon dl-track"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(t.artist_names)}">⬇</button>
                ${t.preview_url
                    ? `<button class="btn-icon preview-track"
                               data-url="${t.preview_url}"
                               data-title="${esc(t.name)}"
                               data-artist="${esc(t.artist_names)}">▶</button>`
                    : ''}
            </div>
        </div>`;
}

// ---------------- YouTube search results ----------------
function renderYouTubeResults(originalQuery, data) {
    const { channels, videos, query: searchedQuery, corrected } = data;
    const main = document.getElementById('main');

    let banner = '';
    if (corrected && searchedQuery && searchedQuery.toLowerCase() !== originalQuery.toLowerCase()) {
        banner = `
            <div class="correction-banner">
                No results for "<b>${esc(originalQuery)}</b>".
                Showing results for "<b>${esc(searchedQuery)}</b>".
                <button class="btn-icon" id="search-original-btn" style="margin-left:12px">
                    Search original anyway
                </button>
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
                        <div class="card channel-card"
                             data-channel-url="${esc(c.url || '')}"
                             data-channel-name="${esc(c.name)}">
                            ${c.thumbnail ? `<img src="${c.thumbnail}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                            <h3 title="${esc(c.name)}">${esc(c.name)}</h3>
                            <div class="sub">${c.video_count} video${c.video_count !== 1 ? 's' : ''} in results</div>
                        </div>
                    `).join('')}
                </div>
            </div>`;
    }

    if (videos.length) {
        html += `
            <div class="section">
                <h2 class="section-title">🎬 Videos</h2>
                <div class="grid">
                    ${videos.map(r => renderChannelVideoCard(r)).join('')}
                </div>
            </div>`;
    }

    if (!channels.length && !videos.length) {
        html += `
            <div class="section">
                <p style="color:var(--muted);margin-bottom:16px">No results found for "${esc(originalQuery)}".</p>
                <div id="yt-empty-suggestions"></div>
            </div>`;
    }

    main.innerHTML = html;

    // --- Search original button (correction banner) ---
    const originalBtn = document.getElementById('search-original-btn');
    if (originalBtn) {
        originalBtn.onclick = () => {
            search.value = originalQuery;
            main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Searching original query…</p></div>`;
            api(`/api/youtube/search-full?q=${encodeURIComponent(originalQuery)}&limit=20`)
                .then(d => { d.corrected = false; renderYouTubeResults(originalQuery, d); })
                .catch(e => {
                    main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
                });
        };
    }

    // --- Video download buttons ---
    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel); };
    });

    // --- Channel click → load in-app catalog ---
    main.querySelectorAll('.channel-card').forEach(card => {
        card.onclick = () => {
            loadYouTubeChannel(card.dataset.channelUrl, card.dataset.channelName);
        };
    });

    // --- Empty-state suggestions ---
    if (!channels.length && !videos.length) {
        fetch(`/api/youtube/suggest?q=${encodeURIComponent(originalQuery)}`)
            .then(r => r.json())
            .then(list => {
                if (!Array.isArray(list) || !list.length) return;
                const box = document.getElementById('yt-empty-suggestions');
                if (!box) return;
                box.innerHTML = `<h3 style="margin-bottom:12px">Try one of these instead:</h3>` +
                    list.map(s => `
                        <div class="suggestion text-suggestion" data-query="${esc(s)}" style="margin-bottom:8px">
                            <div class="sug-icon">🔍</div>
                            <div class="sug-info">
                                <div class="sug-name">${esc(s)}</div>
                                <div class="sug-sub">Search YouTube</div>
                            </div>
                        </div>`).join('');
                box.querySelectorAll('.text-suggestion').forEach(el => {
                    el.onclick = () => {
                        search.value = el.dataset.query;
                        performSearch(el.dataset.query);
                    };
                });
            })
            .catch(() => {});
    }
}

function renderChannelVideoCard(v) {
    return `
        <div class="card video-card">
            ${v.thumbnail ? `<img src="${v.thumbnail}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(v.title)}">${esc(v.title)}</h3>
            <div class="sub" title="${esc(v.channel || '')}">
                ${esc(v.channel || '')}${v.channel ? ' • ' : ''}${formatDuration(v.duration)}
            </div>
            <div class="card-actions">
                <button class="btn-icon yt-dl"
                        data-url="${esc(v.url || '')}"
                        data-title="${esc(v.title || '')}"
                        data-channel="${esc(v.channel || '')}">⬇ Download</button>
            </div>
        </div>`;
}

// ---------------- YouTube channel catalog ----------------
async function loadYouTubeChannel(channelUrl, channelName, offset = 0, append = false) {
    const main = document.getElementById('main');
    if (!append) {
        main.innerHTML = `<div class="hero"><div class="spinner"></div><p>Loading ${esc(channelName || 'channel')}…</p></div>`;
    }

    try {
        const data = await api(
            `/api/youtube/channel?url=${encodeURIComponent(channelUrl)}&offset=${offset}&limit=30`
        );
        if (append) {
            renderMoreChannelVideos(data, channelUrl, channelName);
        } else {
            renderYouTubeChannel(data, channelUrl, channelName);
        }
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderYouTubeChannel(data, channelUrl, channelName) {
    const { channel, videos, has_more } = data;
    const main = document.getElementById('main');

    const backBtn = lastSearchQuery
        ? `<button class="btn-icon" id="channel-back-btn">← Back to results</button>`
        : '';

    const subsLine = channel.followers != null
        ? `${formatCount(channel.followers)} subscribers`
        : 'YouTube channel';

    main.innerHTML = `
        <div class="channel-page">
            ${backBtn}
            <div class="artist-header">
                ${channel.avatar
                    ? `<img src="${channel.avatar}" class="channel-avatar" alt="${esc(channel.name)}">`
                    : '<div class="img-placeholder channel-avatar"></div>'}
                <div class="artist-meta">
                    <h1>${esc(channel.name || channelName || 'Channel')}</h1>
                    <p>${esc(subsLine)}</p>
                    ${channel.description
                        ? `<p class="channel-description">${esc(channel.description.slice(0, 200))}${channel.description.length > 200 ? '…' : ''}</p>`
                        : ''}
                    <div class="artist-actions">
                        <button class="btn-primary" id="dl-channel-top">⬇ Download Top 20</button>
                        <a href="${esc(channelUrl)}" target="_blank" rel="noopener noreferrer"
                           class="btn-icon" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px">
                            ↗ Open on YouTube
                        </a>
                    </div>
                </div>
            </div>

            <div class="section">
                <h2 class="section-title">🎬 Videos</h2>
                <div class="grid" id="channel-videos-grid">
                    ${videos.map(v => renderChannelVideoCard(v)).join('')}
                </div>
                <div id="channel-load-more-wrap" style="text-align:center;margin-top:32px">
                    ${has_more
                        ? `<button class="btn-primary" id="channel-load-more">Load more videos</button>`
                        : videos.length
                            ? `<p style="color:var(--muted);font-size:13px">End of recent uploads</p>`
                            : `<p style="color:var(--muted)">This channel has no public videos.</p>`}
                </div>
            </div>
        </div>`;

    // Wire back button
    const backBtnEl = document.getElementById('channel-back-btn');
    if (backBtnEl) {
        backBtnEl.onclick = () => {
            if (lastSearchQuery) performSearch(lastSearchQuery);
        };
    }

    // Wire download buttons
    main.querySelectorAll('.yt-dl').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel);
        };
    });

    // Download top 20
    const dlTop = document.getElementById('dl-channel-top');
    if (dlTop) {
        dlTop.onclick = () => downloadYouTubeBulk(videos.slice(0, 20), channel.name);
    }

    // Load more
    const lmBtn = document.getElementById('channel-load-more');
    if (lmBtn) {
        lmBtn.onclick = () => {
            lmBtn.disabled = true;
            lmBtn.innerHTML = '<span class="spinner"></span> Loading…';
            loadYouTubeChannel(channelUrl, channel.name, videos.length, true);
        };
    }
}

function renderMoreChannelVideos(data, channelUrl, channelName) {
    const { videos, has_more } = data;
    const grid = document.getElementById('channel-videos-grid');
    const wrap = document.getElementById('channel-load-more-wrap');
    if (!grid || !wrap) return;

    // Append new cards
    const temp = document.createElement('div');
    temp.innerHTML = videos.map(v => renderChannelVideoCard(v)).join('');
    while (temp.firstChild) {
        grid.appendChild(temp.firstChild);
    }

    // Wire new download buttons
    grid.querySelectorAll('.yt-dl').forEach(btn => {
        if (btn.dataset.wired) return;
        btn.dataset.wired = '1';
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadYouTube(btn.dataset.url, btn.dataset.title, btn.dataset.channel);
        };
    });

    // Update the load-more area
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
}

// ---------------- YouTube download ----------------
async function downloadYouTube(url, title, channel) {
    try {
        await api('/api/youtube/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, title, artist: channel }),
        });
        toast(`Queued YouTube download: ${title}`);
        startPolling();
    } catch (e) {
        toast(`Error: ${e.message}`, 'error');
    }
}

async function downloadYouTubeBulk(videos, channelName) {
    if (!videos || !videos.length) {
        toast('No videos to download', 'error');
        return;
    }
    const items = videos.map(v => ({
        url: v.url,
        title: v.title,
        artist: v.channel || channelName || '',
    }));
    try {
        const r = await api('/api/youtube/download-bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items, label: `YouTube — ${channelName} (${items.length})` }),
        });
        toast(`Queued ${r.count} videos from ${channelName || 'channel'}.`);
        startPolling();
    } catch (e) {
        toast(`Error: ${e.message}`, 'error');
    }
}

// ---------------- Artist view ----------------
async function loadArtist(artistId) {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div></div>`;
    try {
        const data = await api(`/api/artist/${artistId}`);
        renderArtist(data);
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

function renderArtist(data) {
    const { artist, top_tracks, albums } = data;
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
            <div class="grid">
                ${top_tracks.map(t => renderTrackCard(t, artist.name)).join('')}
            </div>
        </div>
        <div class="section">
            <h2 class="section-title">💿 Albums & Singles</h2>
            <div class="grid">
                ${albums.map(a => `
                    <div class="card" data-album-id="${a.id}">
                        ${a.cover ? `<img src="${a.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
                        <h3>${esc(a.name)}</h3>
                        <div class="sub">${a.release_date.slice(0, 4)} • ${a.total_tracks} tracks</div>
                        <div class="card-actions">
                            <button class="btn-icon dl-album" data-id="${a.id}">⬇ Album</button>
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>`;

    document.getElementById('dl-artist-top').onclick = () => downloadArtist(artist.id, 20);
    document.getElementById('dl-artist-50').onclick = () => downloadArtist(artist.id, 50);
    document.getElementById('dl-artist-100').onclick = () => downloadArtist(artist.id, 100);

    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadTrack(btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist); };
    });
    main.querySelectorAll('.card[data-album-id]').forEach(card => {
        card.addEventListener('click', (ev) => {
            if (ev.target.closest('.dl-album')) return;
            loadAlbum(card.dataset.albumId);
        });
    });
    main.querySelectorAll('.dl-album').forEach(btn => {
        btn.onclick = (ev) => { ev.stopPropagation(); downloadAlbum(btn.dataset.id); };
    });
}

function renderTrackCard(t, artistName) {
    const mins = Math.floor(t.duration_ms / 60000);
    const secs = String(Math.floor((t.duration_ms % 60000) / 1000)).padStart(2, '0');
    return `
        <div class="card">
            ${t.cover ? `<img src="${t.cover}" loading="lazy" alt="">` : '<div class="img-placeholder"></div>'}
            <h3 title="${esc(t.name)}">${esc(t.name)}</h3>
            <div class="sub">${esc(t.album)} • ${mins}:${secs}</div>
            <div class="card-actions">
                <button class="btn-icon dl-track"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(artistName)}">⬇</button>
                ${t.preview_url
                    ? `<button class="btn-icon preview-track"
                               data-url="${t.preview_url}"
                               data-title="${esc(t.name)}"
                               data-artist="${esc(artistName)}">▶</button>`
                    : ''}
            </div>
        </div>`;
}

// ---------------- Album view ----------------
async function loadAlbum(albumId) {
    const main = document.getElementById('main');
    main.innerHTML = `<div class="hero"><div class="spinner"></div></div>`;

    try {
        const data = await api(`/api/album/${albumId}`);
        const { album, tracks } = data;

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
                <div class="grid">
                    ${tracks.map(t => `
                        <div class="card">
                            <h3>${t.track_number}. ${esc(t.name)}</h3>
                            <div class="sub">${formatDuration(Math.floor(t.duration_ms / 1000))}</div>
                            <div class="card-actions">
                                <button class="btn-icon dl-track"
                                        data-title="${esc(t.name)}"
                                        data-artist="${esc(t.artists)}">⬇</button>
                                ${t.preview_url
                                    ? `<button class="btn-icon preview-track"
                                               data-url="${t.preview_url}"
                                               data-title="${esc(t.name)}"
                                               data-artist="${esc(t.artists)}">▶</button>`
                                    : ''}
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>`;

        document.getElementById('dl-album-full').onclick = () => downloadAlbum(albumId);
        main.querySelectorAll('.dl-track').forEach(btn => {
            btn.onclick = () => downloadTrack(btn.dataset.title, btn.dataset.artist);
        });
        main.querySelectorAll('.preview-track').forEach(btn => {
            btn.onclick = () => playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
        });
    } catch (e) {
        main.innerHTML = `<div class="hero"><p style="color:var(--danger)">Error: ${esc(e.message)}</p></div>`;
    }
}

// ---------------- Spotify Download Triggers ----------------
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
        toast(`Queued ${r.count} tracks from artist.`);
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
        toast(`Queued ${r.count} tracks from album.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

// ---------------- Downloads Panel ----------------
function startPolling() {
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

// ---------------- Preview Player ----------------
function playPreview(url, title, artist) {
    if (currentPreview) currentPreview.remove();
    const bar = el(`
        <div class="preview-bar">
            <div style="font-weight:600;font-size:12px">${esc(artist)} — ${esc(title)}</div>
            <audio controls autoplay src="${url}"></audio>
        </div>`);
    document.body.appendChild(bar);
    currentPreview = bar;
    bar.querySelector('audio').addEventListener('ended', () => {
        bar.remove();
        currentPreview = null;
    });
}

// ---------------- Init ----------------
checkAuth();
refreshDownloads();