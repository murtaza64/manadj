"""Stage only the allowlisted tracks for a portable manaDJ folder."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3


def stage(database, music, catalog, output):
    raw = catalog.read_bytes()
    tracks = json.loads(raw)["tracks"]
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        files = dict(db.execute("select id, filename from tracks where archived_at is null"))
    if not tracks or len(files) != len(tracks):
        raise ValueError("Catalog has changed, freeze again")
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    audio = output/'audio'
    audio.mkdir()
    for t in tracks:
        path = Path(files.pop(t['id'])).resolve(strict=True)
        if not path.is_relative_to(music.resolve(strict=True)):
            raise ValueError("Source is outside Music")
        key = t['audio_rev']
        if len(key) != 64 or any(c not in '0123456789abcdef' for c in key):
            raise ValueError("Invalid audio identity")
        target = audio/key
        if not target.exists():
            shutil.copyfile(path, target)
            with target.open('rb') as f:
                if hashlib.file_digest(f, 'sha256').hexdigest() != key:
                    raise ValueError("Audio changed during copy")
        if target.stat().st_size != t['filesize_bytes']:
            raise ValueError("Incorrect length")
    (output/'catalog.json').write_bytes(raw)
    print("Verified",len(tracks),"tracks,",len(list(audio.iterdir())),"objects")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('database','music','catalog','output'):
        parser.add_argument(arg,type=Path)
    stage(**vars(parser.parse_args()))
