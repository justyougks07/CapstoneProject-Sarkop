"""Retrieval untuk chatbot: basis pengetahuan -> embedding -> FAISS.

Dua embedding: Gemini (bila indeksnya sudah dibuat dengan `python -m estimator.build_rag_index`) dan lokal
(TF-IDF + SVD, dilatih dari basis pengetahuan saat service menyala). Lokal selalu ada sebagai cadangan.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path

import faiss
import httpx
import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.preprocessing import Normalizer

from estimator.config import ML_ROOT
from estimator.text_models import normalize_text

log = logging.getLogger(__name__)
KNOWLEDGE_DIR = ML_ROOT / "knowledge"
GEMINI_INDEX = ML_ROOT / "models" / "rag" / "gemini_index.npz"
EMBED_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:batchEmbedContents"
DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001"

CATEGORY_KEYWORDS = {
    "Minuman": "minuman minum",
    "Makanan Berat (Nasi)": "makanan berat makan nasi",
    "Makanan Berat (Mie)": "makanan berat makan mie kuah goreng",
    "Snack & Roti Bakar": "camilan cemilan snack makanan ringan roti bakar",
    "Topping & Tambahan": "topping tambahan",
    "Lainnya": "lain",
}
CATEGORY_NAMES = {
    "Minuman": "Minuman", "Makanan Berat (Nasi)": "Makanan berat nasi", "Makanan Berat (Mie)": "Makanan berat mie",
    "Snack & Roti Bakar": "Camilan dan roti bakar", "Topping & Tambahan": "Topping dan tambahan",
}
# field info_usaha.json -> (judul, kata kunci pencarian)
INFO_FIELDS = {
    "tentang": ("Tentang Sarkop", "tentang sarkop itu apa warkop di kota mana"),
    "jam_buka": ("Jam buka", "jam buka tutup operasional hari libur minggu malam pagi 24 jam masih buka"),
    "alamat": ("Alamat", "alamat lokasi letak posisi jalan apa dekat mana patokan arah maps cabang"),
    "kontak": ("Kontak", "kontak nomor telepon wa whatsapp instagram media sosial hubungi"),
    "pembayaran": ("Pembayaran", "bayar pembayaran qris kartu debit kredit transfer tunai cashless dompet digital"),
    "pesan_antar": ("Pesan antar", "pesan antar delivery diantar ke rumah kantor gofood grabfood ojek online ongkir"),
    "reservasi": ("Reservasi", "reservasi booking meja tempat rombongan acara ulang tahun sewa"),
    "fasilitas": ("Fasilitas", "fasilitas wifi internet parkir motor mobil mushola salat toilet ac ruangan merokok "
                               "smoking colokan tempat duduk luas anak kecil"),
}


@dataclass(frozen=True)
class Document:
    kind: str          # "menu" | "info"
    title: str
    text: str          # isi yang boleh dipakai menjawab; kosong = pemilik belum mengisi
    search_text: str   # isi yang di-embed


@dataclass(frozen=True)
class Hit:
    document: Document
    score: float


def load_documents(folder: Path = KNOWLEDGE_DIR) -> list[Document]:
    menu = json.loads((folder / "menu.json").read_text(encoding="utf-8"))
    info = json.loads((folder / "info_usaha.json").read_text(encoding="utf-8"))
    docs = []
    for key, (title, keywords) in INFO_FIELDS.items():
        text = str(info.get(key) or "").strip()
        docs.append(Document("info", title, text, f"{keywords} {text}".strip()))
    for category, name in CATEGORY_NAMES.items():
        popular = [m["name"] for m in menu if m["category"] == category and m["popular"]]
        if popular:
            docs.append(Document("menu", f"{name} yang sering dipesan",
                                 f"{name} yang sering dipesan di Sarkop: {', '.join(popular)}.",
                                 f"{CATEGORY_KEYWORDS[category]} apa saja favorit populer laris rekomendasi pilihan daftar menu"))
    for m in menu:
        name = CATEGORY_NAMES.get(m["category"], "Menu lain")
        docs.append(Document("menu", m["name"], f"{m['name']} (kategori: {name.lower()}).",
                             f"{m['name']} {CATEGORY_KEYWORDS[m['category']]}"))
    return docs


def fingerprint(docs: list[Document]) -> str:
    return hashlib.sha256("\n".join(d.search_text for d in docs).encode("utf-8")).hexdigest()


# Kata yang muncul di hampir semua pertanyaan, sehingga tidak membantu pencarian.
SEARCH_STOPWORDS = re.compile(r"\b(sarkop|menu|ada|apa|apakah|saja|tidak|kak|di|yang|dong|ya|bisa|sini|itu|daftar)\b")


class LocalEmbedder:
    """TF-IDF kata + potongan huruf, diringkas SVD (latent semantic analysis)."""
    name = "lokal (TF-IDF + SVD)"

    def __init__(self, texts: list[str], dimensions: int = 160):
        prep = dict(preprocessor=lambda t: SEARCH_STOPWORDS.sub(" ", normalize_text(t)), sublinear_tf=True)
        self._pipeline = Pipeline([
            ("tfidf", FeatureUnion([
                ("kata", TfidfVectorizer(token_pattern=r"(?u)\b\w+\b", **prep)),
                ("huruf", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), **prep)),
            ], transformer_weights={"kata": 1.0, "huruf": 0.7})),
            ("svd", TruncatedSVD(min(dimensions, len(texts) - 1), random_state=42)),
            ("norm", Normalizer(copy=False)),
        ])
        self.matrix = self._pipeline.fit_transform(texts).astype("float32")

    def embed(self, texts: list[str]) -> np.ndarray:
        return self._pipeline.transform(texts).astype("float32")


class GeminiEmbedder:
    def __init__(self, api_key: str, model: str, transport: httpx.BaseTransport | None = None):
        self.name = model
        self._key, self._model, self._transport = api_key, model, transport

    def embed(self, texts: list[str], timeout: float = 30) -> np.ndarray:
        body = {"requests": [{"model": f"models/{self._model}", "content": {"parts": [{"text": t}]}} for t in texts]}
        with httpx.Client(timeout=timeout, transport=self._transport) as c:
            r = c.post(EMBED_URL.format(model=self._model), json=body, headers={"x-goog-api-key": self._key})
        r.raise_for_status()
        vectors = np.array([e["values"] for e in r.json()["embeddings"]], dtype="float32")
        if vectors.shape[0] != len(texts):
            raise ValueError("jumlah embedding tidak sesuai")
        return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)


def _faiss_index(matrix: np.ndarray) -> faiss.Index:
    index = faiss.IndexFlatIP(matrix.shape[1])  # vektor sudah dinormalisasi: inner product = cosine
    index.add(np.ascontiguousarray(matrix))
    return index


class KnowledgeBase:
    def __init__(self, docs: list[Document] | None = None, gemini: GeminiEmbedder | None = None,
                 gemini_index: Path = GEMINI_INDEX, query_timeout: float = 2.0, min_score: float = 0.3):
        self.docs = docs if docs is not None else load_documents()
        self.min_score, self._query_timeout = min_score, query_timeout
        self._local = LocalEmbedder([d.search_text for d in self.docs])
        self._local_index = _faiss_index(self._local.matrix)
        self._gemini, self._gemini_index = gemini, None
        if gemini is not None:
            self._load_gemini_index(gemini_index)

    def _load_gemini_index(self, path: Path) -> None:
        if not path.exists():
            log.info("Indeks embedding Gemini belum dibuat; retrieval memakai embedding lokal.")
            return
        data = np.load(path, allow_pickle=False)
        if str(data["fingerprint"]) != fingerprint(self.docs) or str(data["model"]) != self._gemini.name:
            log.warning("Indeks embedding Gemini usang; jalankan ulang estimator.build_rag_index. Memakai lokal.")
            return
        self._gemini_index = _faiss_index(data["vectors"].astype("float32"))

    @property
    def active_embedding(self) -> str:
        return self._gemini.name if self._gemini_index is not None else self._local.name

    def search(self, query: str, kind: str, k: int = 5) -> tuple[list[Hit], str]:
        """Mengembalikan (hasil, nama embedding). Hasil lokal di bawah min_score dibuang."""
        if self._gemini_index is not None:
            try:
                return self._top(self._gemini_index, self._gemini.embed([query], self._query_timeout), kind, k), \
                    self._gemini.name
            except Exception as e:  # noqa: BLE001 - jangan catat isi error: bisa memuat pertanyaan
                log.warning("Embedding Gemini gagal (%s); memakai lokal.", type(e).__name__)
        hits = self._top(self._local_index, self._local.embed([query]), kind, k)
        return [h for h in hits if h.score >= self.min_score], self._local.name

    def _top(self, index: faiss.Index, vector: np.ndarray, kind: str, k: int) -> list[Hit]:
        scores, ids = index.search(np.ascontiguousarray(vector), len(self.docs))
        hits = (Hit(self.docs[i], float(s)) for s, i in zip(scores[0], ids[0]) if i >= 0 and self.docs[i].kind == kind)
        return [h for h, _ in zip(hits, range(k))]


def gemini_embedder_from_env() -> GeminiEmbedder | None:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    model = os.environ.get("GEMINI_EMBEDDING_MODEL", "").strip() or DEFAULT_EMBEDDING_MODEL
    return GeminiEmbedder(key, model) if key else None
