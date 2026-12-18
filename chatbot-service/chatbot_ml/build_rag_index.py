"""Membuat indeks embedding Gemini untuk RAG (opsional, memakai kuota embedding).

    python -m chatbot_ml.build_rag_index

Jalankan ulang setiap kali knowledge/ berubah. Tanpa indeks ini chatbot memakai embedding lokal.
"""
from __future__ import annotations

import argparse
import time

import httpx
import numpy as np
from dotenv import load_dotenv

from app.rag import GEMINI_INDEX, fingerprint, gemini_embedder_from_env, load_documents

from .config import ML_ROOT


def main(argv: list[str] | None = None, embedder=None, out=GEMINI_INDEX) -> None:
    ap = argparse.ArgumentParser(description="Membuat indeks embedding Gemini")
    ap.add_argument("--batch", type=int, default=50)
    ap.add_argument("--delay", type=float, default=5.0, help="jeda antar batch (detik)")
    args = ap.parse_args(argv)
    load_dotenv(ML_ROOT / ".env")
    embedder = embedder or gemini_embedder_from_env()
    if embedder is None:
        raise SystemExit("GEMINI_API_KEY belum diisi di chatbot-service/.env.")
    docs = load_documents()
    parts = []
    for i in range(0, len(docs), args.batch):
        if i and args.delay:
            time.sleep(args.delay)
        try:
            parts.append(embedder.embed([d.search_text for d in docs[i:i + args.batch]]))
        except httpx.HTTPStatusError as e:
            raise SystemExit(f"Embedding gagal: HTTP {e.response.status_code}. Indeks tidak dibuat.") from None
        except httpx.HTTPError as e:
            raise SystemExit(f"Embedding gagal: {type(e).__name__}. Indeks tidak dibuat.") from None
        print(f"{min(i + args.batch, len(docs))}/{len(docs)} dokumen")
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out, vectors=np.vstack(parts), model=embedder.name, fingerprint=fingerprint(docs))
    print(f"Selesai: {out.name} ({embedder.name})")


if __name__ == "__main__":
    main()
