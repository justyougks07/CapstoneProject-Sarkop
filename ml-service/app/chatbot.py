"""Chatbot Sarkop: klasifikasi intent -> jalur yang sesuai (RAG, kasir, pemilik, atau penolakan sopan)."""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, fields
from pathlib import Path

from estimator.config import ML_ROOT
from estimator.text_models import TextClassifier, content_words, domain_overlap, normalize_text

from .gemini_client import PROMPTS_DIR, GeminiClient, GeminiError
from .rag import Hit, KnowledgeBase, gemini_embedder_from_env
from .telegram import OwnerNotifier, notifier_from_env

log = logging.getLogger(__name__)
TEXT_MODELS_DIR = ML_ROOT / "models" / "text"
OUT_OF_SCOPE = "di_luar_konteks"
RAG_KINDS = {"tanya_produk": "menu", "info_usaha": "info"}
# Keluhan dan sapaan dikecualikan: kosakatanya bebas, dan keluhan tidak boleh sampai tertolak.
GUARDED_INTENTS = {"tanya_produk", "info_usaha", "pemesanan", "status_pesanan"}
PRICE_QUESTION = re.compile(r"\b(harga|harganya|murah|mahal|biaya|tarif|promo|diskon)\b")
PRICE_ANSWER = re.compile(r"\b(rp|rupiah|ribu|promo|diskon|gratis)\b", re.IGNORECASE)
MAX_ANSWER_CHARS = 500


@dataclass(frozen=True)
class ChatSettings:
    """Nilai dari config/settings.yaml -> chatbot."""
    min_intent_confidence: float = 0.4
    min_domain_overlap: float = 0.2
    min_similarity: float = 0.3
    top_k: int = 5
    max_answer_seconds: float = 6
    cache_ttl_seconds: float = 3600
    cache_max_entries: int = 300
    owner_forward_per_minute: int = 5

    @classmethod
    def from_config(cls, cfg: dict) -> "ChatSettings":
        section = cfg.get("chatbot") or {}
        return cls(**{f.name: section[f.name] for f in fields(cls) if section.get(f.name) is not None})


@dataclass(frozen=True)
class ChatReply:
    reply: str
    intent: str
    confidence: float
    action: str                        # answer | direct_to_cashier | forward_to_owner | clarify | refuse
    source: str = "template"           # "gemini" | "template"
    fallback_reason: str | None = None
    references: tuple[str, ...] = ()
    forwarded: bool = False


def redact(text: str) -> str:
    """Menyamarkan email dan deret angka panjang (nomor HP, kartu) sebelum teks dikirim ke Gemini."""
    text = re.sub(r"\S+@\S+\.\S+", "[disamarkan]", text)
    return re.sub(r"\+?\d(?:[\s.-]?\d){5,}", "[disamarkan]", text)


def validate_answer(raw: str, context: str) -> str:
    text = re.sub(r"[*_`#]", "", raw).strip().strip('"').strip()
    if not text or len(text) > MAX_ANSWER_CHARS:
        raise GeminiError("invalid_output", "panjang_tidak_sesuai")
    if PRICE_ANSWER.search(text):
        raise GeminiError("invalid_output", "menyebut_harga_atau_promo")
    if set(re.findall(r"\d+", text)) - set(re.findall(r"\d+", context)):
        raise GeminiError("invalid_output", "angka_di_luar_konteks")
    return text


class ChatService:
    def __init__(self, intent_model: TextClassifier, sentiment_model: TextClassifier | None, knowledge: KnowledgeBase,
                 gemini: GeminiClient, settings: ChatSettings | None = None, notifier: OwnerNotifier | None = None,
                 vocabulary: set[str] | None = None):
        self.intent_model, self.sentiment_model = intent_model, sentiment_model
        self.knowledge, self.gemini, self.notifier = knowledge, gemini, notifier
        self.settings = settings or ChatSettings()
        self.replies: dict[str, str] = json.loads((PROMPTS_DIR / "chat_replies.json").read_text(encoding="utf-8"))
        self._vocabulary = frozenset((vocabulary or set()).union(*(content_words(d.search_text)
                                                                   for d in knowledge.docs)))
        self._prompt = (PROMPTS_DIR / "chatbot_answer.md").read_text(encoding="utf-8")
        self._cache: OrderedDict[tuple, tuple[float, ChatReply]] = OrderedDict()
        self._lock = threading.Lock()

    @classmethod
    def create(cls, gemini: GeminiClient, settings: ChatSettings, models_dir: Path = TEXT_MODELS_DIR,
               with_notifier: bool = True) -> "ChatService | None":
        """None bila model intent atau basis pengetahuan tidak bisa dimuat."""
        intent = TextClassifier.load(models_dir / "intent.joblib")
        if intent is None:
            return None
        try:
            knowledge = KnowledgeBase(gemini=gemini_embedder_from_env(), min_score=settings.min_similarity)
            vocabulary = set(json.loads((models_dir / "domain_vocabulary.json").read_text(encoding="utf-8")))
        except Exception as e:  # noqa: BLE001
            log.warning("Basis pengetahuan gagal dimuat: %s", type(e).__name__)
            return None
        return cls(intent, TextClassifier.load(models_dir / "sentiment.joblib"), knowledge, gemini, settings,
                   notifier_from_env(settings.owner_forward_per_minute) if with_notifier else None, vocabulary)

    # ------------------------------------------------------------ API utama
    def reply(self, message: str) -> ChatReply:
        result = self.intent_model.classify(message)
        intent, confidence = result.label, round(result.confidence, 3)

        def static(key: str, action: str, **extra) -> ChatReply:
            return ChatReply(self.replies[key], intent, confidence, action, **extra)

        if intent == OUT_OF_SCOPE:
            return static("di_luar_konteks", "refuse")
        if intent in GUARDED_INTENTS and \
                domain_overlap(message, self._vocabulary) < self.settings.min_domain_overlap:
            return static("di_luar_konteks", "refuse")  # kata pentingnya asing bagi domain Sarkop
        if confidence < self.settings.min_intent_confidence:
            return static("tidak_paham", "clarify")
        if intent == "sapaan":
            thanks = re.search(r"\b(makasih|terima kasih|thanks|thank)\b", normalize_text(message))
            return static("terima_kasih" if thanks else "sapaan", "answer")
        if intent == "pemesanan":
            return static("pemesanan", "direct_to_cashier")
        if intent == "status_pesanan":
            return static("status_pesanan", "answer")
        if intent == "keluhan":
            return self._complaint(message, static)
        if intent == "tanya_produk" and PRICE_QUESTION.search(normalize_text(message)):
            return static("harga", "direct_to_cashier")
        return self._answer(message, intent, confidence, static)

    def _complaint(self, message: str, static) -> ChatReply:
        sentiment = self.sentiment_model.classify(message).label if self.sentiment_model else None
        forwarded = bool(self.notifier and self.notifier.forward(message, sentiment))
        # Jangan mengaku sudah meneruskan bila pengirimannya gagal atau belum diatur.
        return static("keluhan_diteruskan" if forwarded else "keluhan_ke_kasir", "forward_to_owner", forwarded=forwarded)

    def _answer(self, message: str, intent: str, confidence: float, static) -> ChatReply:
        key = (intent, normalize_text(message))
        with self._lock:
            entry = self._cache.get(key)
            if entry and entry[0] > time.monotonic():
                self._cache.move_to_end(key)
                return entry[1]
        question = redact(message)
        hits, _ = self.knowledge.search(question, RAG_KINDS[intent], self.settings.top_k)
        if not hits or not hits[0].document.text:  # tidak ada yang cocok, atau pemilik belum mengisi info ini
            return static("tidak_tahu", "direct_to_cashier")
        hits = [h for h in hits if h.document.text]
        references = tuple(h.document.title for h in hits)
        context = "\n".join(f"- {h.document.text}" for h in hits)
        try:
            raw = self.gemini.ask(self._prompt.format(context=context, question=question),
                                  self.settings.max_answer_seconds)
            if "DI_LUAR_KONTEKS" in raw:
                answer = static("di_luar_konteks", "refuse", source="gemini")
            elif "TIDAK_TAHU" in raw:
                answer = static("tidak_tahu", "direct_to_cashier", source="gemini")
            else:
                answer = ChatReply(validate_answer(raw, context), intent, confidence, "answer", "gemini",
                                   references=references)
        except GeminiError as e:
            log.info("Chat memakai template: %s%s", e.reason, f" [{e.detail}]" if e.detail else "")
            return ChatReply(self._extractive(hits, intent), intent, confidence, "answer", "template", e.reason,
                             references)
        with self._lock:
            self._cache[key] = (time.monotonic() + self.settings.cache_ttl_seconds, answer)
            while len(self._cache) > self.settings.cache_max_entries:
                self._cache.popitem(last=False)
        return answer

    def _extractive(self, hits: list[Hit], intent: str) -> str:
        """Jawaban tanpa LLM: langsung dari dokumen yang ditemukan."""
        top = hits[0].document
        if intent == "info_usaha":
            return top.text
        if ":" in top.text and top.title.endswith("sering dipesan"):
            return f"{top.text} Untuk harga dan ketersediaan, silakan tanya kasir ya, Kak."
        names = [h.document.title for h in hits if not h.document.title.endswith("sering dipesan")][:3]
        return self.replies["menu_cocok"].format(items=", ".join(names))
