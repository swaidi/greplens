"""Where skills are kept (called profiles here). Built-in ones ship with the app; the user's own stay on the device."""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from ..config import data_dir

BUILTIN = Path(__file__).with_name("builtin.json")

# A skill id becomes a file name, so it must not reach outside the profiles folder (e.g. "../settings").
_VALID_ID = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")


def _user_dir() -> Path:
    return data_dir() / "profiles"


def valid_id(pid: str) -> bool:
    return bool(_VALID_ID.match(str(pid)))


def list_profiles() -> list[dict]:
    profiles = {p["id"]: p for p in json.loads(BUILTIN.read_text(encoding="utf-8"))}
    for path in sorted(_user_dir().glob("*.json")):
        try:
            item = json.loads(path.read_text(encoding="utf-8"))
            item["builtin"] = False
            profiles[item["id"]] = item
        except (ValueError, KeyError):
            continue
    return list(profiles.values())


def get_many(ids: list[str]) -> list[dict]:
    known = {p["id"]: p for p in list_profiles()}
    chosen = [known[i] for i in ids if i in known][:3]
    return chosen or [known["general"]]


def save(profile: dict) -> dict:
    """Save a user skill. Imported skills carry their instructions in "body" and where they came from."""
    _user_dir().mkdir(parents=True, exist_ok=True)
    pid = profile.get("id") or re.sub(r"[^a-z0-9]+", "-", profile["name"].lower()).strip("-") or "custom"
    if not profile.get("id"):  # a new skill never replaces another one with the same name
        base, n = pid, 2
        while pid in {p["id"] for p in list_profiles()}:
            pid, n = f"{base}-{n}", n + 1
    item = {"id": pid, "name": profile["name"], "name_ar": profile.get("name_ar") or profile["name"],
            "persona": profile.get("persona") or f"a {profile['name'].lower()} reviewer",
            "focus": [f.strip() for f in profile.get("focus", []) if f.strip()],
            "description": (profile.get("description") or "")[:600], "body": profile.get("body") or ""}
    for key in ("source", "label", "verdict", "skipped"):
        if profile.get(key) is not None:
            item[key] = profile[key]
    item["added"] = profile.get("added") or time.time()
    path = _user_dir() / f"{pid}.json"
    if not valid_id(pid) or path.resolve().parent != _user_dir().resolve():
        raise ValueError(f"invalid skill id: {pid!r}")
    path.write_text(json.dumps(item, indent=2, ensure_ascii=False), encoding="utf-8")
    return item


def prompt_text(ids: list[str]) -> list[tuple[str, str]]:
    """(name, instructions) for skills that carry their own instructions (imported skills)."""
    known = {p["id"]: p for p in list_profiles()}
    return [(known[i]["name"], known[i]["body"]) for i in ids if i in known and known[i].get("body")]


def delete(pid: str) -> None:
    if not valid_id(pid):
        return
    path = _user_dir() / f"{pid}.json"
    if path.resolve().parent != _user_dir().resolve():
        return
    if path.exists():
        path.unlink()
