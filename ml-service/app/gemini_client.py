"""Pesan customer via Gemini, hemat kuota, dengan fallback template statis.

- Angka TIDAK pernah ditulis oleh LLM: LLM hanya menulis penanda [RENTANG], lalu sistem
  mengisi angka dari model ML. Output yang melanggar aturan ditolak dan diganti template.
- Permintaan yang sama dilayani dari cache, dan permintaan kembar yang datang bersamaan digabung.
- Panggilan serentak dibatasi, dan setelah HTTP 429 Gemini dilewati selama masa cooldown.
- Seluruh proses dibatasi `max_total_seconds`, berapa pun nilai timeout dan retry di .env.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, fields, replace
from pathlib import Path
from typing import Callable

import httpx

from .message_context import MessageContext, contains_number

log = logging.getLogger(__name__)
PROMPTS_DIR = Path(__file__).resolve().parents[1] / "prompts"
PLACEHOLDER = "[RENTANG]"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
MAX_CHARS = 300
MIN_CALL_SECONDS = 0.8

PROMISE = re.compile(r"\b(pasti|tepat|dijamin|garansi)\b", re.IGNORECASE)
# Estimasi = lama pengerjaan sejak dipesan, BUKAN sisa waktu.
REMAINING_TIME = re.compile(r"\b(tinggal|sisa|tersisa|sebentar\s+lagi|menit\s+lagi)\b", re.IGNORECASE)
APPROXIMATE = re.compile(r"\b(sekitar|kurang lebih)\s+\[RENTANG\]", re.IGNORECASE)
SINCE_ORDERED = re.compile(r"\[RENTANG\]\s+menit\s+sejak\s+dipesan\b", re.IGNORECASE)


@dataclass(frozen=True)
class MessageSettings:
    """Nilai dari config/settings.yaml -> customer_message."""
    cache_ttl_seconds: float = 21600
    cache_max_entries: int = 500
    failure_ttl_seconds: float = 60
    max_concurrent_requests: int = 2
    rate_limit_cooldown_seconds: float = 60
    max_total_seconds: float = 3.5

    @classmethod
    def from_config(cls, cfg: dict) -> "MessageSettings":
        section = cfg.get("customer_message") or {}
        return cls(**{f.name: section[f.name] for f in fields(cls) if section.get(f.name) is not None})


@dataclass(frozen=True)
class CustomerMessage:
    text: str
    source: str  # "gemini" | "template"
    fallback_reason: str | None = None
    # Info internal untuk evaluasi; tidak dikirim di respons API.
    cached: bool = False
    gemini_calls: int = 0
    rejections: tuple[str, ...] = ()


class GeminiError(Exception):
    def __init__(self, reason: str, detail: str | None = None, called: bool = True):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail  # alasan penolakan validasi
        self.called = called  # apakah request benar-benar terkirim ke Gemini


def build_prompt(context: MessageContext) -> str:
    template = (PROMPTS_DIR / "customer_message.md").read_text(encoding="utf-8")
    shots = json.loads((PROMPTS_DIR / "few_shot_examples.json").read_text(encoding="utf-8"))
    few = "\n".join(
        f"- Antrean: {s['queue_label']}; Waktu: {s['day_part']}; Isi pesanan: {s['order_label']}; "
        f"Menu: {s['menu']}\n  Pesan: {s['output']}" for s in shots
    )
    return template.format(queue_label=context.queue_label, day_part=context.day_part,
                           order_label=context.order_label, menu=", ".join(context.menu), few_shot=few)


def fallback_text(range_min: int, range_max: int) -> str:
    t = (PROMPTS_DIR / "fallback_message.txt").read_text(encoding="utf-8").strip()
    return t.format(range_min=range_min, range_max=range_max)


def validate_and_fill(raw: str, range_min: int, range_max: int) -> str:
    text = raw.strip().strip('"').strip()

    def reject(detail: str):
        raise GeminiError("invalid_output", detail)

    if text.count(PLACEHOLDER) != 1:
        reject("penanda_rentang_salah")
    if contains_number(text):
        reject("memuat_angka")
    if PROMISE.search(text):
        reject("menjanjikan_kepastian")
    if REMAINING_TIME.search(text):
        reject("bermakna_sisa_waktu")
    if not APPROXIMATE.search(text):
        reject("tanpa_kata_sekitar")
    if not SINCE_ORDERED.search(text):
        reject("tanpa_sejak_dipesan")
    if len(text) > MAX_CHARS or len(re.findall(r"[.!?](\s|$)", text)) > 2:
        reject("terlalu_panjang")
    return text.replace(PLACEHOLDER, f"{range_min}-{range_max}")


def _env_number(name: str, default: float) -> float:
    value = os.environ.get(name, "").strip()
    return float(value) if value else default


class GeminiClient:
    def __init__(self, api_key: str | None = None, model: str | None = None, timeout: float | None = None,
                 max_retries: int | None = None, backoff: float | None = None,
                 transport: httpx.BaseTransport | None = None, settings: MessageSettings | None = None,
                 clock: Callable[[], float] = time.monotonic):
        self.api_key = api_key if api_key is not None else os.environ.get("GEMINI_API_KEY", "")
        self.model = model if model is not None else os.environ.get("GEMINI_MODEL", "")
        self.timeout = timeout if timeout is not None else _env_number("GEMINI_TIMEOUT_SECONDS", 3)
        self.max_retries = max_retries if max_retries is not None else int(_env_number("GEMINI_MAX_RETRIES", 0))
        self.backoff = backoff if backoff is not None else _env_number("GEMINI_RETRY_BACKOFF_SECONDS", 0.5)
        self.transport = transport
        self.settings = settings or MessageSettings()
        self._clock = clock  # untuk TTL cache dan cooldown (bisa dipalsukan di tes)
        self._lock = threading.Lock()
        self._cache: OrderedDict[tuple, tuple[float, CustomerMessage]] = OrderedDict()
        self._inflight: dict[tuple, Future] = {}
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

    # ------------------------------------------------------------ cache & cooldown
    def _cache_get(self, key: tuple) -> CustomerMessage | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        expires_at, message = entry
        if self._clock() >= expires_at:
            del self._cache[key]
            return None
        self._cache.move_to_end(key)
        return message

    def _cache_put(self, key: tuple, message: CustomerMessage) -> None:
        if message.source == "gemini":
            ttl = self.settings.cache_ttl_seconds
        elif message.gemini_calls and message.fallback_reason != "rate_limited":
            ttl = self.settings.failure_ttl_seconds  # gagal: jangan langsung memakai kuota lagi
        else:
            return
        if ttl <= 0 or self.settings.cache_max_entries <= 0:
            return
        self._cache[key] = (self._clock() + ttl, message)
        self._cache.move_to_end(key)
        while len(self._cache) > self.settings.cache_max_entries:
            self._cache.popitem(last=False)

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
        """Satu panggilan bebas (dipakai chatbot). Batas serentak dan cooldown sama dengan pesan estimasi."""
        if not self.configured:
            raise GeminiError("not_configured", called=False)
        return self._call_with_deadline(prompt, time.monotonic() + max_seconds, timeout=max_seconds)

    def generate(self, context: MessageContext, range_min: int, range_max: int) -> CustomerMessage:
        def template(reason: str, **extra) -> CustomerMessage:
            return CustomerMessage(fallback_text(range_min, range_max), "template", reason, **extra)

        if not self.configured:
            return template("not_configured")
        deadline = time.monotonic() + self.settings.max_total_seconds
        key = (context, range_min, range_max)
        with self._lock:
            hit = self._cache_get(key)
            if hit is not None:
                return replace(hit, cached=True, gemini_calls=0, rejections=())
            if self._cooling_down():
                return template("rate_limited")
            pending = self._inflight.get(key)
            is_leader = pending is None
            if is_leader:
                pending = self._inflight[key] = Future()

        if not is_leader:  # pesanan yang sama sedang diproses (mis. dua layar): tunggu hasilnya
            try:
                message = pending.result(timeout=max(0.0, deadline - time.monotonic()))
                return replace(message, cached=True, gemini_calls=0, rejections=())
            except FutureTimeout:
                return template("timeout")

        message = template("internal_error")
        try:
            message = self._generate_uncached(context, range_min, range_max, deadline, template)
        except Exception as e:  # noqa: BLE001 - pesan AI tidak boleh menggagalkan estimasi
            log.error("Pembuatan pesan gagal: %s", type(e).__name__)
        finally:
            with self._lock:
                self._cache_put(key, message)
                self._inflight.pop(key, None)
            pending.set_result(message)
        return message

    def _generate_uncached(self, context, range_min, range_max, deadline, template) -> CustomerMessage:
        prompt = build_prompt(context)
        reason, calls, rejections = "timeout", 0, []
        for attempt in range(self.max_retries + 1):
            try:
                try:
                    raw = self._call_with_deadline(prompt, deadline)
                    calls += 1
                except GeminiError as e:
                    calls += e.called
                    raise
                text = validate_and_fill(raw, range_min, range_max)
                return CustomerMessage(text, "gemini", gemini_calls=calls, rejections=tuple(rejections))
            except GeminiError as e:
                reason = e.reason
                if e.detail:
                    rejections.append(e.detail)
                log.warning("Gemini gagal (percobaan %d): %s%s", attempt + 1, reason,
                            f" [{e.detail}]" if e.detail else "")
            retryable = reason in {"timeout", "network_error", "http_error", "invalid_output"}
            pause = self.backoff * (2 ** attempt)
            if not retryable or attempt == self.max_retries or time.monotonic() + pause >= deadline:
                break
            time.sleep(pause)
        return template(reason, gemini_calls=calls, rejections=tuple(rejections))
