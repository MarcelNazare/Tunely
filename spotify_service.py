import os
import time
import threading
import spotipy
from spotipy.oauth2 import SpotifyOAuth

_cache = {}
_cache_lock = threading.Lock()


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


class SpotifyService:
    def __init__(self):
        self.auth_manager = SpotifyOAuth(
            client_id=os.getenv("SPOTIPY_CLIENT_ID"),
            client_secret=os.getenv("SPOTIPY_CLIENT_SECRET"),
            redirect_uri=os.getenv("SPOTIPY_REDIRECT_URI"),
            scope="user-read-private user-read-email",
            cache_path=".spotify_cache",
            open_browser=False # Flask handles the redirect manually
        )
        self.sp = spotipy.Spotify(auth_manager=self.auth_manager, requests_timeout=10)

    def get_login_url(self):
        return self.auth_manager.get_authorize_url()

    def is_logged_in(self):
        # Check if a valid token exists in the cache
        token_info = self.auth_manager.get_cached_token()
        return token_info is not None

    def logout(self):
        if os.path.exists(".spotify_cache"):
            os.remove(".spotify_cache")

    @ttl_cache(seconds=60)
    def get_current_user(self):
        return self.sp.current_user()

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
        """Full search returning both artists and tracks for the results page."""
        results = self.sp.search(
            q=query, type="artist,track", limit=max(artist_limit, track_limit)
        )

        artists = [{
            "id": a["id"],
            "name": a["name"],
            "image": a["images"][0]["url"] if a["images"] else None,
            "followers": a["followers"]["total"],
            "genres": a.get("genres", []),
        } for a in results["artists"]["items"][:artist_limit]]

        tracks = [{
            "id": t["id"],
            "name": t["name"],
            "artists": [{"id": ar["id"], "name": ar["name"]} for ar in t["artists"]],
            "artist_names": ", ".join(ar["name"] for ar in t["artists"]),
            "album": t["album"]["name"],
            "cover": t["album"]["images"][0]["url"] if t["album"]["images"] else None,
            "preview_url": t["preview_url"],
            "duration_ms": t["duration_ms"],
            "popularity": t["popularity"],
        } for t in results["tracks"]["items"][:track_limit]]

        return {"artists": artists, "tracks": tracks}

    @ttl_cache(seconds=600)
    def artist_details(self, artist_id: str):
        artist = self.sp.artist(artist_id)
        albums = self.sp.artist_albums(artist_id, album_type="album,single", limit=50)
        return {
            "artist": {
                "id": artist["id"],
                "name": artist["name"],
                "image": artist["images"][0]["url"] if artist["images"] else None,
                "followers": artist["followers"]["total"],
                "genres": artist.get("genres", []),
            },
            "albums": [{
                "id": a["id"],
                "name": a["name"],
                "release_date": a["release_date"],
                "cover": a["images"][0]["url"] if a["images"] else None,
                "total_tracks": a["total_tracks"],
                "type": a["album_type"],
            } for a in albums["items"]],
        }

    def top_tracks(self, artist_id: str, artist_name: str, limit: int = 100):
        seen, results = set(), []
        offset = 0
        while len(results) < limit and offset < 1000:
            page = self.sp.search(q=f'artist:"{artist_name}"', type="track", limit=50, offset=offset)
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

    @ttl_cache(seconds=600)
    def album_details(self, album_id: str):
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
            } for t in album["tracks"]["items"]],
        }