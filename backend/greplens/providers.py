"""The online AI providers: everything GrepLens knows about each one, behind a few functions.

Callers use a provider's id and never ask which provider it is; the differences live here. To add a provider that
follows the OpenAI format, add one entry to PROVIDERS.

  detect(key)               which provider a key belongs to, when its beginning shows it
  list_models(id, key)      the models this key can use (also proves that the key works)
  choose(id, models)        a good model for each job
  send(id, key, model, ..)  one request; returns the answer and the tokens used

A message's content is text, or a list of parts: {"type": "text", "text": ..} and {"type": "png", "data": base64}.
This module knows nothing about workspaces or settings: online.py decides whether anything may go online.
"""
from __future__ import annotations

import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import httpx


class OnlineError(RuntimeError):
    """A problem with the online provider, in words a non-technical user understands."""


# ---------------------------------------------------------------- choosing models

_SKIP = (r"audio|realtime|image|tts|transcribe|search|embedding|moderation|vision|live|computer|codex|instruct|dall|whisper"
         r"|thinking|deep-research|oss")


def _version(model_id: str) -> tuple:
    nums = [int(n) for n in re.findall(r"(?<![\d])(\d{1,3})(?![\d])", model_id)[:4]]
    return tuple(nums) + (0,) * (4 - len(nums))


def _newest(ids: list[str], include: str, exclude: str = r"$^") -> str | None:
    found = [i for i in ids if re.search(include, i, re.I) and not re.search(exclude, i, re.I)]
    # newest version first; a stable name before a preview of the same version
    found.sort(key=lambda i: (_version(i), "preview" not in i and "exp" not in i, -len(i)), reverse=True)
    return found[0] if found else None


# ---------------------------------------------------------------- the providers

@dataclass(frozen=True)
class Provider:
    name: str
    company: str
    base: str
    key_url: str
    billing_url: str
    steps: tuple[str, ...]                          # pictures and texts of the "get a key" steps
    key_prefixes: tuple[str, ...]                   # how its keys begin; the longest match wins
    fast: tuple[tuple[str, str], ...]               # model for Questions: (include, exclude) patterns, best first
    review: tuple[tuple[str, str], ...]             # model for Reviews; when none fits, the Questions model
    free_tier: bool = False
    format: str = "openai"                          # how requests are written: "openai" or "anthropic"
    headers: dict = field(default_factory=dict)     # extra headers
    key_check: str = ""                             # address that checks the key, when the model list is public
    json_setting: bool = True                       # accepts the setting that asks for a JSON answer
    adjust: Callable[[str, dict], None] | None = None   # changes a request for this provider's newer models


_THINKING_ROOM = 4000  # extra tokens for models that think before they answer


def _adjust_openai(model: str, body: dict) -> None:
    if re.match(r"(gpt-5|o\d)", model):
        body.pop("temperature")
        body["max_completion_tokens"] = body.pop("max_tokens") + _THINKING_ROOM
        body["reasoning_effort"] = "low"


def _adjust_gemini(model: str, body: dict) -> None:
    if re.search(r"gemini-(2\.5|[3-9])", model):
        body["reasoning_effort"] = "low"
        body["max_tokens"] += _THINKING_ROOM


_NONE = r"$^"
PROVIDERS: dict[str, Provider] = {
    "anthropic": Provider(
        name="Claude", company="Anthropic", base="https://api.anthropic.com/v1", format="anthropic",
        key_url="https://platform.claude.com/settings/keys", billing_url="https://platform.claude.com/settings/billing",
        steps=("signIn", "addCredit", "createKeyClaude"), key_prefixes=("sk-ant-",),
        fast=((r"haiku", _NONE), (r"sonnet", _NONE)), review=((r"sonnet", _NONE),),
    ),
    "openai": Provider(
        name="ChatGPT", company="OpenAI", base="https://api.openai.com/v1",
        key_url="https://platform.openai.com/api-keys",
        billing_url="https://platform.openai.com/settings/organization/billing/overview",
        steps=("signIn", "addCredit", "createKey"), key_prefixes=("sk-",),
        fast=((r"^gpt-\d.*-mini$|^gpt-\d.*-mini-\d{4}", _SKIP), (r"^gpt-\d", _SKIP + r"|nano")),
        review=((r"^gpt-\d+(\.\d+)?$", _SKIP), (r"^gpt-\d", _SKIP + r"|mini|nano|pro")),
        adjust=_adjust_openai,
    ),
    "gemini": Provider(
        name="Gemini", company="Google", base="https://generativelanguage.googleapis.com/v1beta/openai",
        key_url="https://aistudio.google.com/apikey", billing_url="https://aistudio.google.com/usage",
        steps=("signInGoogle", "createKey", "copyKey"), key_prefixes=("AIza",), free_tier=True,
        fast=((r"gemini.*flash", _SKIP + r"|lite"), (r"gemini.*flash", _SKIP)), review=((r"gemini.*pro", _SKIP),),
        json_setting=False, adjust=_adjust_gemini,
    ),
    "openrouter": Provider(  # one key for the models of many companies
        name="OpenRouter", company="OpenRouter", base="https://openrouter.ai/api/v1",
        key_url="https://openrouter.ai/keys", billing_url="https://openrouter.ai/credits",
        steps=("signIn", "addCredit", "createKey"), key_prefixes=("sk-or-",),
        fast=((r"^anthropic/claude.*haiku", _NONE), (r"^google/gemini.*flash", _SKIP + r"|lite"), (r"^openai/gpt-\d.*mini", _SKIP)),
        review=((r"^anthropic/claude.*sonnet", _NONE), (r"^google/gemini.*pro", _SKIP)),
        headers={"HTTP-Referer": "https://github.com/swaidi/greplens", "X-Title": "GrepLens"}, key_check="/key",
    ),
}

# the only pages GrepLens opens in the browser for a provider
ALLOWED_URLS = {url for p in PROVIDERS.values() for url in (p.key_url, p.billing_url)}


def names() -> str:
    """"Claude, ChatGPT, Gemini or OpenRouter", for messages."""
    *most, last = [p.name for p in PROVIDERS.values()]
    return f"{', '.join(most)} or {last}"


def for_interface() -> dict:
    """What the connection screen shows, in the order it is shown."""
    return {pid: {"name": p.name, "company": p.company, "key_url": p.key_url, "steps": list(p.steps),
                  "free_tier": p.free_tier, "key_prefixes": list(p.key_prefixes)} for pid, p in PROVIDERS.items()}


def detect(key: str) -> str | None:
    key = key.strip()
    matches = [(len(prefix), pid) for pid, p in PROVIDERS.items() for prefix in p.key_prefixes if key.startswith(prefix)]
    return max(matches)[1] if matches else None


def choose(provider: str, ids: list[str]) -> dict:
    p = PROVIDERS[provider]
    fast = next((m for rule in p.fast if (m := _newest(ids, *rule))), None)
    review = next((m for rule in p.review if (m := _newest(ids, *rule))), None)
    if not fast:
        raise OnlineError("This key works, but no suitable model is available on it. Check the account on the service's website.")
    return {"fast": fast, "review": review or fast}


# ---------------------------------------------------------------- requests

def _headers(p: Provider, key: str) -> dict:
    if p.format == "anthropic":
        return {"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    return {"Authorization": f"Bearer {key}", "Content-Type": "application/json", **p.headers}


def list_models(provider: str, key: str) -> list[str]:
    p = PROVIDERS[provider]

    def get(path: str) -> httpx.Response:
        try:
            return httpx.get(p.base + path, headers=_headers(p, key), timeout=30)
        except httpx.HTTPError as exc:
            raise OnlineError(NETWORK_MESSAGE) from exc
    listing = get("/models?limit=1000" if p.format == "anthropic" else "/models")
    if p.key_check:
        check = get(p.key_check)
        if check.status_code != 200:
            raise OnlineError(_explain(p, check.status_code, check.text))
    if listing.status_code != 200:
        raise OnlineError(_explain(p, listing.status_code, listing.text))
    ids = [str(m.get("id", "")).removeprefix("models/") for m in listing.json().get("data", [])]
    return [i for i in ids if i]


def send(provider: str, key: str, model: str, messages: list[dict], *, max_tokens: int, temperature: float,
         json_mode: bool = False) -> tuple[str, int, int]:
    """One request: the answer, the tokens sent and the tokens received."""
    p = PROVIDERS[provider]
    write = _send_anthropic if p.format == "anthropic" else _send_openai
    return write(p, key, model, messages, max_tokens, temperature, json_mode)


def _send_anthropic(p: Provider, key: str, model: str, messages: list[dict], max_tokens: int, temperature: float,
                    json_mode: bool) -> tuple[str, int, int]:
    def content(value):
        if isinstance(value, str):
            return value
        return [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": part["data"]}}
                if part["type"] == "png" else part for part in value]
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    # newer Claude models decide their own sampling and refuse a temperature setting, so none is sent
    body = {"model": model, "max_tokens": max_tokens,
            "messages": [{"role": m["role"], "content": content(m["content"])} for m in messages if m["role"] != "system"]}
    if system:
        body["system"] = system + ("\nReply with JSON only." if json_mode else "")
    try:
        data = _post(p, f"{p.base}/messages", _headers(p, key), body).json()
    except _Unsupported as exc:
        raise OnlineError(_explain(p, 400, exc.text)) from None
    text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
    used = data.get("usage", {})
    return text.strip(), used.get("input_tokens", 0), used.get("output_tokens", 0)


def _send_openai(p: Provider, key: str, model: str, messages: list[dict], max_tokens: int, temperature: float,
                 json_mode: bool) -> tuple[str, int, int]:
    def content(value):
        if isinstance(value, str):
            return value
        return [{"type": "image_url", "image_url": {"url": f"data:image/png;base64,{part['data']}"}}
                if part["type"] == "png" else part
                for part in sorted(value, key=lambda part: part["type"] == "png")]  # words first, then images
    body: dict = {"model": model, "messages": [{**m, "content": content(m["content"])} for m in messages],
                  "max_tokens": max_tokens, "temperature": temperature}
    if json_mode and p.json_setting:
        body["response_format"] = {"type": "json_object"}
    if p.adjust:
        p.adjust(model, body)
    # Newer models only accept their own settings, so the request is adjusted and retried when the provider says a
    # setting isn't supported.
    for _ in range(3):
        try:
            data = _post(p, f"{p.base}/chat/completions", _headers(p, key), body).json()
            break
        except _Unsupported as exc:
            if "temperature" in exc.text and "temperature" in body:
                body.pop("temperature")
            elif "max_tokens" in exc.text and "max_tokens" in body:
                body["max_completion_tokens"] = body.pop("max_tokens") + _THINKING_ROOM
            elif "reasoning_effort" in exc.text and "reasoning_effort" in body:
                body.pop("reasoning_effort")
            elif "response_format" in exc.text and "response_format" in body:
                body.pop("response_format")
            else:
                raise OnlineError(_explain(p, 400, exc.text)) from None
    else:
        raise OnlineError("The online service did not accept the request.")
    choice = (data.get("choices") or [{}])[0]
    text = (choice.get("message") or {}).get("content") or ""
    used = data.get("usage") or {}
    return text.strip(), used.get("prompt_tokens", 0), used.get("completion_tokens", 0)


class _Unsupported(Exception):
    def __init__(self, text: str):
        super().__init__(text)
        self.text = text


_UNSUPPORTED = r"unsupported|not supported|does not support|deprecated|unrecognized|unknown|invalid.*(param|argument)"


def _post(p: Provider, url: str, headers: dict, body: dict) -> httpx.Response:
    for attempt in range(3):
        try:
            resp = httpx.post(url, headers=headers, json=body, timeout=httpx.Timeout(300, connect=15))
        except httpx.HTTPError as exc:
            if attempt == 2:
                raise OnlineError(NETWORK_MESSAGE) from exc
            time.sleep(2 * (attempt + 1))
            continue
        if resp.status_code == 200:
            return resp
        if resp.status_code == 400 and re.search(_UNSUPPORTED, resp.text, re.I):
            raise _Unsupported(resp.text)
        if resp.status_code in (429, 500, 502, 503, 504, 529) and attempt < 2 and not _no_credit(resp.text):
            time.sleep(int(resp.headers.get("retry-after", "0") or 0) or 3 * (attempt + 1))
            continue
        raise OnlineError(_explain(p, resp.status_code, resp.text))
    raise OnlineError("The online service is busy. Try again in a minute.")


# ---------------------------------------------------------------- explaining problems

NETWORK_MESSAGE = "GrepLens can't reach the online service. Check the internet connection and try again."


def _no_credit(text: str) -> bool:
    return bool(re.search(r"credit|quota|billing|balance|insufficient|payment", text, re.I))


def _explain(p: Provider, code: int, text: str) -> str:
    if code in (401, 403) and not _no_credit(text):
        return (f"{p.name} did not accept this key. It may have been copied incompletely, or deleted. "
                "Copy the whole key again from the key page.")
    if code == 402 or _no_credit(text):
        return f"This {p.name} account has no credit left. Add credit on the {p.name} billing page, then try again."
    if code == 429:
        return f"{p.name} is receiving too many requests from this key. Wait a minute and try again."
    if code == 404:
        return f"The model chosen for {p.name} is no longer available. Open Settings > Online AI and connect again."
    if code >= 500:
        return f"{p.name} is having problems right now. Try again in a few minutes."
    detail = re.sub(r"\s+", " ", text)[:200]
    return f"{p.name} could not complete the request ({code}). {detail}"
