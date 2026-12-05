"""AI help for notes and text boxes: correct, rewrite, shorten or translate. A suggestion only; the user approves it."""
from __future__ import annotations

import re

from . import llm, online

ACTIONS = {
    "correct": "Correct only the spelling, grammar and punctuation. Keep the wording, tone and length; change nothing else.",
    "rewrite": "Rewrite it to be clear, concise and professional, keeping exactly the same meaning and every fact.",
    "shorter": "Shorten it to its key point in as few words as possible, keeping every fact that matters.",
    "translate": "Translate it into {target}. Keep the meaning, terms and tone.",
}
AR = re.compile(r"[؀-ۿ]")
FACT = re.compile(r"\d+(?:[.,/:-]\d+)*")
MAX_CHARS = 6000


def _target(text: str) -> str:
    return "English" if len(AR.findall(text)) > len(re.sub(r"\s", "", text)) * 0.3 else "Arabic"


def _clean(text: str) -> str:
    text = text.strip()
    text = re.sub(r"^(here is|here's|corrected|rewritten|translation)[^:\n]{0,40}:\s*", "", text, flags=re.I)
    if len(text) > 1 and text[0] == text[-1] and text[0] in "\"'“”«":
        text = text[1:-1].strip()
    return text


def _fake(action: str, text: str) -> str:
    if action == "translate":
        return f"[{_target(text)}] {text}"
    if action == "shorter":
        return text.split(".")[0].strip() + "."
    return text[:1].upper() + text[1:].replace(" teh ", " the ")


def run(text: str, action: str, workspace_id: str | None) -> dict:
    text = text.strip()
    if not text:
        raise ValueError("Write the note first.")
    if action not in ACTIONS:
        raise ValueError("Unknown action.")
    if len(text) > MAX_CHARS:
        raise ValueError("This note is too long for the AI. Shorten it or split it into several notes.")
    online.set_workspace(workspace_id)  # a workspace kept on this computer never uses an online service
    task = ACTIONS[action].format(target=_target(text))
    language = "" if action == "translate" else " Answer in the same language as the note."
    system = ("You edit short review notes and comments written by a reviewer of tenders and contracts. "
              f"{task}{language} Keep numbers, amounts, percentages, dates, clause and article numbers, names and "
              "defined terms exactly as written. Return only the edited note, with no quotes, title or explanation.")
    result = _clean(llm.chat("fast", [{"role": "system", "content": system}, {"role": "user", "content": text}],
                             max_tokens=min(1500, len(text) // 2 + 300), temperature=0.2, fake=lambda: _fake(action, text)))
    if not result:
        raise RuntimeError("The AI returned an empty answer. Try again.")
    # the facts check: every number in the note should still be there (shortening may drop some on purpose)
    missing = [n for n in dict.fromkeys(FACT.findall(text)) if n not in result]
    warning = ""
    if missing and action != "shorter":
        warning = "Check these numbers, which are not in the suggestion: " + ", ".join(missing[:6])
    return {"text": result, "action": action, "warning": warning}
