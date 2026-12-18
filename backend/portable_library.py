"""Create an independent portable music catalog from a read-only connection."""
import hashlib
from pathlib import Path
import sqlite3
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from backend.routers.device_sync import build_snapshot


def portable_library(database, music=None):
    engine = create_engine("sqlite://", creator=lambda: sqlite3.connect(
        database.resolve().as_uri() + "?mode=ro", uri=True))
    with Session(engine) as db:
        db.execute(text("BEGIN"))
        files = dict(db.execute(text(
            "select id, filename from tracks where archived_at is null")).all())
        snapshot = build_snapshot(db)
    engine.dispose()
    # Preserve musical structure only. Exclude performance history and preferences.
    snapshot.update(takes=[], cameos=[], transitions=[], settings={})
    pending = {}
    unique = {}
    root = music.resolve(strict=True) if music else None
    for t in snapshot["tracks"]:
        path = Path(files.pop(t["id"])).resolve(strict=True)
        if (root and not path.is_relative_to(root)) or not path.is_file() or path.suffix.lower() not in {
                ".mp3", ".m4a", ".wav", ".flac", ".aif", ".aiff", ".aac", ".ogg"}:
            raise ValueError(f"Review source for track {t['id']}")
        before = path.stat()
        with path.open("rb") as src:
            digest = hashlib.file_digest(src, "sha256").hexdigest()
        after = path.stat()
        if (before.st_mtime_ns, before.st_size, before.st_ino) != (
                after.st_mtime_ns, after.st_size, after.st_ino):
            raise ValueError("Source changed during export")
        unique[digest] = after.st_size
        pending[digest] = str(path)
        t.update(file_name=f"track-{t['id']}{path.suffix.lower()}", audio_rev=digest,
                 filesize_bytes=after.st_size, preview_rev=None, waveform_rev=None, stems_rev=None)
    if files or not unique:
        raise ValueError("Incomplete snapshot")
    return snapshot, pending, unique
