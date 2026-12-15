"""A synthetic encrypted collection through to paired phone audio."""

from types import SimpleNamespace
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from backend.database import get_db
from backend.device_listener import build_app
from backend.device_pairing import DeviceRegistry, PairingRequests, TOKEN_HEADER
from backend.onboarding import rekordbox_import as onboarding
from tests.test_onboarding_rekordbox_import import build_rb_library


@pytest.fixture
def pioneer(tmp_path, monkeypatch):
    monkeypatch.setenv("APPDATA", str(tmp_path))
    monkeypatch.setenv("MANADJ_DATA_DIR", str(tmp_path / "user"))
    monkeypatch.setattr(onboarding, "_snapshots", {})
    monkeypatch.setattr(
        onboarding,
        "get_config",
        lambda: SimpleNamespace(database=SimpleNamespace(rekordbox_path=None)),
    )
    monkeypatch.setattr("pyrekordbox.config.get_config", lambda *args: None)
    return tmp_path / "Pioneer"


def configure_library(pioneer, path):
    settings = pioneer / "rekordbox6"
    settings.mkdir(parents=True)
    root = ElementTree.Element("PROPERTIES")
    ElementTree.SubElement(root, "VALUE", name="masterDbDirectory", val=str(path))
    ElementTree.ElementTree(root).write(settings / "rekordbox3.settings")


def test_default_collection_and_disconnected_drive(pioneer):
    default = pioneer / "rekordbox"
    default.mkdir(parents=True)
    (default / "master.db").touch()
    assert onboarding.detect_rekordbox_library() == default
    configure_library(pioneer, pioneer / "unplugged")
    assert onboarding.detect_rekordbox_library() is None


def test_import_to_paired_phone(pioneer, db, tmp_path, monkeypatch):
    from pyrekordbox.db6 import Rekordbox6Database

    drive = tmp_path / "Music Drive"
    lib, files = build_rb_library(drive)
    configure_library(pioneer, lib)
    # Create the test collection using the same encrypted driver as the app.
    master = lib / "master.db"
    plain = master.rename(drive / "plain.db")
    master.touch()
    monkeypatch.setattr("pyrekordbox.db6.database.get_rekordbox_pid", lambda: None)
    with Rekordbox6Database(path=master, db_dir=lib) as encrypted:
        raw = encrypted.engine.raw_connection()
        try:
            cursor = raw.driver_connection.cursor()
            cursor.execute("ATTACH DATABASE ? AS fixture KEY ''", (str(plain),))
            cursor.execute("SELECT sqlcipher_export('main', 'fixture')").fetchall()
            cursor.close()
        finally:
            raw.close()
            encrypted.engine.dispose()
    original = master.read_bytes()
    assert original and not original.startswith(b"SQLite format")
    found = onboarding.detect_rekordbox_library()
    assert found == lib
    with onboarding.open_snapshot_db(found) as snapshot:
        assert onboarding.preview_import(db, snapshot).tracks_importable == 2
        assert onboarding.run_import(db, snapshot).tracks_imported == 2
    assert master.read_bytes() == original

    pairing = PairingRequests(DeviceRegistry(lambda: tmp_path / "devices.json"))
    app = build_app(lambda: "ABCDE-FGHJK", pairing)
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as phone:
        ticket = phone.post(
            "/api/device-pair/request", json={"device_id": "iphone-1234", "device_name": "iPhone"}
        ).json()
        assert pairing.pending()[0].match_code == ticket["match_code"]
        pairing.decide(ticket["id"], approve=True)
        token = phone.get(f"/api/device-pair/request/{ticket['id']}").json()["token"]
        phone.headers[TOKEN_HEADER] = token
        tracks = phone.get("/api/device-sync/snapshot").json()["tracks"]
        assert len(tracks) == 2
        track = next(t for t in tracks if t["title"] == "Track One")
        assert track["hot_cues"] and track["grid"] and track["audio_rev"]
        audio = phone.get(f"/api/device-sync/tracks/{track['id']}/audio")
        assert audio.content == files["t1"].read_bytes()
