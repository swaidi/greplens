"""The Linux system keyring (Secret Service: GNOME Keyring, KWallet, KeePassXC), for GrepLens's own keys only.

Only unlock(), put() and delete() may show the system's password window; the others never do. A keyring that does not
answer is treated as absent, so it cannot hold up the app.
"""
from __future__ import annotations

import logging
import os
import sys
import threading

log = logging.getLogger("greplens.keyring")
QUICK, WITH_WINDOW = 8, 120  # seconds to wait: without and with a window the user must answer


class KeyringLocked(Exception):
    """The keyring holds the key but is locked, and the user did not unlock it."""


def _usable() -> bool:
    # tests never touch the keyring of the person running them, unless a test asks for one
    return sys.platform.startswith("linux") and (not os.environ.get("GREPLENS_TEST") or bool(os.environ.get("GREPLENS_TEST_KEYRING")))


def _run(work, seconds: float):
    """work(collection) on its own connection, for a limited time. Raises LookupError when there is no keyring."""
    out: dict = {}

    def run() -> None:
        try:
            import secretstorage
            connection = secretstorage.dbus_init()
            try:
                # the keyring that already exists: asking for a new one would open a "choose a password" window
                out["value"] = work(secretstorage.get_collection_by_alias(connection, "default"))
            finally:
                connection.close()
        except Exception as exc:  # noqa: BLE001 - reported to the caller below
            out["error"] = exc
    if not _usable():
        raise LookupError("no keyring")
    thread = threading.Thread(target=run, daemon=True, name="keyring")
    thread.start()
    thread.join(seconds)
    if "value" in out:
        return out["value"]
    error = out.get("error") or TimeoutError("the keyring did not answer")
    if isinstance(error, KeyringLocked):
        raise error
    log.info("keyring not usable: %r", error)
    raise LookupError("no keyring") from error


def _attributes(name: str) -> dict:
    return {"application": "greplens", "provider": name}


def _open(collection) -> None:
    if collection.is_locked():
        collection.unlock()
        if collection.is_locked():
            raise KeyringLocked


def state() -> str:
    """"open", "locked" or "none"."""
    try:
        return "locked" if _run(lambda c: c.is_locked(), QUICK) else "open"
    except LookupError:
        return "none"


def unlock() -> bool:
    try:
        _run(lambda c: _open(c) or True, WITH_WINDOW)
        return True
    except (LookupError, KeyringLocked):
        return False


def get(name: str) -> str | None:
    def read(collection):
        item = next(iter(collection.search_items(_attributes(name))), None)
        if item is None:
            return None
        if item.is_locked():
            raise KeyringLocked
        return item.get_secret().decode("utf-8")
    try:
        return _run(read, QUICK)
    except LookupError:
        return None


def put(name: str, value: str) -> None:
    """Save the key and read it back. Raises LookupError without a keyring, OSError when it was not kept."""
    def write(collection):
        _open(collection)
        collection.create_item(f"GrepLens key: {name}", _attributes(name), value.encode("utf-8"), replace=True)
        return True
    _run(write, WITH_WINDOW)
    if get(name) != value:
        raise OSError("The system keyring did not keep the key.")


def delete(name: str) -> None:
    def remove(collection):
        items = list(collection.search_items(_attributes(name)))
        if items:
            _open(collection)
        for item in items:
            item.delete()
        return True
    try:
        _run(remove, WITH_WINDOW)
    except LookupError:
        pass
