"""Load a large library the first time it is used, not when GrepLens starts."""
from __future__ import annotations

import importlib


class Lazy:
    def __init__(self, name: str):
        self._name = name
        self._module = None

    def __getattr__(self, attr: str):
        if self._module is None:
            self._module = importlib.import_module(self._name)
        return getattr(self._module, attr)


pymupdf = Lazy("pymupdf")
