"""Which addresses a custom provider may have (docs/adr/0003).

It receives the key and the document text, so an internet address must use https. Plain http, which anyone on the way can
read, is accepted only for this computer and for addresses that exist only inside a private network.
"""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlsplit

_PRIVATE = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "fc00::/7", "fe80::/10")]


class BadAddress(ValueError):
    """The address can't be used, in words for the user."""


def _place(ip_text: str) -> str:
    ip = ipaddress.ip_address(ip_text.split("%")[0])
    ip = getattr(ip, "ipv4_mapped", None) or ip
    if ip.is_loopback:
        return "this"
    return "private" if any(ip.version == net.version and ip in net for net in _PRIVATE) else "internet"


def network(host: str) -> str:
    """Where a host is: "this" computer, a "private" network, or the "internet" (also when any of its addresses is)."""
    try:
        return _place(host)
    except ValueError:
        pass
    try:
        found = {_place(info[4][0]) for info in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)}
    except (OSError, UnicodeError):
        raise BadAddress(f"GrepLens can't find {host}. Check the address, and that the device is switched on.") from None
    return next(place for place in ("internet", "private", "this") if place in found)


def clean(text: str) -> str:
    """The base address GrepLens will use, from what the user typed or pasted. Contacts nothing but the name service."""
    text = text.strip()
    if not text:
        raise BadAddress("Type the address first.")
    if "://" not in text:
        text = "https://" + text
    try:
        parts = urlsplit(text)
        host, port = parts.hostname or "", parts.port
    except ValueError:
        raise BadAddress("This is not a complete address. Example: https://ai.example.com/v1") from None
    if parts.scheme.lower() not in ("https", "http"):
        raise BadAddress("The address must begin with https://")
    if not host or re.search(r"[\s\\\x00-\x1f]", text):
        raise BadAddress("This is not a complete address. Example: https://ai.example.com/v1")
    if "@" in parts.netloc or parts.query or parts.fragment:
        raise BadAddress("Type the address only, without a user name, password or anything after ? or #.")
    path = re.sub(r"/(chat/completions|models)$", "", parts.path.rstrip("/")) or "/v1"
    base = f"{parts.scheme.lower()}://{f'[{host}]' if ':' in host else host}{f':{port}' if port else ''}{path}"
    require_safe(base)
    return base


def require_safe(base: str) -> None:
    """Refuse plain http to anywhere but this computer or a private network. Checked again before every request,
    because a name can point somewhere else later."""
    parts = urlsplit(base)
    if parts.scheme != "https" and network(parts.hostname or "") == "internet":
        raise BadAddress("An internet address must begin with https://, because http:// would send your key and documents "
                         "unprotected. http:// works only for this computer or a device on your own network.")
