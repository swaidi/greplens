"""Keys on Linux. The first part uses a stand-in keyring; the last uses the real one, and only runs when asked:
    GREPLENS_TEST_KEYRING=1 dbus-run-session -- python -m pytest -q tests/test_keyring.py
Without dbus-run-session it would use your own keyring.
"""
import json
import os
import shutil
import stat
import subprocess
import sys

import pytest

os.environ["GREPLENS_TEST"] = "1"
pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="Windows keeps keys in Credential Manager")

from greplens import keyring_linux, keystore, online  # noqa: E402


class Keyring:
    """Stands in for keyring_linux: a keyring that can be absent, locked, or lose what it is given."""
    def __init__(self, state="open", unlocks=True, loses=()):
        self.now, self.unlocks, self.loses, self.items, self.windows = state, unlocks, loses, {}, 0

    def state(self):
        return self.now

    def unlock(self):
        self.windows += 1
        if self.now == "locked" and self.unlocks:
            self.now = "open"
        return self.now == "open"

    def get(self, name):
        if self.now == "locked" and name in self.items:
            raise keyring_linux.KeyringLocked
        return None if self.now == "none" else self.items.get(name)

    def put(self, name, value):
        if self.now == "none":
            raise LookupError
        if self.now == "locked" and not self.unlock():
            raise keyring_linux.KeyringLocked
        if name in self.loses:
            raise OSError("not kept")
        self.items[name] = value

    def delete(self, name):
        if name in self.items and self.now == "locked" and not self.unlock():
            raise keyring_linux.KeyringLocked
        self.items.pop(name, None)


@pytest.fixture
def start(monkeypatch, tmp_path):
    """start(keyring, file) = GrepLens starting with this keyring and these keys in the file."""
    def go(keyring, file=None):
        monkeypatch.setattr(keystore, "_file", lambda: tmp_path / "secrets.json")
        monkeypatch.setattr(keystore, "_known", {})
        monkeypatch.setattr(keystore, "_moved", False)
        for name in ("state", "unlock", "get", "put", "delete"):
            monkeypatch.setattr(keyring_linux, name, getattr(keyring, name))
        if file is not None:
            (tmp_path / "secrets.json").write_text(json.dumps(file))
        return tmp_path / "secrets.json"
    return go


def test_keys_move_from_the_file(start):
    ring = Keyring()
    file = start(ring, {"openai": "sk-1", "gemini": "AIza2"})
    assert keystore.get("openai") == "sk-1"
    assert ring.items == {"openai": "sk-1", "gemini": "AIza2"} and not file.exists()
    assert keystore.storage() == "keyring" and ring.windows == 0


def test_the_file_stays_when_one_key_is_not_kept(start):
    ring = Keyring(loses=("gemini",))
    file = start(ring, {"openai": "sk-1", "gemini": "AIza2"})
    assert keystore.get("gemini") == "AIza2" and keystore.get("openai") == "sk-1"
    assert json.loads(file.read_text()) == {"openai": "sk-1", "gemini": "AIza2"} and keystore.storage() == "file"


def test_without_a_keyring_the_file_is_used_and_private(start):
    file = start(Keyring("none"))
    keystore.put("openai", "sk-1")
    assert keystore.get("openai") == "sk-1" and keystore.storage() == "file"
    assert stat.S_IMODE(file.stat().st_mode) == 0o600 and list(file.parent.iterdir()) == [file]
    keystore.delete("openai")
    assert keystore.get("openai") is None and not file.exists()


def test_a_locked_keyring_never_falls_back_to_the_file(start):
    ring = Keyring("locked", unlocks=False)
    file = start(ring)
    with pytest.raises(keystore.KeyringLocked):
        keystore.put("openai", "sk-1")
    assert not file.exists()


def test_keys_wait_in_the_file_until_the_keyring_is_unlocked(start):
    ring = Keyring("locked")
    file = start(ring, {"openai": "sk-1"})
    assert keystore.get("openai") == "sk-1" and keystore.storage() == "file" and ring.windows == 0
    assert keystore.unlock() and keystore.storage() == "keyring"
    assert ring.items == {"openai": "sk-1"} and not file.exists()


def test_a_damaged_file_is_left_alone(start):
    file = start(Keyring())
    file.write_text("{broken")
    assert keystore.get("openai") is None and file.read_text() == "{broken"


def test_online_ai_with_a_locked_keyring(start, monkeypatch):
    from greplens.config import load_settings, save_settings
    before = {k: load_settings().get(k) for k in ("online", "ai_source")}
    save_settings({"online": {"provider": "openai", "models": {"fast": "m"}}, "ai_source": "online"})
    online.set_workspace(None)
    try:
        ring = Keyring("locked", unlocks=False)
        ring.items["openai"] = "sk-123456789012345"
        start(ring)
        shown = online.status()  # looking opens no window, and does not claim that the key is gone
        assert shown["jobs"]["fast"]["provider"] == "openai" and shown["connections"][0]["key_locked"] and ring.windows == 0
        with pytest.raises(online.OnlineError, match="locked"):  # it says so, and does not quietly use another AI
            online.target("fast")
        with pytest.raises(online.OnlineError, match="not removed"):
            online.disconnect()
        assert load_settings()["online"]["provider"] == "openai"
        ring.unlocks = True
        assert online.target("fast")["key"] == "sk-123456789012345"
        assert online.disconnect()["connections"] == [] and ring.items == {}
    finally:
        save_settings(before)
        online.last_error.clear()


@pytest.mark.skipif(not (os.environ.get("GREPLENS_TEST_KEYRING") and shutil.which("gnome-keyring-daemon")),
                    reason="needs a keyring made for this test")
def test_the_real_keyring(monkeypatch, tmp_path):
    subprocess.run(["gnome-keyring-daemon", "--unlock", "--components=secrets"], input=b"test", check=True,
                   env={**os.environ, "HOME": str(tmp_path), "XDG_DATA_HOME": str(tmp_path / "data"), "XDG_RUNTIME_DIR": str(tmp_path)},
                   stdout=subprocess.DEVNULL)
    file = tmp_path / "secrets.json"
    file.write_text(json.dumps({"openai": "sk-1", "gemini": "مفتاح"}), encoding="utf-8")
    monkeypatch.setattr(keystore, "_file", lambda: file)
    monkeypatch.setattr(keystore, "_known", {})
    monkeypatch.setattr(keystore, "_moved", False)
    assert keyring_linux.state() == "open"
    assert keystore.get("openai") == "sk-1" and not file.exists() and keystore.storage() == "keyring"
    keystore._known.clear()  # as after a restart
    assert keystore.get("gemini") == "مفتاح" and keystore.get("anthropic") is None
    keystore.put("openai", "sk-2")  # replaced, not added twice
    keystore._known.clear()
    assert keystore.get("openai") == "sk-2"
    stored = b"".join(p.read_bytes() for p in (tmp_path / "data").rglob("*") if p.is_file())
    assert stored and b"sk-2" not in stored  # encrypted on disk

    import secretstorage
    connection = secretstorage.dbus_init()
    collection = secretstorage.get_collection_by_alias(connection, "default")
    collection.lock()
    keystore._known.clear()
    assert keyring_linux.state() == "locked"
    with pytest.raises(keystore.KeyringLocked):
        keystore.get("openai")
    connection.close()
