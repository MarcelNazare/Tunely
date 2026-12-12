import os
import time
import threading
import spotipy
from spotipy.oauth2 import SpotifyOAuth

_cache = {}
_cache_lock = threading.Lock()

SCOPE = (
    "user-read-private user-read-email "
    "user-library-read "
    "playlist-read-private playlist-read-collaborative "
    "user-read-recently-played "
    "user-top-read"
)


def ttl_cache(seconds=300):
    def decorator(func):
        def wrapper(*args, **kwargs):
            key = (func.__name__, args, tuple(sorted(kwargs.items())))
            now = time.time()
            with _cache_lock:
                if key in _cache:
                    value, ts = _cache[key]
                    if now - ts < seconds:
                        return value
            result = func(*args, **kwargs)
            with _cache_lock:
                _cache[key] = (result, now)
            return result
        return wrapper
    return decorator


def _fmt_track(t):
    return {
        "id": t["id"],
        "name": t["name"],
        "artists": [{"id": a["id"], "name": a["name"]} for a in t["artists"]],
        "artist_names": ", ".join(a["name"] for a in t["artists"]),
        "album": t["album"]["name"],
        "album_id": t["album"].get("id"),
        "cover": t["album"]["images"][0]["url"] if t["album"].get("images") else None,
        "preview_url": t.get("preview_url"),
        "duration_ms": t["duration_ms"],
        "popularity": t.get("popularity"),
    }


def _fmt_artist(a):
    return {
        "id": a["id"],
        "name": a["name"],
        "image": a["images"][0]["url"] if a.get("images") else None,
        "followers": a["followers"]["total"],
        "genres": a.get("genres", []),
    }


class SpotifyService:
    def __init__(self):
        self.auth_manager = SpotifyOAuth(
            client_id=os.getenv("SPOTIPY_CLIENT_ID"),
            client_secret=os.getenv("SPOTIPY_CLIENT_SECRET"),
            redirect_uri=os.getenv("SPOTIPY_REDIRECT_URI"),
            scope=SCOPE,
            cache_path=".spotify_cache",
            open_browser=False,
        )
        self.sp = spotipy.Spotify(auth_manager=self.auth_manager, requests_timeout=10)

    # ------------------------------------------------------------------ #
    # Auth
    # ------------------------------------------------------------------ #
    def get_login_url(self):
        return self.auth_manager.get_authorize_url()

    def is_logged_in(self):
        return self.auth_manager.get_cached_token() is not None

    def logout(self):
        if os.path.exists(".spotify_cache"):
            os.remove(".spotify_cache")

    @ttl_cache(seconds=60)
    def get_current_user(self):
        return self.sp.current_user()

    # ------------------------------------------------------------------ #
    # Search — with typo recovery
    # ------------------------------------------------------------------ #
    def _raw_search_full(self, query, artist_limit, track_limit):
        results = self.sp.search(
            q=query, type="artist,track",
            limit=max(artist_limit, track_limit),
        )
        artists = [_fmt_artist(a) for a in results["artists"]["items"][:artist_limit]]
        tracks = [_fmt_track(t) for t in results["tracks"]["items"][:track_limit]]
        return {"artists": artists, "tracks": tracks}

    @ttl_cache(seconds=180)
    def autocomplete(self, query: str):
        results = self.sp.search(q=query, type="artist,track", limit=6)
        out = []
        for a in results["artists"]["items"]:
            out.append({
                "type": "artist",
                "id": a["id"],
                "name": a["name"],
                "image": a["images"][0]["url"] if a["images"] else None,
                "subtitle": f"{a['followers']['total']:,} followers",
            })
        for t in results["tracks"]["items"]:
            out.append({
                "type": "track",
                "id": t["id"],
                "name": t["name"],
                "artist": ", ".join(ar["name"] for ar in t["artists"]),
                "image": t["album"]["images"][0]["url"] if t["album"]["images"] else None,
                "subtitle": t["album"]["name"],
            })
        return out

    @ttl_cache(seconds=300)
    def search_full(self, query: str, artist_limit: int = 10, track_limit: int = 20):
        # 1. Original query
        result = self._raw_search_full(query, artist_limit, track_limit)
        if result["artists"] or result["tracks"]:
            result["query"] = query
            result["original_query"] = query
            result["corrected"] = False
            return result

        # 2. Word-level fallback
        words = [w for w in query.split() if len(w) >= 4]
        for word in sorted(words, key=len, reverse=True)[:2]:
            result = self._raw_search_full(word, artist_limit, track_limit)
            if result["artists"] or result["tracks"]:
                result["query"] = word
                result["original_query"] = query
                result["corrected"] = True
                return result

        # 3. Delete-one-character from the longest word (fixes "browm" → "brown")
        longest = max(query.split(), key=len) if query.split() else ""
        if len(longest) >= 5:
            for i in range(len(longest)):
                variant = longest[:i] + longest[i + 1:]
                alt_query = query.replace(longest, variant)
                result = self._raw_search_full(alt_query, artist_limit, track_limit)
                if result["artists"] or result["tracks"]:
                    result["query"] = alt_query
                    result["original_query"] = query
                    result["corrected"] = True
                    return result

        result["query"] = query
        result["original_query"] = query
        result["corrected"] = False
        return result

    # ------------------------------------------------------------------ #
    # Artist
    # ------------------------------------------------------------------ #
    @ttl_cache(seconds=600)
    def artist_details(self, artist_id: str, album_limit: int = 20):
        artist = self.sp.artist(artist_id)
        albums_page = self.sp.artist_albums(
            artist_id, album_type="album,single", limit=album_limit
        )
        return {
            "artist": _fmt_artist(artist),
            "albums": [{
                "id": a["id"],
                "name": a["name"],
                "release_date": a["release_date"],
                "cover": a["images"][0]["url"] if a["images"] else None,
                "total_tracks": a["total_tracks"],
                "type": a["album_type"],
            } for a in albums_page["items"]],
            "albums_total": albums_page["total"],
            "albums_has_more": albums_page["total"] > album_limit,
        }

    @ttl_cache(seconds=600)
    def get_artist_albums(self, artist_id: str, offset: int = 20, limit: int = 20):
        page = self.sp.artist_albums(
            artist_id, album_type="album,single", limit=limit, offset=offset
        )
        return {
            "albums": [{
                "id": a["id"],
                "name": a["name"],
                "release_date": a["release_date"],
                "cover": a["images"][0]["url"] if a["images"] else None,
                "total_tracks": a["total_tracks"],
                "type": a["album_type"],
            } for a in page["items"]],
            "offset": offset,
            "has_more": offset + limit < page["total"],
        }

    @ttl_cache(seconds=600)
    def get_related_artists(self, artist_id: str):
        results = self.sp.artist_related_artists(artist_id)
        return [_fmt_artist(a) for a in results["artists"][:20]]

    def top_tracks(self, artist_id: str, artist_name: str, limit: int = 100):
        seen, results = set(), []
        offset = 0
        while len(results) < limit and offset < 1000:
            page = self.sp.search(
                q=f'artist:"{artist_name}"', type="track",
                limit=50, offset=offset,
            )
            items = page["tracks"]["items"]
            if not items:
                break
            for t in items:
                if t["id"] in seen:
                    continue
                if t["artists"][0]["id"] != artist_id:
                    continue
                seen.add(t["id"])
                results.append({
                    "id": t["id"],
                    "name": t["name"],
                    "album": t["album"]["name"],
                    "album_id": t["album"].get("id"),
                    "cover": t["album"]["images"][0]["url"] if t["album"]["images"] else None,
                    "preview_url": t["preview_url"],
                    "popularity": t["popularity"],
                    "duration_ms": t["duration_ms"],
                    "explicit": t["explicit"],
                })
            if not page["tracks"]["next"]:
                break
            offset += 50
        results.sort(key=lambda x: x["popularity"], reverse=True)
        return results[:limit]

    # ------------------------------------------------------------------ #
    # Album
    # ------------------------------------------------------------------ #
    @ttl_cache(seconds=600)
    def album_details(self, album_id: str, track_limit: int = 50):
        album = self.sp.album(album_id)
        return {
            "album": {
                "id": album["id"],
                "name": album["name"],
                "cover": album["images"][0]["url"] if album["images"] else None,
                "release_date": album["release_date"],
                "artist": album["artists"][0]["name"],
                "total_tracks": album["total_tracks"],
            },
            "tracks": [{
                "id": t["id"],
                "name": t["name"],
                "track_number": t["track_number"],
                "duration_ms": t["duration_ms"],
                "preview_url": t["preview_url"],
                "artists": ", ".join(a["name"] for a in t["artists"]),
            } for t in album["tracks"]["items"][:track_limit]],
            "tracks_has_more": album["tracks"]["total"] > track_limit,
        }

    @ttl_cache(seconds=600)
    def get_album_tracks(self, album_id: str, offset: int, limit: int = 50):
        album = self.sp.album(album_id)
        page = self.sp.album_tracks(album_id, limit=limit, offset=offset)
        return {
            "tracks": [{
                "id": t["id"],
                "name": t["name"],
                "track_number": t["track_number"],
                "duration_ms": t["duration_ms"],
                "preview_url": t["preview_url"],
                "artists": ", ".join(a["name"] for a in t["artists"]),
            } for t in page["items"]],
            "offset": offset,
            "has_more": offset + limit < album["tracks"]["total"],
        }

    # ------------------------------------------------------------------ #
    # User Library
    # ------------------------------------------------------------------ #
    @ttl_cache(seconds=120)
    def get_user_playlists(self, limit: int = 50):
        results = self.sp.current_user_playlists(limit=limit)
        return [{
            "id": p["id"],
            "name": p["name"],
            "image": p["images"][0]["url"] if p["images"] else None,
            "track_count": p["tracks"]["total"],
            "owner": p["owner"]["display_name"],
        } for p in results["items"] if p]

    @ttl_cache(seconds=300)
    def get_playlist(self, playlist_id: str):
        playlist = self.sp.playlist(playlist_id)
        tracks = []
        page = playlist["tracks"]
        while True:
            for item in page["items"]:
                t = item.get("track")
                if not t or t.get("is_local"):
                    continue
                tracks.append(_fmt_track(t))
            if page.get("next"):
                page = self.sp.next(page)
            else:
                break
        return {
            "playlist": {
                "id": playlist["id"],
                "name": playlist["name"],
                "cover": playlist["images"][0]["url"] if playlist["images"] else None,
                "owner": playlist["owner"]["display_name"],
                "total_tracks": playlist["tracks"]["total"],
                "description": (playlist.get("description") or "").strip(),
            },
            "tracks": tracks,
        }

    @ttl_cache(seconds=120)
    def get_liked_songs(self, limit: int = 50):
        results = self.sp.current_user_saved_tracks(limit=limit)
        return {
            "tracks": [_fmt_track(item["track"]) for item in results["items"]],
            "total": results["total"],
        }

    @ttl_cache(seconds=180)
    def get_user_top_artists(self, limit: int = 20, time_range: str = "medium_term"):
        results = self.sp.current_user_top_artists(limit=limit, time_range=time_range)
        return [_fmt_artist(a) for a in results["items"]]

    @ttl_cache(seconds=180)
    def get_user_top_tracks(self, limit: int = 20, time_range: str = "medium_term"):
        results = self.sp.current_user_top_tracks(limit=limit, time_range=time_range)
        return [_fmt_track(t) for t in results["items"]]

    @ttl_cache(seconds=120)
    def get_recently_played(self, limit: int = 20):
        results = self.sp.current_user_recently_played(limit=limit)
        out = []
        for item in results["items"]:
            t = item["track"]
            fmt = _fmt_track(t)
            fmt["played_at"] = item["played_at"]
            out.append(fmt)
        return out