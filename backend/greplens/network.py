"""Is an Ethernet cable connected? Used by the Ethernet block (Settings > Privacy & network).

Wired adapters only: Wi-Fi, Bluetooth, VPN and virtual adapters (Hyper-V, VirtualBox, VMware, Docker) are
not counted. The answer is cached for a few seconds.
"""
from __future__ import annotations

import os
import sys
import time

_cache: tuple[float, bool, list[str]] = (0.0, False, [])
SKIP = ("wi-fi", "wifi", "wireless", "wlan", "bluetooth", "vethernet", "virtual", "vmware", "virtualbox", "hyper-v",
        "loopback", "tap", "tun", "vpn", "docker", "wsl", "npcap", "teredo", "isatap")


def _linux() -> list[str]:
    found = []
    base = "/sys/class/net"
    for name in sorted(os.listdir(base)) if os.path.isdir(base) else []:
        path = os.path.join(base, name)
        if name == "lo" or not os.path.exists(os.path.join(path, "device")):  # virtual interfaces have no device
            continue
        if os.path.exists(os.path.join(path, "wireless")) or os.path.exists(os.path.join(path, "phy80211")):
            continue
        try:
            with open(os.path.join(path, "type")) as fh:
                if fh.read().strip() != "1":  # 1 = Ethernet
                    continue
            with open(os.path.join(path, "carrier")) as fh:
                if fh.read().strip() == "1":
                    found.append(name)
        except OSError:
            continue
    return found


def _windows() -> list[str]:
    import psutil
    found = []
    for name, stats in psutil.net_if_stats().items():
        low = name.lower()
        if not stats.isup or any(word in low for word in SKIP):
            continue
        if "ethernet" in low or "إيثرنت" in name or "local area connection" in low or low.startswith("lan"):
            found.append(name)
    return found


def adapters() -> list[str]:
    """The connected wired adapters (cached for 3 seconds)."""
    global _cache
    if time.time() - _cache[0] < 3:
        return _cache[2]
    try:
        names = _windows() if sys.platform == "win32" else _linux()
    except Exception:  # noqa: BLE001 - when the adapters cannot be read, nothing is treated as Ethernet
        names = []
    _cache = (time.time(), bool(names), names)
    return names


def ethernet_connected() -> bool:
    if os.environ.get("GREPLENS_FAKE_ETHERNET"):
        return os.environ["GREPLENS_FAKE_ETHERNET"] == "1"
    return bool(adapters())


def status() -> dict:
    from .config import load_settings
    on = ethernet_connected()
    block = bool(load_settings().get("block_on_ethernet"))
    return {"ethernet": on, "adapters": adapters(), "block": block, "blocked": block and on}
