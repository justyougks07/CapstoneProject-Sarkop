"""Klien Gemini untuk chatbot owner memakai `requests` (tanpa httpx), dengan cooldown & batas waktu."""
from __future__ import annotations

import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass
from typing import Callable

import requests

from .. import config

log = logging.getLogger(__name__)
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
MIN_CALL_SECONDS = 0.8


@dataclass(frozen=True)
class MessageSettings:
    max_concurrent_requests: int = 2
    rate_limit_cooldown_seconds: float = 60.0


class GeminiError(Exception):
    def __init__(self, reason: str, detail: str | None = None, called: bool = True):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail
        self.called = called


class GeminiClient:
    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        timeout: float = 6.0,
        settings: MessageSettings | None = None,
        clock: Callable[[], float] = time.monotonic,
        http_post: Callable | None = None,
    ):
        self.api_key = (api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", config.GEMINI_API_KEY)).strip()
        self.model = (model if model is not None else os.environ.get("GEMINI_MODEL", config.GEMINI_MODEL)).strip()
        self.timeout = float(timeout)
        self.settings = settings or MessageSettings()
        self._clock = clock
        self._post = http_post or requests.post
        self._lock = threading.Lock()
        self._cooldown_until = float("-inf")
        self._executor = ThreadPoolExecutor(
            max_workers=max(1, int(self.settings.max_concurrent_requests)),
            thread_name_prefix="gemini",
        )

    @property
    def configured(self) -> bool:
        return bool(self.api_key and self.model)

    def close(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)

    def _cooling_down(self) -> bool:
        return self._clock() < self._cooldown_until

    def _call_once(self, prompt: str, deadline: float, timeout: float) -> str:
        if self._cooling_down():
            raise GeminiError("rate_limited", called=False)
        remaining = deadline - time.monotonic()
        if remaining < MIN_CALL_SECONDS:
            raise GeminiError("busy", called=False)
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.4, "maxOutputTokens": 256},
        }
        try:
            r = self._post(
                GEMINI_URL.format(model=self.model),
                json=body,
                headers={"x-goog-api-key": self.api_key},
                timeout=min(timeout, remaining),
            )
        except requests.Timeout as e:
            raise GeminiError("timeout") from e
        except requests.RequestException as e:
            raise GeminiError("network_error") from e
        if r.status_code == 429:
            with self._lock:
                self._cooldown_until = self._clock() + self.settings.rate_limit_cooldown_seconds
            raise GeminiError("rate_limited")
        if r.status_code >= 500:
            raise GeminiError("http_error")
        if r.status_code >= 400:
            raise GeminiError("client_error")
        try:
            return str(r.json()["candidates"][0]["content"]["parts"][0]["text"])
        except (ValueError, KeyError, IndexError, TypeError) as e:
            raise GeminiError("invalid_output", "struktur_respons_salah") from e

    def _call_with_deadline(self, prompt: str, deadline: float, timeout: float | None = None) -> str:
        future = self._executor.submit(self._call_once, prompt, deadline, timeout or self.timeout)
        try:
            return future.result(timeout=max(0.0, deadline - time.monotonic()))
        except FutureTimeout:
            if future.cancel():
                raise GeminiError("busy", called=False) from None
            raise GeminiError("timeout") from None

    def ask(self, prompt: str, max_seconds: float = 8.0) -> str:
        if not self.configured:
            raise GeminiError("not_configured", called=False)
        return self._call_with_deadline(prompt, time.monotonic() + max_seconds, timeout=max_seconds)
