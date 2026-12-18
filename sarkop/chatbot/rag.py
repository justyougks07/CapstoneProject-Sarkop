"""Retrieval istilah ringan untuk chatbot owner (TF-IDF + SVD + cosine similarity numpy, tanpa faiss-cpu)."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.preprocessing import Normalizer

from .text_models import normalize_text

ASSETS_DIR = Path(__file__).resolve().parent / "assets"
SEARCH_STOPWORDS = re.compile(
    r"\b(sarkop|ada|apa|apakah|saja|tidak|di|yang|dong|ya|itu|ini|arti|artinya|maksud|maksudnya|jelaskan|istilah|tolong)\b"
)


@dataclass(frozen=True)
class Document:
    title: str
    text: str
    search_text: str


@dataclass(frozen=True)
class Hit:
    document: Document
    score: float


def load_documents(path: Path | None = None) -> list[Document]:
    p = path or (ASSETS_DIR / "glossary.json")
    rows = json.loads(p.read_text(encoding="utf-8"))
    return [Document(r["title"], r["text"], f"{r['title']} {r['keywords']} {r['text']}") for r in rows]


def _clean_query(text: str) -> str:
    cleaned = SEARCH_STOPWORDS.sub(" ", normalize_text(text))
    return " ".join(cleaned.split()) or normalize_text(text)


class KnowledgeBase:
    """Basis pengetahuan istilah dashboard dengan pencocokan vektor lokal yang ringan."""

    def __init__(self, docs: list[Document] | None = None, min_score: float = 0.2):
        self.docs = docs if docs is not None else load_documents()
        self.min_score = min_score
        corpus = [_clean_query(d.search_text) for d in self.docs]
        n_docs = len(corpus)
        n_comp = max(2, min(24, n_docs - 1)) if n_docs > 2 else 1
        self._pipe = Pipeline([
            ("vec", FeatureUnion([
                ("word", TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True)),
                ("char", TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True)),
            ])),
            ("svd", TruncatedSVD(n_components=n_comp, random_state=42)),
            ("norm", Normalizer()),
        ])
        self._matrix = np.asarray(self._pipe.fit_transform(corpus), dtype=np.float32)

    def search(self, query: str, top_k: int = 3) -> tuple[list[Hit], str]:
        if not self.docs:
            return [], "local"
        q = _clean_query(query)
        q_vec = np.asarray(self._pipe.transform([q]), dtype=np.float32)[0]
        scores = self._matrix @ q_vec
        order = np.argsort(-scores)[:top_k]
        hits = [Hit(self.docs[int(i)], float(scores[int(i)])) for i in order if float(scores[int(i)]) >= self.min_score]
        return hits, "local"
