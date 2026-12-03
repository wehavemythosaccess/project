"""Loading of Keenable API keys from the environment. A secret never appears in repr/str."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


@dataclass(frozen=True)
class KeyRef:
    label: str
    secret: str = field(repr=False)

    def __repr__(self) -> str:
        return f"KeyRef(label={self.label!r})"

    def __str__(self) -> str:
        return self.label


def load_keys() -> list[KeyRef]:
    """Keys from KEENABLE_API_KEYS (comma-separated) or, if unset, KEENABLE_KEYS_FILE."""
    raw = os.environ.get("KEENABLE_API_KEYS")
    if raw is not None:
        secrets = [s.strip() for s in raw.split(",") if s.strip()]
        source = "KEENABLE_API_KEYS"
    else:
        path = os.environ.get("KEENABLE_KEYS_FILE")
        if not path:
            raise RuntimeError(
                "no Keenable key configured: set KEENABLE_API_KEYS (comma-separated) "
                "or KEENABLE_KEYS_FILE (one key per line)")
        try:
            with open(path, encoding="utf-8") as f:
                secrets = [ln.strip() for ln in f if ln.strip()]
        except OSError as e:
            raise RuntimeError(f"cannot read KEENABLE_KEYS_FILE {path!r}: {e.strerror}") from None
        source = "KEENABLE_KEYS_FILE"
    if not secrets:
        raise RuntimeError(f"no Keenable key configured: {source} contains no keys")
    return [KeyRef(label=f"k{i}", secret=s) for i, s in enumerate(secrets)]
