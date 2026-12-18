"""Chatbot owner terintegrasi untuk Dashboard Streamlit: intent -> fakta snapshot / RAG -> Gemini -> validasi."""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from .facts import TOPICS, get_facts
from .filters import Period, parse_period, parse_store, rentang
from .gemini_client import GeminiClient, GeminiError
from .rag import ASSETS_DIR, KnowledgeBase
from .text_models import TextClassifier, content_words, domain_overlap, normalize_text

log = logging.getLogger(__name__)
OUT_OF_SCOPE, UNAVAILABLE, GLOSSARY = "di_luar_konteks", "belum_tersedia", "istilah"
WIB = timezone(timedelta(hours=7))
MAX_ANSWER_CHARS = 700
NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
SCALE_WORDS = re.compile(r"\b(ribu|ribuan|juta|jutaan|miliar|setengah|puluhan|ratusan|lusinan)\b", re.IGNORECASE)
UP = re.compile(r"\b(naik|meningkat|peningkatan|kenaikan|tumbuh|membaik)\b", re.IGNORECASE)
DOWN = re.compile(r"\b(turun|menurun|penurunan|merosot|anjlok|memburuk)\b", re.IGNORECASE)

NOT_IN_DATA = re.compile(
    r"\b(laba\w*|untung\w*|keuntungan\w*|menguntungkan|profit\w*|margin\w*|hpp|harga pokok|rugi\w*|kerugian\w*|modal\w*|stok\w*|stock|"
    r"bahan baku|biaya\w*|pengeluaran\w*|gaji\w*|utang\w*|hutang\w*|pajak\w*|supplier|pemasok|pesaing\w*|kompetitor\w*|prediksi\w*|"
    r"ramal\w*|perkiraan\w*|perkirakan|proyeksi\w*|target\w*|besok|lusa|(hari|minggu|bulan|tahun) depan)\b"
    r"|^(tolong )?(hapus|ubah|ganti|naikkan|turunkan|catat|batalkan|tambahkan)\b"
)


@dataclass(frozen=True)
class OwnerChatSettings:
    min_intent_confidence: float = 0.3
    min_domain_overlap: float = 0.2
    min_similarity: float = 0.2
    top_k: int = 3
    max_answer_seconds: float = 8.0
    cache_ttl_seconds: float = 120.0
    cache_max_entries: int = 200


@dataclass(frozen=True)
class Previous:
    intent: str | None = None
    store: str | None = None
    start: date | None = None
    end: date | None = None
    unit: str = "range"


@dataclass(frozen=True)
class OwnerReply:
    reply: str
    intent: str
    confidence: float
    action: str                        # answer | clarify | refuse | unavailable
    source: str = "template"           # gemini | template
    fallback_reason: str | None = None
    facts: tuple[str, ...] = ()
    references: tuple[str, ...] = ()
    store: str | None = None
    period: Period | None = None
    visual: dict | None = None
    data_until: str | None = None


def redact(text: str) -> str:
    text = re.sub(r"\S+@\S+\.\S+", "[disamarkan]", text)
    return re.sub(r"\+?\d(?:[\s.-]?\d){7,}", "[disamarkan]", text)


def validate_answer(raw: str, facts: list[str], stores: list[str] = ()) -> str:
    """Menolak jawaban LLM yang angkanya, arahnya, atau cabangnya tidak ada di fakta."""
    text = re.sub(r"[*_`#]", "", raw).strip().strip('"').strip()
    source = "\n".join(facts)

    def reject(detail: str):
        raise GeminiError("invalid_output", detail)

    if not text or len(text) > MAX_ANSWER_CHARS:
        reject("panjang_tidak_sesuai")
    if set(NUMBER.findall(text)) - set(NUMBER.findall(source)):
        reject("angka_di_luar_fakta")
    if {w.lower() for w in SCALE_WORDS.findall(text)} - {w.lower() for w in SCALE_WORDS.findall(source)}:
        reject("angka_disingkat")
    if (UP.search(text) and not UP.search(source)) or (DOWN.search(text) and not DOWN.search(source)):
        reject("arah_tidak_sesuai_fakta")
    if any(s.lower() in text.lower() and s.lower() not in source.lower() for s in stores):
        reject("cabang_di_luar_fakta")
    return text


class OwnerChatService:
    PERIOD_CHOICES = {
        "hari_ini": "hari ini",
        "kemarin": "kemarin",
        "minggu_ini": "minggu ini",
        "7_hari": "7 hari terakhir",
        "bulan_ini": "bulan ini",
        "bulan_lalu": "bulan lalu",
        "30_hari": "30 hari terakhir",
    }

    def __init__(
        self,
        intent_model: TextClassifier,
        knowledge: KnowledgeBase,
        gemini: GeminiClient,
        settings: OwnerChatSettings | None = None,
        vocabulary: set[str] | None = None,
        today: Callable[[], date] | None = None,
        assets_dir: Path = ASSETS_DIR,
    ):
        self.intent_model = intent_model
        self.knowledge = knowledge
        self.gemini = gemini
        self.settings = settings or OwnerChatSettings()
        self.today = today or (lambda: datetime.now(WIB).date())
        self.replies: dict[str, str] = json.loads((assets_dir / "owner_replies.json").read_text(encoding="utf-8"))
        self._prompt = (assets_dir / "owner_answer.md").read_text(encoding="utf-8")
        self._vocabulary = frozenset(
            (vocabulary or set()).union(*(content_words(d.search_text) for d in knowledge.docs))
        )
        self._cache: OrderedDict[tuple, tuple[float, OwnerReply]] = OrderedDict()
        self._lock = threading.Lock()

    @classmethod
    def create(
        cls,
        gemini: GeminiClient | None = None,
        settings: OwnerChatSettings | None = None,
        assets_dir: Path = ASSETS_DIR,
        **kw,
    ) -> "OwnerChatService | None":
        settings = settings or OwnerChatSettings()
        intent = TextClassifier.load(
            assets_dir / "intent.joblib",
            fallback_dataset=assets_dir / "intent_dataset.csv",
        )
        if intent is None:
            return None
        try:
            knowledge = KnowledgeBase(min_score=settings.min_similarity)
            vocabulary = set(json.loads((assets_dir / "domain_vocabulary.json").read_text(encoding="utf-8")))
        except Exception as e:  # noqa: BLE001
            log.warning("Basis pengetahuan gagal dimuat: %s", type(e).__name__)
            return None
        return cls(intent, knowledge, gemini or GeminiClient(), settings, vocabulary, assets_dir=assets_dir, **kw)

    def reply(
        self,
        message: str,
        snap: dict,
        previous: Previous | None = None,
        store: str | None = None,
        period: str | None = None,
    ) -> OwnerReply:
        return self._reply(message, snap, previous, (store, period))

    def _reply(self, message: str, snap: dict, previous: Previous | None, choice: tuple) -> OwnerReply:
        result = self.intent_model.classify(message)
        intent, confidence = result.label, round(result.confidence, 3)
        previous = previous or Previous()
        if intent in TOPICS and NOT_IN_DATA.search(normalize_text(message)):
            intent = UNAVAILABLE

        if previous.intent in TOPICS and self._only_filters(message):
            return self._from_snapshot(message, snap, previous.intent, 1.0, previous, choice)

        def static(key: str, action: str) -> OwnerReply:
            return OwnerReply(self.replies[key], intent, confidence, action)

        known = domain_overlap(message, self._vocabulary)
        if intent == OUT_OF_SCOPE or (intent != "sapaan" and known < self.settings.min_domain_overlap):
            return static("di_luar_konteks", "refuse")
        if intent == UNAVAILABLE:
            return static("belum_tersedia", "unavailable")
        if confidence < self.settings.min_intent_confidence:
            return static("tidak_paham", "clarify")
        if intent == "sapaan":
            thanks = re.search(r"\b(makasih|terima kasih|thanks|thank)\b", normalize_text(message))
            return static("terima_kasih" if thanks else "sapaan", "answer")
        if intent == GLOSSARY:
            return self._from_glossary(message, confidence)
        return self._from_snapshot(message, snap, intent, confidence, Previous(), choice)

    def _only_filters(self, message: str) -> bool:
        text = normalize_text(message)
        left = re.sub(
            r"\b(kalau|kalo|yang|di|untuk|buat|bagaimana|dengan|terus|lalu|dan|nya|sarkop|cabang|tanjung|satu|jatinangor|"
            r"semua|hari|ini|kemarin|kemaren|minggu|pekan|bulan|terakhir|seminggu|sebulan|januari|februari|maret|april|"
            r"mei|juni|juli|agustus|september|oktober|november|desember|dong|ya|\d+)\b",
            " ",
            text,
        ).split()
        return bool(text) and not left and (
            parse_period(message, self.today()) is not None
            or re.search(r"\b(tanjung|jatinangor|semua)\b", text) is not None
        )

    def _from_glossary(self, message: str, confidence: float) -> OwnerReply:
        question = redact(message)
        hits, _ = self.knowledge.search(question, self.settings.top_k)
        if not hits:
            return OwnerReply(self.replies["istilah_tidak_ada"], GLOSSARY, confidence, "answer")
        facts = [f"{h.document.title}: {h.document.text}" for h in hits]
        base = OwnerReply(
            hits[0].document.text,
            GLOSSARY,
            confidence,
            "answer",
            facts=tuple(facts),
            references=tuple(f"Istilah: {h.document.title}" for h in hits),
        )
        return self._write(question, base, (GLOSSARY, normalize_text(message)))

    def _from_snapshot(
        self,
        message: str,
        snap: dict,
        intent: str,
        confidence: float,
        previous: Previous,
        choice: tuple = (None, None),
    ) -> OwnerReply:
        meta = snap.get("meta") or {}
        if not meta.get("data_to"):
            return OwnerReply(self.replies["tanpa_data"], intent, confidence, "answer")
        today = self.today()
        stores = meta.get("stores", [])
        everywhere = re.search(r"\bsemua\b", normalize_text(message))
        chosen_store, chosen_period = choice
        if chosen_store and normalize_text(chosen_store) == "semua":
            chosen_store, everywhere = None, everywhere or True
        elif chosen_store:
            chosen_store = parse_store(chosen_store, stores)
        store = parse_store(message, stores) or (None if everywhere else chosen_store or previous.store)
        period = parse_period(message, today)
        if period is None and chosen_period in self.PERIOD_CHOICES:
            period = parse_period(self.PERIOD_CHOICES[chosen_period], today)
        if period is None and previous.start and previous.end:
            period = Period(previous.start, previous.end, previous.unit)
        _, title, dated = TOPICS[intent]
        if not dated:
            period = None
        if intent == "perbandingan_cabang":
            store = None
        visual: dict = {}
        facts = get_facts(intent, snap, store, period, message, visual=visual)
        if not facts:
            if not period or not meta.get("data_to"):
                return OwnerReply(self.replies["tanpa_data"], intent, confidence, "answer", store=store)
            text = self.replies["kosong"].format(
                where=store or "semua cabang",
                period=rentang(period.start, period.end),
                available=rentang(meta["data_from"], meta["data_to"]),
            )
            return OwnerReply(
                text,
                intent,
                confidence,
                "answer",
                store=store,
                period=period,
                references=(title,),
                data_until=meta["data_to"],
            )
        base = OwnerReply(
            "\n".join(facts),
            intent,
            confidence,
            "answer",
            facts=tuple(facts),
            references=(title,),
            store=store,
            period=period,
            visual=visual or None,
            data_until=meta["data_to"],
        )
        return self._write(redact(message), base, (intent, normalize_text(message), tuple(facts)), stores)

    def _write(self, question: str, base: OwnerReply, key: tuple, stores: list[str] = ()) -> OwnerReply:
        with self._lock:
            entry = self._cache.get(key)
            if entry and entry[0] > time.monotonic():
                self._cache.move_to_end(key)
                return replace(
                    entry[1],
                    confidence=base.confidence,
                    store=base.store,
                    period=base.period,
                    visual=base.visual,
                    data_until=base.data_until,
                )
        try:
            prompt = (
                self._prompt.replace("{facts}", "\n".join(f"- {f}" for f in base.facts))
                .replace("{question}", question)
            )
            raw = self.gemini.ask(prompt, self.settings.max_answer_seconds)
            if "DI_LUAR_KONTEKS" in raw:
                answer = replace(
                    base,
                    reply=self.replies["di_luar_konteks"],
                    action="refuse",
                    source="gemini",
                    facts=(),
                    references=(),
                    visual=None,
                )
            elif "TIDAK_TAHU" in raw:
                answer = replace(
                    base,
                    reply="Data yang ada belum menjawab itu secara langsung. Yang tersedia:\n" + base.reply,
                    source="gemini",
                )
            else:
                answer = replace(base, reply=validate_answer(raw, list(base.facts), stores), source="gemini")
        except GeminiError as e:
            log.info("Chat owner memakai template: %s%s", e.reason, f" [{e.detail}]" if e.detail else "")
            return replace(base, fallback_reason=e.reason)
        with self._lock:
            self._cache[key] = (time.monotonic() + self.settings.cache_ttl_seconds, answer)
            while len(self._cache) > self.settings.cache_max_entries:
                self._cache.popitem(last=False)
        return answer
