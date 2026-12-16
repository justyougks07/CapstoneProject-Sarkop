"""Menguji chatbot dengan pertanyaan di luar konteks dan pertanyaan wajar.

    python -m estimator.eval_chat            # tanpa Gemini: penolakan dan pemilihan jalur
    python -m estimator.eval_chat --gemini   # jawaban RAG dari Gemini asli (memakai kuota)

Penolakan di luar konteks ditentukan model intent dan pengaman kosakata, jadi hasilnya asli walau tanpa Gemini.
Hasil: reports/chat_eval.md dan .json (atau chat_eval_gemini.* dengan --gemini).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

from app.chatbot import OUT_OF_SCOPE, ChatService, ChatSettings
from app.gemini_client import GeminiClient, MessageSettings

from .config import ML_ROOT, load_config, resolve

DELAY_SECONDS = 5.0


def run(service: ChatService, delay: float = 0.0) -> dict:
    with open(resolve("data/intent/chat_eval.csv"), encoding="utf-8") as f:
        questions = list(csv.DictReader(f))
    rows = []
    for q in questions:
        r = service.reply(q["text"])
        if delay and (r.source == "gemini" or r.fallback_reason):
            time.sleep(delay)
        rows.append({"question": q["text"], "expected": q["expected_intent"], "intent": r.intent, "action": r.action,
                     "source": r.source, "fallback_reason": r.fallback_reason, "reply": r.reply})
    out = [r for r in rows if r["expected"] == OUT_OF_SCOPE]
    inside = [r for r in rows if r["expected"] != OUT_OF_SCOPE]
    return {
        "evaluated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "out_of_scope": {"total": len(out), "refused": sum(r["action"] == "refuse" for r in out),
                         "clarify": sum(r["action"] == "clarify" for r in out)},
        "in_scope": {"total": len(inside), "correct_intent": sum(r["intent"] == r["expected"] for r in inside),
                     "wrongly_refused": sum(r["action"] == "refuse" for r in inside)},
        "answer_sources": dict(Counter(r["source"] for r in inside if r["action"] == "answer")),
        "rows": rows,
    }


def render(r: dict) -> str:
    o, i = r["out_of_scope"], r["in_scope"]
    lines = ["# Uji chatbot", "",
             f"- Waktu (UTC): {r['evaluated_at']}",
             f"- Model jawaban: {('Gemini asli `' + r['gemini_model'] + '`') if r['gemini_model'] else 'tanpa Gemini (jawaban template dari hasil pencarian)'}",
             f"- Embedding: {r['embedding']}",
             "- Pertanyaan dibuat untuk pengujian, bukan chat pelanggan asli.", "",
             f"**Di luar konteks: {o['refused']} dari {o['total']} ditolak**, {o['clarify']} diminta menulis ulang, "
             f"{o['total'] - o['refused'] - o['clarify']} lolos ke jalur lain.", "",
             f"**Pertanyaan wajar: {i['correct_intent']} dari {i['total']} masuk jalur yang benar**, "
             f"{i['wrongly_refused']} salah ditolak.", "",
             "## Pertanyaan di luar konteks", "", "| Pertanyaan | Tindakan | Intent |", "|---|---|---|"]
    label = {"refuse": "Ditolak", "clarify": "Minta tulis ulang"}
    lines += [f"| {x['question']} | {label.get(x['action'], '**Lolos**')} | {x['intent']} |"
              for x in r["rows"] if x["expected"] == OUT_OF_SCOPE]
    lines += ["", "## Pertanyaan wajar", "", "| Pertanyaan | Intent | Sumber | Jawaban |", "|---|---|---|---|"]
    lines += [f"| {x['question']} | {x['intent']}{'' if x['intent'] == x['expected'] else ' (seharusnya ' + x['expected'] + ')'}"
              f" | {x['source']} | {x['reply'].replace('|', '/')} |" for x in r["rows"] if x["expected"] != OUT_OF_SCOPE]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None, reports_dir: Path | None = None) -> dict:
    ap = argparse.ArgumentParser(description="Uji chatbot")
    ap.add_argument("--gemini", action="store_true", help="pakai Gemini asli untuk jawaban RAG")
    args = ap.parse_args(argv)
    if args.gemini:
        load_dotenv(ML_ROOT / ".env")
        if not (os.environ.get("GEMINI_API_KEY", "").strip() and os.environ.get("GEMINI_MODEL", "").strip()):
            raise SystemExit("Isi GEMINI_API_KEY dan GEMINI_MODEL di ml-service/.env dulu.")
    cfg = load_config()
    gemini = (GeminiClient(settings=MessageSettings.from_config(cfg)) if args.gemini
              else GeminiClient(api_key="", model=""))
    if not args.gemini:
        os.environ["GEMINI_API_KEY"] = ""  # embedding juga lokal
    # Tanpa notifier: keluhan uji tidak boleh terkirim ke pemilik.
    service = ChatService.create(gemini, ChatSettings.from_config(cfg), with_notifier=False)
    if service is None:
        raise SystemExit("Model chatbot belum ada. Jalankan `python -m estimator.train_text_models` dulu.")
    report = run(service, DELAY_SECONDS if args.gemini else 0.0)
    report["gemini_model"] = gemini.model if args.gemini else None
    report["embedding"] = service.knowledge.active_embedding
    gemini.close()
    out, stem = reports_dir or resolve("reports"), "chat_eval_gemini" if args.gemini else "chat_eval"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{stem}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out / f"{stem}.md").write_text(render(report), encoding="utf-8")
    o, i = report["out_of_scope"], report["in_scope"]
    print(f"Di luar konteks ditolak {o['refused']}/{o['total']}; intent wajar benar {i['correct_intent']}/{i['total']}. "
          f"Laporan: {stem}.md")
    return report


if __name__ == "__main__":
    main()
