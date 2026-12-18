"""Freeze a portable music catalog. Local-only, database opened read-only."""
import argparse
import csv
import json
from pathlib import Path
from backend.portable_library import portable_library


def freeze(database, music, verified, output):
    snapshot, paths, unique = portable_library(database, music)
    with verified.open() as f:
        known = {r["Local SHA-256"]: int(r["Bytes"]) for r in csv.DictReader(f)
                 if r["R2 key"] == "original-audio/sha256/" + r["Local SHA-256"]}
    pending = {k:v for k,v in paths.items() if known.get(k) != unique[k]}
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    for name, data in [('catalog.json', snapshot), ('local-only-missing.json', pending)]:
        (output/name).write_text(json.dumps(data, ensure_ascii=False, allow_nan=False))
    print(len(snapshot['tracks']), 'tracks,', len(unique), 'unique audio files,',
          sum(unique.values()), 'bytes,', len(pending), 'outside audit,',
          sum(unique[d] for d in pending), 'bytes outside audit')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("database", "music", "verified", "output"):
        parser.add_argument(arg, type=Path)
    freeze(**vars(parser.parse_args()))
