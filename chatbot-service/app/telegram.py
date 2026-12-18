"""Klien Telegram Bot API minimal. Token ada di URL, jadi URL dan isi error tidak pernah dicatat."""
from __future__ import annotations

import logging

import httpx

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
