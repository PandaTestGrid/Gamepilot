"""日志/错误脱敏：去掉常见 API Key 与 token 形状。"""

from __future__ import annotations

import re
from collections.abc import Iterable

_PATTERNS = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{8,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b", re.IGNORECASE),
    re.compile(
        r"(\b(?:api[_-]?key|authorization|access[_-]?token|token)\b\s*[:=]\s*[\"']?)"
        r"[A-Za-z0-9._~+/=-]{8,}",
        re.IGNORECASE,
    ),
)


def redact_secrets(text: str, secrets: Iterable[str] = ()) -> str:
    out = text or ""
    for secret in secrets:
        value = (secret or "").strip()
        if len(value) >= 6:
            out = out.replace(value, "***")
    out = _PATTERNS[0].sub("sk-***", out)
    out = _PATTERNS[1].sub("Bearer ***", out)
    out = _PATTERNS[2].sub(r"\1***", out)
    return out
