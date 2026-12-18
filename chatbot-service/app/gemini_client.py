"""Klien Gemini untuk chatbot owner: hemat kuota dan selalu dibatasi waktunya.

- Panggilan serentak dibatasi, dan setelah HTTP 429 Gemini dilewati selama masa cooldown.
- Setiap panggilan punya batas waktu keras, berapa pun nilai timeout di .env.
- Validasi jawaban (angka harus ada di fakta) dan cache jawaban ada di app/owner_chat.py.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, fields
from pathlib import Path
from typing import Callable

import httpx

log = logging.getLogger(__name__)
PROMPTS_DIR = Path(__file__).resolve().parents[1] / "prompts"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
MIN_CALL_SECONDS = 0.8


@dataclass(frozen=True)
class MessageSettings:
    """Nilai dari config/settings.yaml -> gemini."""
    max_concurrent_requests: int = 2
    rate_limit_cooldown_seconds: float = 60

    @classmethod
    def from_config(cls, cfg: dict) -> "MessageSettings":
        section = cfg.get("gemini") or {}
        return cls(**{f.name: section[f.name] for f in fields(cls) if section.get(f.name) is not None})


class GeminiError(Exception):
    def __init__(self, reason: str, detail: str | None = None, called: bool = True):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail  # alasan penolakan validasi
        self.called = called  # apakah request benar-benar terkirim ke Gemini


def _env_number(name: str, default: float) -> float:
    value = os.environ.get(name, "").strip()
    return float(value) if value else default


class GeminiClient:
    def __init__(self, api_key: str | None = None, model: str | None = None, timeout: float | None = None,
                 transport: httpx.BaseTransport | None = None, settings: MessageSettings | None = None,
                 clock: Callable[[], float] = time.monotonic):
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model if model is not None else os.environ.get("GEMINI_MODEL", "")
        self.timeout = timeout if timeout is not None else _env_number("GEMINI_TIMEOUT_SECONDS", 3)
        self.transport = transport
        self.settings = settings or MessageSettings()
        self._clock = clock  # untuk cooldown (bisa dipalsukan di tes)
        self._lock = threading.Lock()
        self._cooldown_until = float("-inf")
        # Jumlah worker = batas panggilan serentak. Worker juga memungkinkan batas waktu keras:
        # timeout httpx berlaku per operasi (connect/read), bukan untuk total waktu.
        self._executor = ThreadPoolExecutor(max_workers=max(1, int(self.settings.max_concurrent_requests)),
                                            thread_name_prefix="gemini")

    @property
    def configured(self) -> bool:
        return bool(self.api_key and self.model)

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)

    # ------------------------------------------------------------ cooldown
    def _cooling_down(self) -> bool:
        return self._clock() < self._cooldown_until

    # ------------------------------------------------------------ panggilan HTTP
    def _call_once(self, prompt: str, deadline: float, timeout: float) -> str:
        """Berjalan di worker."""
        if self._cooling_down():  # 429 bisa datang saat permintaan ini masih mengantre
            raise GeminiError("rate_limited", called=False)
        remaining = deadline - time.monotonic()
        if remaining < MIN_CALL_SECONDS:  # hampir pasti gagal: jangan buang kuota
            raise GeminiError("busy", called=False)
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.8, "maxOutputTokens": 256},
        }
        try:
            with httpx.Client(timeout=min(timeout, remaining), transport=self.transport) as c:
                r = c.post(GEMINI_URL.format(model=self.model), json=body,
                           headers={"x-goog-api-key": self.api_key})
        except httpx.TimeoutException as e:
            raise GeminiError("timeout") from e
        except httpx.HTTPError as e:
            raise GeminiError("network_error") from e
        if r.status_code == 429:
            with self._lock:
                self._cooldown_until = self._clock() + self.settings.rate_limit_cooldown_seconds
            raise GeminiError("rate_limited")
        if r.status_code >= 500:
            raise GeminiError("http_error")  # server Gemini bermasalah -> boleh retry
        if r.status_code >= 400:
            raise GeminiError("client_error")  # mis. API key/model salah -> tidak di-retry
        try:
            return str(r.json()["candidates"][0]["content"]["parts"][0]["text"])
        except (ValueError, KeyError, IndexError, TypeError) as e:
            raise GeminiError("invalid_output", "struktur_respons_salah") from e

    def _call_with_deadline(self, prompt: str, deadline: float, timeout: float | None = None) -> str:
        future = self._executor.submit(self._call_once, prompt, deadline, timeout or self.timeout)
        try:
            return future.result(timeout=max(0.0, deadline - time.monotonic()))
        except FutureTimeout:
            if future.cancel():  # belum sempat jalan: semua slot terpakai
                raise GeminiError("busy", called=False) from None
            raise GeminiError("timeout") from None

    # ------------------------------------------------------------ API utama
    def ask(self, prompt: str, max_seconds: float) -> str:
        """Satu panggilan Gemini dengan batas waktu keras `max_seconds`."""
        if not self.configured:
            raise GeminiError("not_configured", called=False)
        return self._call_with_deadline(prompt, time.monotonic() + max_seconds, timeout=max_seconds)
