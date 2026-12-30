"""Local AI engine: runs the bundled llama.cpp server (llama-server) per model role.

Roles:
  fast   - Q&A, translation (Qwen 8B class)
  review - full document review (Qwen 14B class); falls back to `fast` when not installed
  embed  - BGE-M3 embeddings
With engine = "ollama" in settings, an existing Ollama installation is used instead.
"""
from __future__ import annotations

import atexit
import os
import shutil
import subprocess
import sys
import threading
import time

import httpx
import psutil

from .config import data_dir, load_settings, resources_dir, save_settings

PORTS = {"fast": 8711, "review": 8712, "embed": 8713}
OLLAMA_URL = "http://127.0.0.1:11434"
_procs: dict[str, subprocess.Popen] = {}
_keys: dict[int, str] = {}        # port -> the private key of the engine on it (new on every start)
_last_used: dict[str, float] = {}  # role -> when it was last asked something
_busy: dict[str, int] = {}         # role -> requests in progress (an engine is never stopped while busy)
# Re-entrant: the idle-stop holds it across its check-and-stop so a request cannot become busy in between.
_lock = threading.RLock()
_job = None  # Windows job object: engine processes end automatically when the back end ends


def _tie_to_backend(proc: subprocess.Popen) -> None:
    """On Windows, put the engine in a job object that is closed (and its processes killed) when
    this back end exits for any reason, including End task in Task Manager."""
    global _job
    if sys.platform != "win32":
        return
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

        class IO_COUNTERS(ctypes.Structure):
            _fields_ = [(n, ctypes.c_ulonglong) for n in ("ReadOperationCount", "WriteOperationCount",
                        "OtherOperationCount", "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]

        class BASIC_LIMIT(ctypes.Structure):
            _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                        ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                        ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                        ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]

        class EXTENDED_LIMIT(ctypes.Structure):
            _fields_ = [("BasicLimitInformation", BASIC_LIMIT), ("IoInfo", IO_COUNTERS),
                        ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                        ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

        kernel32.CreateJobObjectW.restype = wintypes.HANDLE
        kernel32.OpenProcess.restype = wintypes.HANDLE
        if _job is None:
            job = kernel32.CreateJobObjectW(None, None)
            info = EXTENDED_LIMIT()
            info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not kernel32.SetInformationJobObject(wintypes.HANDLE(job), 9, ctypes.byref(info), ctypes.sizeof(info)):
                return
            _job = job
        handle = kernel32.OpenProcess(0x0100 | 0x0001, False, proc.pid)  # PROCESS_SET_QUOTA | PROCESS_TERMINATE
        if handle:
            kernel32.AssignProcessToJobObject(wintypes.HANDLE(_job), wintypes.HANDLE(handle))
            kernel32.CloseHandle(wintypes.HANDLE(handle))
    except Exception:
        pass  # the engine still stops when the app closes normally


class EngineError(RuntimeError):
    pass


def native_arm64() -> bool:
    """True on Windows on ARM (e.g. Snapdragon), even when GrepLens itself runs as an x64 app under emulation."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        process, native = ctypes.c_ushort(), ctypes.c_ushort()
        k32 = ctypes.windll.kernel32
        if k32.IsWow64Process2(k32.GetCurrentProcess(), ctypes.byref(process), ctypes.byref(native)):
            return native.value == 0xAA64  # IMAGE_FILE_MACHINE_ARM64
    except (AttributeError, OSError):
        pass
    return False


def _arm_failed() -> bool:
    return bool(load_settings().get("arm64_engine_failed"))


def server_binary() -> str | None:
    exe = "llama-server.exe" if sys.platform == "win32" else "llama-server"
    folders = ["engine-arm64", "engine"] if native_arm64() and not _arm_failed() else ["engine"]
    bundled = [str(base / f / exe) for f in folders for base in (resources_dir(), resources_dir().parent)]
    for candidate in (os.environ.get("GREPLENS_LLAMA_SERVER", ""), *bundled):
        if candidate and os.path.isfile(candidate):
            return candidate
    return shutil.which("llama-server")


def threads() -> int:
    configured = int(load_settings().get("threads") or 0)
    return configured or max(1, psutil.cpu_count(logical=False) or os.cpu_count() or 4)


def model_for(role: str) -> dict | None:
    models = load_settings().get("models", {})
    if role == "review" and not models.get("review"):
        role = "fast"
    return models.get(role)


def _alive(port: int) -> bool:
    try:
        return httpx.get(f"http://127.0.0.1:{port}/health", timeout=2).status_code == 200
    except httpx.HTTPError:
        return False


def endpoint(role: str) -> tuple[str, str]:
    """Return (OpenAI-compatible base URL, model name) for a role, starting the engine if needed."""
    settings = load_settings()
    model = model_for(role)
    if not model:
        raise EngineError(f"No model is installed for '{role}'. Open Settings > Device & Models.")
    if settings.get("engine") == "ollama" and model.get("ollama_name"):
        return f"{OLLAMA_URL}/v1", model["ollama_name"]
    real_role = "fast" if role == "review" and not settings.get("models", {}).get("review") else role
    port = PORTS[real_role]
    with _lock:
        proc = _procs.get(real_role)
        if proc is None or proc.poll() is not None or not _alive(port):
            _start(real_role, model["path"], port)
    _last_used[real_role] = time.time()
    return f"http://127.0.0.1:{port}/v1", os.path.basename(model["path"])


def headers(base: str) -> dict:
    """The private key for a local engine: only GrepLens can use it (a web page in a browser cannot)."""
    try:
        port = int(base.split(":")[2].split("/")[0])
    except (IndexError, ValueError):
        return {}
    key = _keys.get(port)
    return {"Authorization": f"Bearer {key}"} if key else {}


class busy:
    """Marks an engine as in use for the length of a request, so the idle stop never interrupts it."""

    def __init__(self, base: str):
        self.role = next((r for r, p in PORTS.items() if f":{p}/" in base), None)

    def __enter__(self):
        if self.role:
            with _lock:
                _busy[self.role] = _busy.get(self.role, 0) + 1
        return self

    def __exit__(self, *exc):
        if self.role:
            with _lock:
                _busy[self.role] = max(0, _busy.get(self.role, 1) - 1)
                _last_used[self.role] = time.time()


def stop_idle() -> list[str]:
    """Stop engines not used for the time set in Settings (0 = never). Returns the roles stopped."""
    minutes = float(load_settings().get("engine_idle_minutes", 10) or 0)
    if minutes <= 0:
        return []
    stopped = []
    # Decide and stop under the lock, so a request cannot become busy between the check and the stop.
    with _lock:
        for role, proc in list(_procs.items()):
            if proc.poll() is None and not _busy.get(role) and time.time() - _last_used.get(role, time.time()) > minutes * 60:
                stop(role)
                stopped.append(role)
    if stopped:
        from . import activity
        activity.log("engine", f"Stopped the idle AI engine ({', '.join(stopped)}) after {minutes:g} minutes without use")
    return stopped


def watch_idle() -> None:
    """Background check, every 30 seconds."""
    def loop():
        while True:
            time.sleep(30)
            try:
                stop_idle()
            except Exception:  # noqa: BLE001 - the check must never stop the back end
                pass
    threading.Thread(target=loop, daemon=True, name="engine-idle").start()


def _start(role: str, model_path: str, port: int, no_slots: bool = True) -> None:
    binary = server_binary()
    if not binary:
        raise EngineError("The AI engine (llama-server) was not found in the app folder.")
    from .models import resolve_path
    model_path = resolve_path(model_path)  # a full path, whatever folder the back end runs from
    if not os.path.isfile(model_path):
        raise EngineError(f"Model file not found: {model_path}")
    import secrets
    key = secrets.token_urlsafe(24)  # a new private key on every start; only this back end knows it
    args = [binary, "-m", model_path, "--host", "127.0.0.1", "--port", str(port), "-t", str(threads()),
            "--api-key", key] + (["--no-slots"] if no_slots else [])  # no status page that could show recent text
    if role == "embed":
        args += ["--embedding", "--pooling", "cls", "-c", "8192", "-b", "8192", "-ub", "8192"]
    else:
        args += ["-c", "16384"]
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    from .config import system_env
    env = system_env()
    if sys.platform != "win32":  # the engine's libraries sit next to it
        env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, [os.path.dirname(binary), env.get("LD_LIBRARY_PATH", "")]))
    # Close the parent's copy of the log handle right after the child starts; the child keeps its own.
    # Leaving it open leaked a file descriptor on every start and locked the log file on Windows.
    with open(data_dir() / "logs" / f"engine-{role}.log", "ab") as log:
        _procs[role] = subprocess.Popen(args, stdout=log, stderr=log, creationflags=flags, env=env)
    _tie_to_backend(_procs[role])
    _keys[port] = key
    _last_used[role] = time.time()
    from . import activity
    activity.log("engine", f"Started the AI engine ({role}): {os.path.basename(model_path)}, 127.0.0.1:{port}, "
                 "reachable from this computer only, with a private key", program=os.path.basename(binary), pid=_procs[role].pid)
    deadline = time.time() + 300
    while time.time() < deadline:
        if _procs[role].poll() is not None:
            try:  # an older engine that does not know an option: start it again without that option
                tail = (data_dir() / "logs" / f"engine-{role}.log").read_text("utf-8", "replace")[-3000:]
            except OSError:
                tail = ""
            if "--no-slots" in tail and ("invalid" in tail or "unknown" in tail or "error" in tail):
                return _start(role, model_path, port, no_slots=False)
            if "engine-arm64" in binary and not _arm_failed():
                # the native ARM engine could not start here: use the standard engine from now on
                save_settings({"arm64_engine_failed": True})
                return _start(role, model_path, port, no_slots)
            raise EngineError(f"The AI engine stopped while loading the {role} model. See logs/engine-{role}.log.")
        if _alive(port):
            return
        time.sleep(1)
    raise EngineError("The AI engine took too long to load the model.")


def stop(role: str | None = None) -> None:
    for name in ([role] if role else list(_procs)):
        proc = _procs.pop(name, None)
        if proc and proc.poll() is None:
            from . import activity
            activity.log("engine", f"Stopped the AI engine ({name})", pid=proc.pid)
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()


def status() -> dict:
    return {role: bool(_procs.get(role) and _procs[role].poll() is None) for role in PORTS} | {
        "binary": bool(server_binary()), "native_arm64": bool(server_binary() and "engine-arm64" in server_binary())}


atexit.register(stop)
