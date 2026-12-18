"""Install a verified invite into an empty personal library exactly once."""
from datetime import datetime
from hashlib import file_digest
import json
from pathlib import Path
from sqlalchemy import text
from . import models as m

CATALOG = "99a6bca1b48e9afa38fbc0186eff67d2ac96cf2c548a10e9a646f28be4b587ff"


def install(db, folder: Path):
    manifest = folder / "catalog.json"
    with manifest.open("rb") as src:
        if file_digest(src, "sha256").hexdigest() != CATALOG:
            raise ValueError("Unexpected catalog")
        src.seek(0)
        catalog = json.load(src)
    # All filenames and hashes are covered by the pinned manifest.
    tracks = []
    for t in catalog["tracks"]:
        path = folder / t["file_name"]
        if path.is_symlink() or path.stat().st_size != t["filesize_bytes"]:
            raise ValueError("Incomplete download")
        with path.open("rb") as stream:
            if file_digest(stream, "sha256").hexdigest() != t["audio_rev"]:
                raise ValueError("Damaged download")
        tracks.append(m.Track(id=t["id"], filename=str(path), bpm=t["bpm_centi"],
            cue_point_time=t["main_cue"], created_at=datetime.fromisoformat(t["date_added"]),
            **{k: t[k] for k in ("title", "artist", "key", "energy", "duration_secs", "codec", "filesize_bytes")}))
    db.execute(text("BEGIN IMMEDIATE"))
    if any(db.query(table).first() for table in (m.Track, m.TagCategory, m.Playlist)):
        raise ValueError("Library already in use")
    db.add_all(tracks)
    db.add_all(m.TagCategory(**c) for c in catalog["tag_categories"])
    db.flush()
    db.add_all(m.Tag(**t) for t in catalog["tags"])
    for p in catalog["playlists"]:
        db.add(m.Playlist(**{k: v for k, v in p.items() if k != "track_ids"}))
    db.flush()
    for p in catalog["playlists"]:
        for i, tid in enumerate(p["track_ids"]):
            db.add(m.PlaylistTrack(playlist_id=p["id"], track_id=tid, position=i))
    for t in catalog["tracks"]:
        tid = t["id"]
        db.add_all(m.TrackTag(track_id=tid, tag_id=i) for i in t["tag_ids"])
        for c in t["hot_cues"]:
            db.add(m.HotCue(track_id=tid, slot_number=c["slot"], time_seconds=c["time"],
                            label=c["label"], color=c["color"]))
        if g := t["grid"]:
            db.add(m.Beatgrid(track_id=tid, tempo_changes_json=json.dumps(g["tempo_changes"]),
                              anchor_time=g["anchor_time"], origin=g["origin"]))
        if ladder := t["metric_ladder"]:
            db.add(m.MetricLadder(track_id=tid, arities_json=json.dumps(ladder["arities"]),
                                  reset_marks_json=json.dumps(ladder["reset_marks"])))
    db.add_all(m.TrackLink(low_track_id=a, high_track_id=b) for a,b in catalog["links"])
    db.commit()
    return {"tracks": len(tracks)}


def install_managed(database):
    from .database import DB_PATH, SessionLocal
    from .data_root import db_path
    if database != DB_PATH or database.resolve() != db_path().resolve():
        raise ValueError("Unexpected database")
    with SessionLocal() as db:
        return install(db, database.parent / "reroll")
