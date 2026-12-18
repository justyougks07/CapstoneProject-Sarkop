"""Chatbot owner: intent -> fakta dari dashboard atau RAG istilah -> Gemini merangkai kalimat -> angka diperiksa."""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, fields, replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

from chatbot_ml.config import ML_ROOT
from chatbot_ml.text_models import TextClassifier, content_words, domain_overlap, normalize_text

from .gemini_client import PROMPTS_DIR, GeminiClient, GeminiError
from .owner_data import TOPICS, DashboardClient, DashboardError, get_facts
from .owner_filters import Period, parse_period, parse_store, rentang
from .rag import KnowledgeBase, gemini_embedder_from_env

log = logging.getLogger(__name__)
TEXT_MODELS_DIR = ML_ROOT / "models" / "text"
OUT_OF_SCOPE, UNAVAILABLE, GLOSSARY = "di_luar_konteks", "belum_tersedia", "istilah"
WITA = timezone(timedelta(hours=8))
MAX_ANSWER_CHARS = 700
NUMBER = re.compile(r"\d+(?:[.,]\d+)*")
SCALE_WORDS = re.compile(r"\b(ribu|ribuan|juta|jutaan|miliar|setengah|puluhan|ratusan|lusinan)\b", re.IGNORECASE)
UP = re.compile(r"\b(naik|meningkat|peningkatan|kenaikan|tumbuh|membaik)\b", re.IGNORECASE)
DOWN = re.compile(r"\b(turun|menurun|penurunan|merosot|anjlok|memburuk)\b", re.IGNORECASE)

# Pengaman tetap: pertanyaan laba atau ramalan tidak boleh terjawab dengan angka omzet hanya karena model salah tebak.
NOT_IN_DATA = re.compile(
    r"\b(laba\w*|untung\w*|keuntungan\w*|menguntungkan|profit\w*|margin\w*|hpp|harga pokok|rugi\w*|kerugian\w*|modal\w*|stok\w*|stock|"
    r"bahan baku|biaya\w*|pengeluaran\w*|gaji\w*|utang\w*|hutang\w*|pajak\w*|supplier|pemasok|pesaing\w*|kompetitor\w*|prediksi\w*|"
    r"ramal\w*|perkiraan\w*|perkirakan|proyeksi\w*|target\w*|besok|lusa|(hari|minggu|bulan|tahun) depan)\b"
    r"|^(tolong )?(hapus|ubah|ganti|naikkan|turunkan|catat|batalkan|tambahkan)\b")


@dataclass(frozen=True)
class OwnerChatSettings:
    """Nilai dari config/settings.yaml -> owner_chat."""
    min_intent_confidence: float = 0.3
    min_domain_overlap: float = 0.2
    min_similarity: float = 0.2
    top_k: int = 3
    max_answer_seconds: float = 8
    dashboard_timeout_seconds: float = 10
    cache_ttl_seconds: float = 120
    cache_max_entries: int = 200

    @classmethod
    def from_config(cls, cfg: dict) -> "OwnerChatSettings":
        section = cfg.get("owner_chat") or {}
        return cls(**{f.name: section[f.name] for f in fields(cls) if section.get(f.name) is not None})


@dataclass(frozen=True)
class Previous:
    """Konteks giliran sebelumnya, dikirim balik oleh klien supaya server tidak menyimpan percakapan."""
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
    visual: dict | None = None         # kartu, grafik, dan peringkat untuk halaman owner (angka sama dengan facts)
    data_until: str | None = None      # tanggal terakhir yang ada datanya


def redact(text: str) -> str:
    """Menyamarkan email dan nomor panjang sebelum teks dikirim ke Gemini."""
    text = re.sub(r"\S+@\S+\.\S+", "[disamarkan]", text)
    return re.sub(r"\+?\d(?:[\s.-]?\d){7,}", "[disamarkan]", text)


def validate_answer(raw: str, facts: list[str], stores: list[str] = ()) -> str:
    """Menolak jawaban yang angkanya, arahnya, atau cabangnya tidak ada di fakta."""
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
    def __init__(self, intent_model: TextClassifier, knowledge: KnowledgeBase, gemini: GeminiClient,
                 dashboard: DashboardClient, settings: OwnerChatSettings | None = None,
                 vocabulary: set[str] | None = None, today: Callable[[], date] | None = None):
        self.intent_model, self.knowledge, self.gemini, self.dashboard = intent_model, knowledge, gemini, dashboard
        self.settings = settings or OwnerChatSettings()
        self.today = today or (lambda: datetime.now(WITA).date())
        self.replies: dict[str, str] = json.loads((PROMPTS_DIR / "owner_replies.json").read_text(encoding="utf-8"))
        self._prompt = (PROMPTS_DIR / "owner_answer.md").read_text(encoding="utf-8")
        self._vocabulary = frozenset((vocabulary or set()).union(*(content_words(d.search_text) for d in knowledge.docs)))
        self._cache: OrderedDict[tuple, tuple[float, OwnerReply]] = OrderedDict()
        self._lock = threading.Lock()

    @classmethod
    def create(cls, gemini: GeminiClient, settings: OwnerChatSettings, dashboard: DashboardClient | None = None,
               models_dir: Path = TEXT_MODELS_DIR, **kw) -> "OwnerChatService | None":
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
        if dashboard is None:
            from .local_dashboard import DashboardSource  # API dashboard bila diatur, selain itu items_all.csv
            dashboard = DashboardSource(DashboardClient(timeout=settings.dashboard_timeout_seconds))
        return cls(intent, knowledge, gemini, dashboard, settings, vocabulary, **kw)

    # ------------------------------------------------------------ API utama
    PERIOD_CHOICES = {"hari_ini": "hari ini", "kemarin": "kemarin", "minggu_ini": "minggu ini", "7_hari": "7 hari terakhir",
                      "bulan_ini": "bulan ini", "bulan_lalu": "bulan lalu", "30_hari": "30 hari terakhir"}

    def reply(self, message: str, previous: Previous | None = None, store: str | None = None,
              period: str | None = None) -> OwnerReply:
        """store dan period berasal dari tombol pilihan di halaman owner.

        Urutan prioritas: yang disebut di kalimat, lalu tombol pilihan, lalu konteks pertanyaan sebelumnya.
        store "semua" berarti semua cabang.
        """
        return self._reply(message, previous, (store, period))

    def _reply(self, message: str, previous: Previous | None, choice: tuple) -> OwnerReply:
        result = self.intent_model.classify(message)
        intent, confidence = result.label, round(result.confidence, 3)
        previous = previous or Previous()
        if intent in TOPICS and NOT_IN_DATA.search(normalize_text(message)):
            intent = UNAVAILABLE

        # "kalau jatinangor?" atau "bulan lalu?": hanya filter yang berubah, topiknya masih yang tadi.
        if previous.intent in TOPICS and self._only_filters(message):
            return self._from_dashboard(message, previous.intent, 1.0, previous, choice)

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
        return self._from_dashboard(message, intent, confidence, Previous(), choice)

    def _only_filters(self, message: str) -> bool:
        """Benar bila setelah cabang, periode, dan kata sambung dibuang tidak ada kata lain yang tersisa."""
        text = normalize_text(message)
        left = re.sub(r"\b(kalau|kalo|yang|di|untuk|buat|bagaimana|dengan|terus|lalu|dan|nya|sarkop|cabang|tanjung|satu|jatinangor|"
                      r"semua|hari|ini|kemarin|kemaren|minggu|pekan|bulan|terakhir|seminggu|sebulan|januari|februari|maret|april|"
                      r"mei|juni|juli|agustus|september|oktober|november|desember|dong|ya|\d+)\b", " ", text).split()
        return bool(text) and not left and (parse_period(message, self.today()) is not None
                                            or re.search(r"\b(tanjung|jatinangor|semua)\b", text) is not None)

    # ------------------------------------------------------------ dua sumber jawaban
    def _from_glossary(self, message: str, confidence: float) -> OwnerReply:
        question = redact(message)
        hits, _ = self.knowledge.search(question, self.settings.top_k)
        if not hits:
            return OwnerReply(self.replies["istilah_tidak_ada"], GLOSSARY, confidence, "answer")
        facts = [f"{h.document.title}: {h.document.text}" for h in hits]
        base = OwnerReply(hits[0].document.text, GLOSSARY, confidence, "answer", facts=tuple(facts),
                          references=tuple(f"Istilah: {h.document.title}" for h in hits))
        return self._write(question, base, (GLOSSARY, normalize_text(message)))

    def _from_dashboard(self, message: str, intent: str, confidence: float, previous: Previous,
                        choice: tuple = (None, None)) -> OwnerReply:
        def fail(reason: str) -> OwnerReply:
            key = f"dashboard_{reason}" if f"dashboard_{reason}" in self.replies else "dashboard_gagal"
            return OwnerReply(self.replies[key], intent, confidence, "unavailable", fallback_reason=f"dashboard_{reason}")

        today = self.today()
        try:
            meta = self.dashboard.get("/meta")
            stores = meta["stores"]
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
            facts = get_facts(intent, self.dashboard, store, period, message, meta, visual=visual)
        except DashboardError as e:
            log.info("Dashboard tidak menjawab: %s", e.reason)
            return fail(e.reason)
        except (KeyError, TypeError, ValueError, AttributeError) as e:  # bentuk respons API dashboard berubah
            log.warning("Respons dashboard tidak sesuai: %s", type(e).__name__)
            return fail("format")
        if not facts:
            if not period or not meta["data_to"]:
                return OwnerReply(self.replies["tanpa_data"], intent, confidence, "answer", store=store)
            text = self.replies["kosong"].format(where=store or "semua cabang", period=rentang(period.start, period.end),
                                                 available=rentang(meta["data_from"], meta["data_to"]))
            return OwnerReply(text, intent, confidence, "answer", store=store, period=period, references=(title,),
                              data_until=meta["data_to"])
        source = getattr(self.dashboard, "label", None)
        refs = (f"{title} · {source}",) if source else (title,)
        base = OwnerReply("\n".join(facts), intent, confidence, "answer", facts=tuple(facts), references=refs,
                          store=store, period=period, visual=visual or None, data_until=meta["data_to"])
        return self._write(redact(message), base, (intent, normalize_text(message), tuple(facts)), stores)

    # ------------------------------------------------------------ penulisan oleh Gemini
    def _write(self, question: str, base: OwnerReply, key: tuple, stores: list[str] = ()) -> OwnerReply:
        """base sudah berisi jawaban template; Gemini hanya memperhalus kalimatnya."""
        with self._lock:
            entry = self._cache.get(key)
            if entry and entry[0] > time.monotonic():
                self._cache.move_to_end(key)
                return replace(entry[1], confidence=base.confidence, store=base.store, period=base.period,
                               visual=base.visual, data_until=base.data_until)
        try:
            prompt = self._prompt.replace("{facts}", "\n".join(f"- {f}" for f in base.facts)).replace("{question}", question)
            raw = self.gemini.ask(prompt, self.settings.max_answer_seconds)
            if "DI_LUAR_KONTEKS" in raw:
                answer = replace(base, reply=self.replies["di_luar_konteks"], action="refuse", source="gemini", facts=(),
                                 references=(), visual=None)
            elif "TIDAK_TAHU" in raw:
                # Fakta tetap ditampilkan: owner bisa menilai sendiri walau pertanyaannya tidak terjawab langsung.
                answer = replace(base, reply="Data yang ada belum menjawab itu secara langsung. Yang tersedia:\n" + base.reply,
                                 source="gemini")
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
