// ---------------- State ----------------
let currentPreview = null;
let pollingInterval = null;

// ---------------- Utilities ----------------
const el = (html) => {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstChild;
};
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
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

// ---------------- Autocomplete ----------------
const search = document.getElementById('search');
const suggestionsBox = document.getElementById('suggestions');
let debounceTimer;

search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const q = search.value.trim();
    if (q.length < 2) { suggestionsBox.classList.remove('show'); return; }
    debounceTimer = setTimeout(async () => {
        try {
            const results = await api(`/api/autocomplete?q=${encodeURIComponent(q)}`);
            if (!results.length) { suggestionsBox.classList.remove('show'); return; }
            suggestionsBox.innerHTML = results.map(r => `
                <div class="suggestion" data-type="${r.type}" data-id="${r.id}" data-name="${esc(r.name)}">
                    ${r.image ? `<img src="${r.image}" loading="lazy">` : '<div class="img-placeholder"></div>'}
                    <div class="sug-info">
                        <div class="sug-name">${esc(r.name)}${r.type==='track' ? ` <span style="color:var(--muted);font-weight:400">— ${esc(r.artist)}</span>` : ''}</div>
                        <div class="sug-sub">${esc(r.type === 'artist' ? (r.subtitle || 'Artist') : (r.subtitle || ''))}</div>
                    </div>
                </div>
            `).join('');
            suggestionsBox.classList.add('show');
        } catch (e) { console.error(e); }
    }, 250);
});

suggestionsBox.addEventListener('click', (e) => {
    const item = e.target.closest('.suggestion');
    if (!item) return;
    suggestionsBox.classList.remove('show');
    search.value = item.dataset.name;

    if (item.dataset.type === 'artist') {
        loadArtist(item.dataset.id);
    } else {
        toast('Tip: click an artist result to browse their catalogue.', 'info');
    }
});

document.addEventListener('click', (e) => {
    if (!search.contains(e.target) && !suggestionsBox.contains(e.target))
        suggestionsBox.classList.remove('show');
});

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
                <p>${artist.followers.toLocaleString()} followers${artist.genres.length ? ' • ' + artist.genres.slice(0,2).join(', ') : ''}</p>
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
                        <div class="sub">${a.release_date.slice(0,4)} • ${a.total_tracks} tracks</div>
                        <div class="card-actions">
                            <button class="btn-icon dl-album" data-id="${a.id}">⬇ Album</button>
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>
    `;

    document.getElementById('dl-artist-top').onclick = () => downloadArtist(artist.id, 20);
    document.getElementById('dl-artist-50').onclick = () => downloadArtist(artist.id, 50);
    document.getElementById('dl-artist-100').onclick = () => downloadArtist(artist.id, 100);

    main.querySelectorAll('.dl-track').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadTrack(btn.dataset.title, btn.dataset.artist);
        };
    });

    main.querySelectorAll('.preview-track').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            playPreview(btn.dataset.url, btn.dataset.title, btn.dataset.artist);
        };
    });

    main.querySelectorAll('.card[data-album-id]').forEach(card => {
        card.addEventListener('click', (ev) => {
            if (ev.target.closest('.dl-album')) return;
            loadAlbum(card.dataset.albumId);
        });
    });

    main.querySelectorAll('.dl-album').forEach(btn => {
        btn.onclick = (ev) => {
            ev.stopPropagation();
            downloadAlbum(btn.dataset.id);
        };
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
                ${t.preview_url ? `<button class="btn-icon preview-track"
                        data-url="${t.preview_url}"
                        data-title="${esc(t.name)}"
                        data-artist="${esc(artistName)}">▶</button>` : ''}
            </div>
        </div>
    `;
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
                            <div class="sub">${Math.floor(t.duration_ms/60000)}:${String(Math.floor((t.duration_ms%60000)/1000)).padStart(2,'0')}</div>
                            <div class="card-actions">
                                <button class="btn-icon dl-track"
                                        data-title="${esc(t.name)}"
                                        data-artist="${esc(t.artists)}">⬇</button>
                                ${t.preview_url ? `<button class="btn-icon preview-track"
                                        data-url="${t.preview_url}"
                                        data-title="${esc(t.name)}"
                                        data-artist="${esc(t.artists)}">▶</button>` : ''}
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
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

// ---------------- Download triggers ----------------
async function downloadTrack(title, artist) {
    try {
        await api('/api/download/track', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({title, artist}),
        });
        toast(`Queued: ${artist} — ${title}`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadArtist(artistId, limit) {
    try {
        const r = await api('/api/download/artist', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({artist_id: artistId, limit}),
        });
        toast(`Queued ${r.count} tracks from artist.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

async function downloadAlbum(albumId) {
    try {
        const r = await api('/api/download/album', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({album_id: albumId}),
        });
        toast(`Queued ${r.count} tracks from album.`);
        startPolling();
    } catch (e) { toast(`Error: ${e.message}`, 'error'); }
}

// ---------------- Downloads panel ----------------
function startPolling() {
    refreshDownloads();
    if (!pollingInterval) {
        pollingInterval = setInterval(refreshDownloads, 2500);
    }
}

async function refreshDownloads() {
    try {
        const jobs = await api('/api/downloads');
        renderJobs(jobs);
        const active = jobs.some(j => ['pending','downloading'].includes(j.status));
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
    list.innerHTML = jobs.map(j => `
        <div class="job">
            <div class="job-top">
                <div class="job-label" title="${esc(j.label)}">${esc(j.label)}</div>
                <span class="job-badge ${j.status}">${j.status}</span>
            </div>
            <div class="job-progress"><div class="job-progress-bar" style="width:${j.progress}%"></div></div>
            <div class="job-current">
                ${j.current ? '⬇ ' + esc(j.current) : `${j.completed}/${j.total} done${j.failed ? ` • ${j.failed} failed` : ''}`}
            </div>
            ${['pending','downloading'].includes(j.status) ? `<button class="job-cancel" data-id="${j.id}">Cancel</button>` : ''}
        </div>
    `).join('');
    list.querySelectorAll('.job-cancel').forEach(b => {
        b.onclick = async () => {
            await fetch(`/api/downloads/${b.dataset.id}/cancel`, {method:'POST'});
            refreshDownloads();
        };
    });
}

document.getElementById('panel-toggle').onclick = () => {
    document.getElementById('downloads-panel').classList.toggle('collapsed');
};

// ---------------- Preview player ----------------
function playPreview(url, title, artist) {
    if (currentPreview) currentPreview.remove();
    const bar = el(`
        <div class="preview-bar">
            <div style="font-weight:600;font-size:12px">${esc(artist)} — ${esc(title)}</div>
            <audio controls autoplay src="${url}"></audio>
        </div>
    `);
    document.body.appendChild(bar);
    currentPreview = bar;
    bar.querySelector('audio').addEventListener('ended', () => {
        bar.remove();
        currentPreview = null;
    });
}

// Initial fetch of any pending jobs on page load
refreshDownloads();