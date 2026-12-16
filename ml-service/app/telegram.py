"""Klien Telegram Bot API minimal. Token ada di URL, jadi URL dan isi error tidak pernah dicatat."""
from __future__ import annotations

import logging
import os
import threading
import time
from collections import deque

import httpx

log = logging.getLogger(__name__)
logging.getLogger("httpx").setLevel(logging.WARNING)      # log INFO httpx memuat URL beserta token
logging.getLogger("httpcore").setLevel(logging.WARNING)
API_URL = "https://api.telegram.org/bot{token}/{method}"


class TelegramError(Exception):
    pass


class TelegramClient:
    def __init__(self, token: str, transport: httpx.BaseTransport | None = None):
        self._token, self._transport = token, transport

    def call_raw(self, method: str, http_timeout: float, params: dict):
        try:
            with httpx.Client(timeout=http_timeout, transport=self._transport) as c:
                r = c.post(API_URL.format(token=self._token, method=method), json=params)
            data = r.json()
        except (httpx.HTTPError, ValueError) as e:
            raise TelegramError(type(e).__name__) from None
        if not (isinstance(data, dict) and data.get("ok")):
            raise TelegramError(f"HTTP {r.status_code}")
        return data.get("result")

    def send(self, chat_id: int | str, text: str, timeout: float = 10) -> None:
        self.call_raw("sendMessage", timeout, {"chat_id": chat_id, "text": text[:4000]})


class OwnerNotifier:
    """Meneruskan keluhan ke chat pemilik usaha, dibatasi supaya tidak bisa dipakai membanjiri pemilik."""

    def __init__(self, client: TelegramClient, owner_chat_id: str, max_per_minute: int = 5):
        self._client, self._owner, self._max = client, owner_chat_id, max_per_minute
        self._sent: deque[float] = deque()
        self._lock = threading.Lock()

    def forward(self, complaint: str, sentiment: str | None) -> bool:
        now = time.monotonic()
        with self._lock:
            while self._sent and now - self._sent[0] > 60:
                self._sent.popleft()
            if len(self._sent) >= self._max:
                log.warning("Batas penerusan keluhan per menit tercapai.")
                return False
            self._sent.append(now)
        note = f" (nada: {sentiment})" if sentiment else ""
        try:
            self._client.send(self._owner, f"Keluhan pelanggan lewat chatbot{note}:\n\n{complaint}", timeout=4)
            return True
        except TelegramError as e:
            log.warning("Keluhan gagal diteruskan: %s", e)
            return False


def notifier_from_env(max_per_minute: int = 5) -> OwnerNotifier | None:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    owner = os.environ.get("TELEGRAM_OWNER_CHAT_ID", "").strip()
    return OwnerNotifier(TelegramClient(token), owner, max_per_minute) if token and owner else None
