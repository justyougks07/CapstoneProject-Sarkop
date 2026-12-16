"""Normalisasi teks dan pemuatan model klasifikasi (intent chatbot dan sentimen ulasan)."""
from __future__ import annotations

import logging
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import joblib

log = logging.getLogger(__name__)

# Singkatan yang umum di chat, disamakan supaya data latih yang kecil tetap berguna.
SLANG = {
    "ga": "tidak", "gak": "tidak", "nggak": "tidak", "ngga": "tidak", "gk": "tidak", "tdk": "tidak", "enggak": "tidak",
    "yg": "yang", "dgn": "dengan", "sy": "saya", "aku": "saya", "gue": "saya", "blm": "belum", "udah": "sudah",
    "udh": "sudah", "sdh": "sudah", "bgt": "banget", "brp": "berapa", "jd": "jadi", "pesen": "pesan", "kk": "kak",
    "kakak": "kak", "min": "admin", "dmn": "di mana", "dimana": "di mana", "gimana": "bagaimana", "gmn": "bagaimana",
    "aja": "saja", "apk": "apa", "trs": "terus", "krn": "karena", "utk": "untuk", "bikinin": "buatkan",
}


def normalize_text(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text)).lower()
    words = re.sub(r"[^\w\s]", " ", text).split()
    return " ".join(SLANG.get(w, w) for w in words)


# Kata umum yang tidak menunjukkan topik.
FUNCTION_WORDS = frozenset("""
ada adalah admin agar akan apa apakah atau bagaimana banget belum berapa bisa boleh buat coba cara dan dari dengan di
dong dulu gitu hari harus ini itu jadi jangan juga kah kak kalau kamu kapan karena ke kenapa kita kok lagi lah lain mana
masih mau mohon nya oleh pada paling para per saat saja sama sampai sangat saya sebagai sekarang semua seperti siapa
sudah tadi tapi terus tidak tolong untuk ya yang yuk yah deh sih nih
""".split())


def content_words(text: str) -> set[str]:
    words = set()
    for w in normalize_text(text).split():
        w = w[:-3] if w.endswith("nya") and len(w) > 5 else w
        if len(w) > 2 and not w.isdigit() and w not in FUNCTION_WORDS:
            words.add(w)
    return words


def domain_overlap(text: str, vocabulary: set[str] | frozenset[str]) -> float:
    """Bagian kata penting yang dikenal di domain Sarkop. 1.0 bila tidak ada kata penting."""
    words = content_words(text)
    return len(words & vocabulary) / len(words) if words else 1.0


@dataclass(frozen=True)
class Classification:
    label: str
    confidence: float
    scores: dict[str, float]


class TextClassifier:
    def __init__(self, pipeline):
        self.pipeline = pipeline

    @classmethod
    def load(cls, path: str | Path) -> "TextClassifier | None":
        try:
            return cls(joblib.load(path))
        except Exception as e:  # noqa: BLE001 - endpoint terkait menjawab 503, /predict tetap jalan
            log.warning("Model teks %s gagal dimuat: %s", Path(path).name, type(e).__name__)
            return None

    def classify(self, text: str) -> Classification:
        probs = self.pipeline.predict_proba([text])[0]
        scores = {str(c): round(float(p), 4) for c, p in zip(self.pipeline.classes_, probs)}
        label = max(scores, key=scores.get)
        return Classification(label, scores[label], scores)
