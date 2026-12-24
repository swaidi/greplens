"""Online AI with the user's own key: what may go online, the provider for each job, and this month's use.
How each provider works is in providers.py.

Only answering, reviewing, translating and the document tools go online; document search (embeddings)
always stays on this computer. A workspace marked "Keep on this computer" never goes online.
"""
from __future__ import annotations

import contextvars
import os
import re
import time
from datetime import datetime
from urllib.parse import urlsplit

from . import address, keystore, providers
from .config import FAKE_AI, load_settings, save_settings
from .providers import OnlineError

# rough prices in US dollars per million tokens (input, output), by model family; shown as "about"
PRICES = [
    (r"gpt-oss", None),  # an open model: each provider has its own price
    (r"claude.*haiku", (1.0, 5.0)), (r"claude.*sonnet", (2.0, 10.0)), (r"claude.*opus", (5.0, 25.0)),
    (r"gpt.*nano", (0.05, 0.4)), (r"gpt.*mini", (0.25, 2.0)), (r"gpt", (1.25, 10.0)),
    (r"gemini.*flash.*lite", (0.1, 0.4)), (r"gemini.*flash", (0.3, 2.5)), (r"gemini.*pro", (1.25, 10.0)),
]

_UNSET = "<unset>"  # no set_workspace() call on this path yet: tests fail on it, and the app stays on this computer
_workspace: contextvars.ContextVar[str | None] = contextvars.ContextVar("greplens_workspace", default=_UNSET)
last_error: dict = {}


def set_workspace(workspace_id: str | None) -> None:
    _workspace.set(workspace_id)


JOBS = ("fast", "review")  # Questions and Reviews (GLOSSARY.md: Job)


def config() -> dict:
    """{"jobs": {job: provider or "local"}, "connections": {provider: {"models", "available"}}}.
    A custom address also has "base", and "no_key" when it needs none.

    Before 0.4.0 one provider did both jobs, stored as "provider", "models" and "available". Those settings are read as
    one connection. They are still written when they say the same as "jobs", so that an older version keeps working.
    """
    saved = load_settings().get("online") or {}
    connections = {k: v for k, v in (saved.get("connections") or {}).items() if k in providers.PROVIDERS}
    jobs = saved.get("jobs") or {}
    if (only := saved.get("provider")) in providers.PROVIDERS:
        connections[only] = {**connections.get(only, {}), "models": saved.get("models") or {}, "available": saved.get("available") or []}
        jobs = {job: only for job in JOBS}
    return {"jobs": {job: jobs.get(job) if jobs.get(job) in connections else "local" for job in JOBS}, "connections": connections}


_BEFORE_040 = {"anthropic", "openai", "gemini", "openrouter"}


def custom_host() -> str:
    """The host of the user's custom address, or ""."""
    saved = (load_settings().get("online") or {}).get("connections") or {}
    return urlsplit((saved.get("custom") or {}).get("base") or "").hostname or ""


def _save(jobs: dict, connections: dict, **more) -> None:
    # An older version sends both jobs to its one provider. When the user chose otherwise it must find none, and stay local.
    only = jobs["fast"] if jobs["fast"] == jobs["review"] and jobs["fast"] in _BEFORE_040 else None
    older = {"provider": only, **connections[only]} if only else {}
    save_settings({"online": {**older, "jobs": jobs, "connections": connections}, **more})


LOCKED = ("Your key is in the system keyring, which is locked. Unlock it when your computer asks, then try again. "
          "You can also use the AI on this computer.")


def _key(provider: str) -> str | None:
    """The provider's key, asking the user to unlock the keyring when needed (Linux)."""
    try:
        return keystore.get(provider)
    except keystore.KeyringLocked:
        pass
    try:
        if keystore.unlock():
            return keystore.get(provider)
    except keystore.KeyringLocked:
        pass
    _remember_error(LOCKED)
    raise OnlineError(LOCKED)


def status() -> dict:
    """What the interface shows. It never opens the keyring's window: a locked key counts as connected."""
    cfg = config()
    connected = []
    for pid, conn in cfg["connections"].items():
        key, locked = None, False
        try:
            key = None if conn.get("no_key") else keystore.get(pid)
        except keystore.KeyringLocked:
            locked = True
        if key or locked or conn.get("no_key"):
            p = providers.PROVIDERS[pid]
            connected.append({"id": pid, "name": providers.label(pid, conn.get("base", "")), "address": conn.get("base", ""), "tested": p.tested, "key_hint": _hint(key), "key_locked": locked,
                              "models": conn["models"], "available_models": conn["available"], "jobs": [job for job in JOBS if cfg["jobs"][job] == pid]})
    settings = load_settings()
    source = settings.get("ai_source", "local")
    names = {c["id"]: c["name"] for c in connected}
    chosen = list(dict.fromkeys(p for p in cfg["jobs"].values() if p in names))
    return {
        "source": source,
        # what each job uses now; with source "local" that is this computer, and "providers_chosen" waits to be used again
        "jobs": {job: _job(cfg, job, names, source) for job in JOBS},
        "providers_chosen": chosen,
        "local_models": {job: _local_model(settings, job) for job in JOBS},
        "connections": connected,
        "key_storage": keystore.storage(),  # windows | keyring | file (not encrypted)
        "usage": usage(),
        "last_error": last_error if last_error and time.time() - last_error.get("at", 0) < 600 else None,
        "providers": providers.for_interface(),
    }


def _job(cfg: dict, job: str, names: dict, source: str) -> dict:
    provider = cfg["jobs"][job]
    if source != "online" or provider not in names:
        return {"provider": "local", "name": None, "model": None}
    models = cfg["connections"][provider]["models"]
    return {"provider": provider, "name": names[provider], "model": models.get(job) or models.get("fast")}


def _local_model(settings: dict, job: str) -> str | None:
    models = settings.get("models") or {}
    found = models.get(job) or models.get("fast")
    return os.path.splitext(os.path.basename(found["path"]))[0] if found else None


def _hint(key: str | None) -> str:
    return f"{key[:7]}…{key[-4:]}" if key and len(key) > 14 else ""


def target(role: str) -> dict | None:
    """The online service to use for this role, or None to use this computer.

    "write" is the last step of Create output. It goes where Questions go, because one output must not be spread over two
    services, and it uses that service's stronger model.
    """
    if role == "embed":
        return None
    ws = _workspace.get()
    if ws is _UNSET:
        if os.environ.get("GREPLENS_TEST"):
            raise RuntimeError("online.target() reached without online.set_workspace(): a workspace kept on this "
                               "computer could be sent online from this path")
        return None  # in the app: an unknown workspace may be a private one, so stay on this computer
    if load_settings().get("ai_source") != "online":
        return None
    if ws:
        from . import db
        row = db.get("workspaces", ws)
        if not row or row.get("local_only"):
            return None
    cfg = config()
    provider = cfg["jobs"]["fast" if role == "write" else role]
    if provider == "local":
        return None
    conn = cfg["connections"][provider]
    key = "" if conn.get("no_key") else _key(provider)
    if not key and not conn.get("no_key"):
        return None
    models = conn["models"]
    model = models.get("review" if role == "write" else role) or models.get("fast")
    return {"provider": provider, "key": key, "model": model, "base": conn.get("base", "")} if model else None


# ---------------------------------------------------------------- connecting a key

def _log(message: str) -> None:
    """Steps of connecting and calling the service (never the key itself), in logs/online.log."""
    try:
        from .config import data_dir
        with open(data_dir() / "logs" / "online.log", "a", encoding="utf-8") as fh:
            fh.write(f"{datetime.now():%Y-%m-%d %H:%M:%S}  {message}\n")
    except OSError:
        pass


def check_address(text: str) -> dict:
    """The exact address a custom provider would have, for the user to confirm. It is not contacted yet."""
    try:
        base = address.clean(text)
        return {"address": base, "network": address.network(urlsplit(base).hostname or "")}
    except address.BadAddress as exc:
        raise OnlineError(str(exc)) from None


def connect(key: str, provider: str | None = None, *, base: str = "", confirmed: str = "", model: str = "") -> dict:
    """Check a key, choose good models for each job, and save the key securely.

    The first provider gets both jobs at once. A further one waits until the user chooses it: connecting it must not
    change where documents go.
    """
    key = re.sub(r"\s+", "", key or "")
    found = providers.candidates(key)
    own = provider in providers.PROVIDERS and providers.PROVIDERS[provider].own_address
    if own:
        base = check_address(base)["address"]
        if confirmed != base:
            raise OnlineError("Confirm the exact address first.")
        if known := providers.detect(key):
            raise OnlineError(f"This key is for {providers.PROVIDERS[known].name}. It was not sent to the custom address.")
        found = []
    else:
        base = ""
    if not key and not own:
        raise OnlineError("Paste your key first.")
    if not provider and len(found) > 1:
        raise OnlineError(f"Choose the service first: keys from {' and '.join(providers.PROVIDERS[f].name for f in found)} look alike.")
    provider = provider or providers.detect(key)
    if provider not in providers.PROVIDERS:
        raise OnlineError("GrepLens can't tell which service this key is from. Choose the service, then paste the key again.")
    if found and provider not in found:
        raise OnlineError(f"This key is for {providers.PROVIDERS[found[0]].name}, not {providers.PROVIDERS[provider].name}. "
                          "Choose that service, or paste the other key.")
    _log(f"connect: {provider}, key of {len(key)} characters")
    try:
        if FAKE_AI:
            available = ["fake-fast", "fake-review"]
            models = {"fast": "fake-fast", "review": "fake-review"}
        else:
            _log("connect: asking the service for its models")
            try:
                available = providers.list_models(provider, key, base)
            except OnlineError:
                if not model:
                    raise
                available = []
            if model and model not in available:
                available.insert(0, model)
            _log(f"connect: {len(available)} models listed")
            models = {"fast": model, "review": model} if model else providers.choose(provider, available)
            _log(f"connect: chose {models}; sending a test question")
            _try_chat(provider, key, models["fast"], base)
            _log("connect: test question answered")
        _log("connect: saving the key")
        try:
            if key:
                keystore.put(provider, key)
            elif keystore.get(provider):  # an earlier address needed a key, this one does not
                keystore.delete(provider)
        except keystore.KeyringLocked:
            raise OnlineError("The key works, but it was not saved, because the system keyring is locked. "
                              "Connect again, and unlock the keyring when your computer asks.") from None
        _log("connect: key saved")
    except OnlineError as exc:
        _log(f"connect: stopped: {exc}")
        raise
    except Exception as exc:
        _log(f"connect: failed: {exc!r}")
        raise OnlineError(f"GrepLens could not finish connecting: {exc}") from exc
    cfg = config()
    first = not status()["connections"] and provider not in cfg["jobs"].values()
    cfg["connections"][provider] = {"models": models, "available": available[:200],
                                    **({"base": base} if own else {}), **({"no_key": True} if own and not key else {})}
    if first:
        _save({job: provider for job in JOBS}, cfg["connections"], ai_source="online")
    else:
        _save(cfg["jobs"], cfg["connections"])
    last_error.clear()
    return status()


def use(provider: str) -> dict:
    """Send both jobs to this connected provider."""
    cfg = config()
    if provider not in cfg["connections"]:
        raise OnlineError("Connect this service first.")
    _save({job: provider for job in JOBS}, cfg["connections"], ai_source="online")
    last_error.clear()
    return status()


def set_job(job: str, provider: str, model: str | None = None) -> dict:
    """Choose who does one job: "local" or a connected provider, and which of its models. The other job stays where it is."""
    cfg = config()
    if job not in JOBS or (provider != "local" and provider not in cfg["connections"]):
        raise OnlineError("Connect this service first.")
    # while everything runs on this computer, the other job does too: an earlier choice for it must not come back unseen
    jobs = cfg["jobs"] if load_settings().get("ai_source") == "online" else {j: "local" for j in JOBS}
    jobs = {**jobs, job: provider}
    if provider != "local" and model:
        conn = cfg["connections"][provider]
        if model not in conn["available"]:
            raise OnlineError("This service does not offer that model.")
        conn["models"] = {**conn["models"], job: model}
    _save(jobs, cfg["connections"], ai_source="online" if any(p != "local" for p in jobs.values()) else "local")
    last_error.clear()
    return status()


def disconnect(provider: str | None = None) -> dict:
    """Remove a provider and its key. Its jobs move to the AI on this computer, not to another provider."""
    cfg = config()
    provider = provider or next((p for p in cfg["jobs"].values() if p != "local"), "")
    if provider in cfg["connections"]:
        try:
            keystore.delete(provider)
        except keystore.KeyringLocked:
            raise OnlineError("The key was not removed, because the system keyring is locked. "
                              "Try again, and unlock the keyring when your computer asks.") from None
        del cfg["connections"][provider]
        jobs = {job: "local" if p == provider else p for job, p in cfg["jobs"].items()}
        _save(jobs, cfg["connections"], **({} if any(p != "local" for p in jobs.values()) else {"ai_source": "local"}))
    return status()


def _try_chat(provider: str, key: str, model: str, base: str) -> None:
    """A tiny request, so a key without credit is found now rather than in the middle of a review."""
    providers.send(provider, key, model, [{"role": "user", "content": "Reply with the word OK."}], max_tokens=20, temperature=0, base=base)


# ---------------------------------------------------------------- calling the service

def chat(t: dict, role: str, messages: list[dict], *, max_tokens: int, temperature: float, json_mode: bool) -> str:
    try:
        text, usage_in, usage_out = providers.send(t["provider"], t["key"], t["model"], messages, max_tokens=max_tokens,
                                                   temperature=temperature, json_mode=json_mode, base=t.get("base", ""))
    except OnlineError as exc:
        _remember_error(str(exc))
        raise
    _record(t["model"], usage_in, usage_out, known_price=not t.get("base"))
    last_error.clear()
    return text


def _remember_error(message: str) -> None:
    from . import engine
    local = bool(load_settings().get("models", {}).get("fast")) and bool(engine.server_binary())
    last_error.update(message=message, at=time.time(), can_use_local=local)


# ---------------------------------------------------------------- usage this month

def _price(model: str) -> tuple[float, float] | None:
    for pattern, price in PRICES:
        if re.search(pattern, model, re.I):
            return price
    return None


def _record(model: str, tokens_in: int, tokens_out: int, known_price: bool = True) -> None:
    month = datetime.now().strftime("%Y-%m")
    all_usage = load_settings().get("ai_usage", {})
    u = all_usage.get(month, {"input": 0, "output": 0, "cost": 0.0, "requests": 0, "unpriced": 0})
    price = _price(model) if known_price else None
    u["input"] += tokens_in
    u["output"] += tokens_out
    u["requests"] += 1
    if price:
        u["cost"] = round(u["cost"] + (tokens_in * price[0] + tokens_out * price[1]) / 1_000_000, 4)
    else:
        u["unpriced"] = u.get("unpriced", 0) + 1
    all_usage = {k: v for k, v in all_usage.items() if k >= (datetime.now().replace(day=1).strftime("%Y-%m"))[:4]}
    all_usage[month] = u
    save_settings({"ai_usage": all_usage})


def usage() -> dict:
    month = datetime.now().strftime("%Y-%m")
    return load_settings().get("ai_usage", {}).get(month, {"input": 0, "output": 0, "cost": 0.0, "requests": 0, "unpriced": 0})
