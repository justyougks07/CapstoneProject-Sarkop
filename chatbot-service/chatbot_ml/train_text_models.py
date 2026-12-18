"""Melatih model intent (chatbot owner) dan sentimen (ulasan), lalu menulis perbandingannya.

    python -m chatbot_ml.train_text_models

- Intent: data/intent/intent_dataset.csv (kalimat buatan, BUKAN pertanyaan owner asli).
- Sentimen: SmSA dari IndoNLU, diunduh otomatis ke data/raw/smsa/ bila belum ada.
Konfigurasi dipilih dari validasi (cross-validation untuk intent), lalu data uji dihitung sekali.
"""
from __future__ import annotations

import hashlib
import json
import random
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import httpx
import joblib
import numpy as np
import pandas as pd
from sklearn.base import clone
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, f1_score
from sklearn.model_selection import StratifiedKFold
from sklearn.naive_bayes import ComplementNB
from sklearn.pipeline import FeatureUnion, Pipeline

from .config import resolve
from .text_models import content_words, normalize_text

SEED = 42
SMSA_URL = "https://raw.githubusercontent.com/IndoNLP/indonlu/master/dataset/smsa_doc-sentiment-prosa/{}_preprocess.tsv"
SMSA_SHA256 = {
    "train": "50f38ceed9b31521bf1581e126620532cc9b790712938159a2cdcf6906977a9b",
    "valid": "6ab41ddc9d58a35086f05ebd2e209c74cb03d87d4f51d6abdfba674eafbefa74",
    "test": "4e8016daa8e4e1b193f2a28a79d3a7804dd4e3f926a3ab7e8a64264f5f416a6f",
}
LABEL_ID = {"positive": "positif", "negative": "negatif", "neutral": "netral"}


def pipeline(classifier, max_features: int | None = None) -> Pipeline:
    return Pipeline([
        ("tfidf", FeatureUnion([
            ("kata", TfidfVectorizer(preprocessor=normalize_text, token_pattern=r"(?u)\b\w+\b", ngram_range=(1, 2),
                                     sublinear_tf=True, max_features=max_features)),
            ("huruf", TfidfVectorizer(preprocessor=normalize_text, analyzer="char_wb", ngram_range=(2, 4),
                                      sublinear_tf=True, max_features=max_features)),
        ])),
        ("clf", classifier),
    ])


def logreg(c: float, balanced: bool) -> LogisticRegression:
    return LogisticRegression(alpha=1 / c, class_weight="balanced" if balanced else None, max_iter=2000, random_state=SEED)


# ------------------------------------------------------------------ intent
AUGMENT_SUFFIXES = ("di jatinangor", "di tanjung satu", "bulan ini", "bulan lalu", "minggu ini", "minggu lalu", "kemarin",
                    "bulan november", "7 hari terakhir")
DATED_INTENTS = ("ringkasan_omzet", "jam_ramai", "performa_menu", "ide_paket", "metode_bayar", "belum_tersedia")


def augment(df: pd.DataFrame, share: float = 0.5, seed: int = SEED) -> pd.DataFrame:
    """Augmentasi: sebagian kalimat diberi cabang atau periode, supaya keterangan itu tidak mengubah intent."""
    rng = random.Random(seed)
    rows = [(f"{t} {rng.choice(AUGMENT_SUFFIXES)}", i) for t, i in zip(df.text, df.intent)
            if i in DATED_INTENTS and rng.random() < share]
    return pd.concat([df[["text", "intent"]], pd.DataFrame(rows, columns=["text", "intent"])], ignore_index=True)


def train_intent() -> tuple[Pipeline, dict]:
    df = pd.read_csv(resolve("data/intent/intent_dataset.csv"))
    train, test = (df[df.split == s][["text", "intent"]].reset_index(drop=True) for s in ("train", "test"))
    candidates = {
        "ComplementNB": pipeline(ComplementNB(alpha=0.3)),
        "LogisticRegression C=10 tanpa bobot": pipeline(logreg(10, False)),
        "LogisticRegression C=10 berbobot kelas": pipeline(logreg(10, True)),
        "LogisticRegression C=30 berbobot kelas": pipeline(logreg(30, True)),
    }
    folds = list(StratifiedKFold(5, shuffle=True, random_state=SEED).split(train.text, train.intent))
    results = []
    for name, model in candidates.items():
        for use_aug in (False, True):
            pred = np.empty(len(train), dtype=object)
            for tr, va in folds:  # augmentasi hanya di bagian latih tiap fold
                part = augment(train.iloc[tr]) if use_aug else train.iloc[tr]
                pred[va] = clone(model).fit(part.text, part.intent).predict(train.text.iloc[va])
            results.append({"model": name, "augmentasi": use_aug,
                            "macro_f1": round(f1_score(train.intent, pred, average="macro"), 4),
                            "accuracy": round(accuracy_score(train.intent, pred), 4)})
    best = max(results, key=lambda r: r["macro_f1"])
    final_train = augment(train) if best["augmentasi"] else train
    model = clone(candidates[best["model"]]).fit(final_train.text, final_train.intent)
    pred = model.predict(test.text)
    # Pengaman kedua chatbot: kata yang dikenal di domain ini, termasuk nama menu.
    texts = [*train.text[train.intent != "di_luar_konteks"],
             *(m["name"] for m in json.loads(resolve("knowledge/menu.json").read_text(encoding="utf-8")))]
    vocabulary = sorted(set().union(*map(content_words, texts)))
    (resolve("models/text") / "domain_vocabulary.json").write_text(json.dumps(vocabulary, ensure_ascii=False) + "\n",
                                                                   encoding="utf-8")
    return model, {
        "data": "kalimat buatan, bukan pertanyaan owner asli", "n_train": len(train), "n_train_augmented": len(final_train),
        "n_test": len(test), "class_counts_train": dict(Counter(train.intent)), "candidates": results, "selected": best,
        "test": {"macro_f1": round(f1_score(test.intent, pred, average="macro"), 4),
                 "accuracy": round(accuracy_score(test.intent, pred), 4),
                 "per_class": per_class(test.intent, pred)},
    }


# ------------------------------------------------------------------ sentimen
def load_smsa(split: str, folder: Path) -> pd.DataFrame:
    path = folder / f"{split}.tsv"
    if not path.exists():
        folder.mkdir(parents=True, exist_ok=True)
        r = httpx.get(SMSA_URL.format(split), timeout=60, follow_redirects=True)
        r.raise_for_status()
        path.write_bytes(r.content)
    if hashlib.sha256(path.read_bytes()).hexdigest() != SMSA_SHA256[split]:
        raise SystemExit(f"Isi {path.name} berbeda dari versi yang dipakai saat pengembangan. Hapus lalu unduh ulang.")
    df = pd.read_csv(path, sep="\t", header=None, names=["text", "label"], quoting=3)
    df["label"] = df["label"].map(LABEL_ID)
    return df


def train_sentiment() -> tuple[Pipeline, dict]:
    folder = resolve("data/raw/smsa")
    train, valid, test = (load_smsa(s, folder) for s in ("train", "valid", "test"))
    # Teks yang juga ada di validasi/uji dikeluarkan dari data latih.
    held_out = set(valid.text.map(normalize_text)) | set(test.text.map(normalize_text))
    before = len(train)
    train = train[~train.text.map(normalize_text).isin(held_out)]
    size = 30000
    candidates = {
        "ComplementNB": pipeline(ComplementNB(alpha=0.5), size),
        "LogisticRegression tanpa bobot": pipeline(logreg(3, False), size),
        "LogisticRegression berbobot kelas": pipeline(logreg(3, True), size),
    }
    results, fitted = [], {}
    for name, model in candidates.items():
        fitted[name] = model.fit(train.text, train.label)
        pred = model.predict(valid.text)
        results.append({"model": name, "macro_f1": round(f1_score(valid.label, pred, average="macro"), 4),
                        "accuracy": round(accuracy_score(valid.label, pred), 4),
                        "f1_netral": round(f1_score(valid.label, pred, labels=["netral"], average="macro"), 4)})
    best = max(results, key=lambda r: r["macro_f1"])
    model = fitted[best["model"]]
    pred = model.predict(test.text)
    return model, {
        "data": "SmSA (IndoNLU), ulasan publik, bukan ulasan Sarkop", "n_train": len(train),
        "n_removed_overlap": before - len(train), "n_valid": len(valid), "n_test": len(test),
        "class_counts_train": dict(Counter(train.label)), "candidates": results, "selected": best,
        "test": {"macro_f1": round(f1_score(test.label, pred, average="macro"), 4),
                 "accuracy": round(accuracy_score(test.label, pred), 4), "per_class": per_class(test.label, pred)},
    }


def per_class(y, pred) -> dict:
    rep = classification_report(y, pred, output_dict=True, zero_division=0)
    return {k: {"precision": round(v["precision"], 3), "recall": round(v["recall"], 3), "f1": round(v["f1-score"], 3),
                "n": int(v["support"])}
            for k, v in rep.items() if isinstance(v, dict) and not k.endswith("avg")}


def render(meta: dict) -> str:
    lines = ["# Model teks: intent chatbot owner dan sentimen ulasan", ""]
    for key, title in (("intent", "Klasifikasi intent"), ("sentiment", "Sentimen ulasan")):
        m = meta[key]
        lines += [f"## {title}", "", f"Data: {m['data']}. Jumlah per kelas (latih): "
                  + ", ".join(f"{k} {v}" for k, v in m["class_counts_train"].items()) + ".", "",
                  "| Konfigurasi | Macro-F1 validasi | Akurasi validasi |", "|---|---|---|"]
        for r in m["candidates"]:
            name = r["model"] + ({True: ", dengan augmentasi", False: ", tanpa augmentasi"}[r["augmentasi"]]
                                 if "augmentasi" in r else "")
            mark = "**" if r == m["selected"] else ""
            lines.append(f"| {mark}{name}{mark} | {r['macro_f1']:.3f} | {r['accuracy']:.3f} |")
        lines += ["", f"**Data uji terpisah (n={m['n_test']}):** macro-F1 {m['test']['macro_f1']:.3f}, "
                  f"akurasi {m['test']['accuracy']:.3f}.", "", "| Kelas | Precision | Recall | F1 | n |", "|---|---|---|---|---|"]
        lines += [f"| {k} | {v['precision']:.3f} | {v['recall']:.3f} | {v['f1']:.3f} | {v['n']} |"
                  for k, v in m["test"]["per_class"].items()]
        lines.append("")
    return "\n".join(lines)


def main() -> None:
    out = resolve("models/text")
    out.mkdir(parents=True, exist_ok=True)
    meta = {"trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    for key, fn in (("intent", train_intent), ("sentiment", train_sentiment)):
        model, meta[key] = fn()
        joblib.dump(model, out / f"{key}.joblib", compress=3)
        print(f"{key}: {meta[key]['selected']} | uji macro-F1 {meta[key]['test']['macro_f1']}")
    (out / "metadata.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    resolve("reports/text_models.md").write_text(render(meta), encoding="utf-8")


if __name__ == "__main__":
    main()
