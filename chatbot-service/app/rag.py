"""Retrieval istilah untuk chatbot owner: basis pengetahuan -> embedding -> FAISS.

Dua embedding: Gemini (bila indeksnya sudah dibuat dengan `python -m chatbot_ml.build_rag_index`) dan lokal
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

from chatbot_ml.config import ML_ROOT
from chatbot_ml.text_models import normalize_text

log = logging.getLogger(__name__)
KNOWLEDGE_DIR = ML_ROOT / "knowledge"
GEMINI_INDEX = ML_ROOT / "models" / "rag" / "gemini_index.npz"
EMBED_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:batchEmbedContents"
DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001"

@dataclass(frozen=True)
class Document:
    title: str
    text: str          # isi yang boleh dipakai menjawab
    search_text: str   # isi yang di-embed


@dataclass(frozen=True)
class Hit:
    document: Document
    score: float


def load_documents(folder: Path = KNOWLEDGE_DIR) -> list[Document]:
    """Penjelasan istilah dashboard. Angka penjualan TIDAK ada di sini: angka diambil langsung dari API dashboard."""
    rows = json.loads((folder / "glossary.json").read_text(encoding="utf-8"))
    return [Document(r["title"], r["text"], f"{r['title']} {r['keywords']} {r['text']}") for r in rows]


def fingerprint(docs: list[Document]) -> str:
    return hashlib.sha256("\n".join(d.search_text for d in docs).encode("utf-8")).hexdigest()


# Kata yang muncul di hampir semua pertanyaan, sehingga tidak membantu pencarian.
SEARCH_STOPWORDS = re.compile(r"\b(sarkop|ada|apa|apakah|saja|tidak|di|yang|dong|ya|itu|ini|arti|artinya|maksud|maksudnya|jelaskan|istilah|tolong)\b")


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
            log.warning("Indeks embedding Gemini usang; jalankan ulang chatbot_ml.build_rag_index. Memakai lokal.")
            return
        self._gemini_index = _faiss_index(data["vectors"].astype("float32"))

    @property
    def active_embedding(self) -> str:
        return self._gemini.name if self._gemini_index is not None else self._local.name

    def search(self, query: str, k: int = 3) -> tuple[list[Hit], str]:
        """Mengembalikan (hasil, nama embedding). Hasil lokal di bawah min_score dibuang."""
        if self._gemini_index is not None:
            try:
                return self._top(self._gemini_index, self._gemini.embed([query], self._query_timeout), k), \
                    self._gemini.name
            except Exception as e:  # noqa: BLE001 - jangan catat isi error: bisa memuat pertanyaan
                log.warning("Embedding Gemini gagal (%s); memakai lokal.", type(e).__name__)
        hits = self._top(self._local_index, self._local.embed([query]), k)
        return [h for h in hits if h.score >= self.min_score], self._local.name

    def _top(self, index: faiss.Index, vector: np.ndarray, k: int) -> list[Hit]:
        scores, ids = index.search(np.ascontiguousarray(vector), min(k, len(self.docs)))
        return [Hit(self.docs[i], float(s)) for s, i in zip(scores[0], ids[0]) if i >= 0]


def gemini_embedder_from_env() -> GeminiEmbedder | None:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    model = os.environ.get("GEMINI_EMBEDDING_MODEL", "").strip() or DEFAULT_EMBEDDING_MODEL
    return GeminiEmbedder(key, model) if key else None
