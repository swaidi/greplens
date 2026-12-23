"""Where the online providers' keys are kept: Windows Credential Manager, or the Linux system keyring.

Linux without a keyring keeps them in a file only this user can open, which is not encrypted; storage() says which
applies, so the interface can tell the user. Keys in that file move to the keyring once there is one.

get() never shows a window. It raises KeyringLocked when the key is in a locked keyring: call unlock(), then try again.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import threading

from . import keyring_linux
from .config import data_dir
from .keyring_linux import KeyringLocked

log = logging.getLogger("greplens.keystore")

TARGET = "GrepLens/{name}"


def _file():
    return data_dir() / "secrets.json"


if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    class _CREDENTIAL(ctypes.Structure):
        _fields_ = [("Flags", wintypes.DWORD), ("Type", wintypes.DWORD), ("TargetName", wintypes.LPWSTR),
                    ("Comment", wintypes.LPWSTR), ("LastWritten", wintypes.FILETIME),
                    ("CredentialBlobSize", wintypes.DWORD), ("CredentialBlob", ctypes.POINTER(ctypes.c_byte)),
                    ("Persist", wintypes.DWORD), ("AttributeCount", wintypes.DWORD), ("Attributes", ctypes.c_void_p),
                    ("TargetAlias", wintypes.LPWSTR), ("UserName", wintypes.LPWSTR)]

    _adv = ctypes.WinDLL("advapi32", use_last_error=True)
    _adv.CredWriteW.argtypes = [ctypes.POINTER(_CREDENTIAL), wintypes.DWORD]
    _adv.CredReadW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.POINTER(_CREDENTIAL))]
    _adv.CredDeleteW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD]
    _adv.CredFree.argtypes = [ctypes.c_void_p]
    _GENERIC, _LOCAL_MACHINE = 1, 2

    def get(name: str) -> str | None:
        ptr = ctypes.POINTER(_CREDENTIAL)()
        if not _adv.CredReadW(TARGET.format(name=name), _GENERIC, 0, ctypes.byref(ptr)):
            return None
        try:
            cred = ptr.contents
            return ctypes.string_at(cred.CredentialBlob, cred.CredentialBlobSize).decode("utf-16-le")
        finally:
            _adv.CredFree(ptr)

    def put(name: str, value: str) -> None:
        blob = value.encode("utf-16-le")
        buf = (ctypes.c_byte * len(blob)).from_buffer_copy(blob)
        cred = _CREDENTIAL(Type=_GENERIC, TargetName=TARGET.format(name=name), CredentialBlobSize=len(blob),
                           CredentialBlob=ctypes.cast(buf, ctypes.POINTER(ctypes.c_byte)), Persist=_LOCAL_MACHINE,
                           UserName="GrepLens")
        if not _adv.CredWriteW(ctypes.byref(cred), 0):
            raise OSError(ctypes.get_last_error(), "Windows could not save the key.")

    def delete(name: str) -> None:
        _adv.CredDeleteW(TARGET.format(name=name), _GENERIC, 0)

    def storage() -> str:
        return "windows"

    def unlock() -> bool:
        return True

else:
    _lock = threading.RLock()
    _known: dict[str, str] = {}   # keys read since the app started, so the keyring is not asked for every request
    _moved = False                # the file was dealt with (or there is no open keyring yet)

    def _load() -> dict:
        try:
            values = json.loads(_file().read_text(encoding="utf-8"))
            return values if isinstance(values, dict) else {}
        except (OSError, ValueError):
            return {}

    def _save(values: dict) -> None:
        if not values:
            _file().unlink(missing_ok=True)
            return
        part = _file().with_suffix(".part")
        part.unlink(missing_ok=True)
        with open(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as fh:
            json.dump(values, fh)
        os.replace(part, _file())

    def _move_to_keyring() -> None:
        """Move keys from the file into an open keyring. Each is read back first; the file goes only when all are safe."""
        global _moved
        if _moved:
            return
        _moved = True
        values = _load()
        if not values or keyring_linux.state() != "open":
            return
        try:
            for name, value in values.items():
                keyring_linux.put(name, value)
        except (LookupError, OSError, KeyringLocked) as exc:
            log.warning("keys stay in the file, the keyring did not take them: %r", exc)
            return
        _save({})
        log.info("moved %d key(s) from the file to the system keyring", len(values))

    def get(name: str) -> str | None:
        with _lock:
            if name in _known:
                return _known[name]
            _move_to_keyring()
            value = _load().get(name) or keyring_linux.get(name)
            if value:
                _known[name] = value
            return value

    def put(name: str, value: str) -> None:
        try:
            keyring_linux.put(name, value)   # may wait for the user, so not under the lock
        except LookupError:
            with _lock:
                _save({**_load(), name: value})
        else:
            with _lock:
                _save({k: v for k, v in _load().items() if k != name})
        _known[name] = value

    def delete(name: str) -> None:
        keyring_linux.delete(name)
        with _lock:
            _save({k: v for k, v in _load().items() if k != name})
            _known.pop(name, None)

    def storage() -> str:
        """"keyring", or "file" when there is no keyring or keys still wait in the file."""
        with _lock:
            _move_to_keyring()
            return "file" if _load() or keyring_linux.state() == "none" else "keyring"

    def unlock() -> bool:
        """Ask the user to unlock the keyring, in the system's own window."""
        global _moved
        done = keyring_linux.unlock()
        _moved = _moved and not done  # an open keyring can take the keys that still wait in the file
        return done
