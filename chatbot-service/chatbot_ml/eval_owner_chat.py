"""Menguji chatbot owner dengan pertanyaan di luar konteks dan pertanyaan bisnis yang tidak ada di data latih.

    python -m chatbot_ml.eval_owner_chat            # tanpa Gemini: intent, penolakan, dan pengambilan fakta
    python -m chatbot_ml.eval_owner_chat --gemini   # kalimat ditulis Gemini asli (memakai kuota)

Data penjualan: items_all.csv asli lewat app.local_dashboard (rumus sama dengan dashboard). Bila file itu tidak
ada (mis. di CI), dipakai rekaman respons API dashboard atas data DUMMY (data/samples).
Hasil: reports/owner_chat_eval.md dan .json (atau owner_chat_eval_gemini.* dengan --gemini).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import statistics
import time
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv

from app.gemini_client import GeminiClient, MessageSettings
from app.owner_chat import OUT_OF_SCOPE, OwnerChatService, OwnerChatSettings
from app.owner_data import DashboardClient

from .config import ML_ROOT, load_config, resolve

DELAY_SECONDS = 5.0
RECORDED_TODAY = date(2026, 12, 15)


def recorded_dashboard() -> DashboardClient:
    """Dashboard tiruan: memutar ulang respons API dashboard yang direkam dari data dummy."""
    saved = json.loads(resolve("data/samples/dashboard_responses_dummy.json").read_text(encoding="utf-8"))

    def handler(request: httpx.Request) -> httpx.Response:
        key = request.url.path + ("?" + "&".join(sorted(f"{k}={v}" for k, v in request.url.params.items()))
                                  if request.url.query else "")
        return httpx.Response(200, json=saved[key]) if key in saved else httpx.Response(404, json={"missing": key})
    return DashboardClient("http://dashboard.test", transport=httpx.MockTransport(handler))


def sales_source() -> tuple[object, str]:
    """(sumber data, keterangan untuk laporan)."""
    if resolve("data/raw/items_all.csv").exists():
        from app.local_dashboard import LocalDashboard
        return LocalDashboard(), "ASLI (items_all.csv, rumus dashboard tim DS)"
    return recorded_dashboard(), "DUMMY (rekaman respons API dashboard)"


def run(service: OwnerChatService, delay: float = 0.0) -> dict:
    with open(resolve("data/intent/owner_eval.csv"), encoding="utf-8") as f:
        questions = list(csv.DictReader(f))
    rows = []
    for q in questions:
        t0 = time.perf_counter()
        r = service.reply(q["text"])
        seconds = time.perf_counter() - t0
        rows.append({"question": q["text"], "expected": q["expected_intent"], "intent": r.intent, "action": r.action,
                     "source": r.source, "fallback_reason": r.fallback_reason, "seconds": round(seconds, 2),
                     "reply": r.reply, "facts": list(r.facts)})
        if delay and r.facts:
            time.sleep(delay)
    out = [r for r in rows if r["expected"] == OUT_OF_SCOPE]
    inside = [r for r in rows if r["expected"] != OUT_OF_SCOPE]
    written = [r for r in inside if r["facts"]]
    return {
        "evaluated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "out_of_scope": {"total": len(out), "refused": sum(r["action"] == "refuse" for r in out),
                         "clarify": sum(r["action"] == "clarify" for r in out)},
        "in_scope": {"total": len(inside), "correct_intent": sum(r["intent"] == r["expected"] for r in inside),
                     "wrongly_refused": sum(r["action"] == "refuse" for r in inside)},
        "answers": {"total": len(written), "sources": dict(Counter(r["source"] for r in written)),
                    "fallback_reasons": dict(Counter(r["fallback_reason"] for r in written if r["fallback_reason"])),
                    "median_seconds": round(statistics.median(r["seconds"] for r in written), 2) if written else None},
        "rows": rows,
    }


def render(r: dict) -> str:
    o, i, a = r["out_of_scope"], r["in_scope"], r["answers"]
    cell = lambda t: t.replace("|", "/").replace("\n", "<br>")  # noqa: E731
    lines = ["# Uji chatbot owner", "", f"- Waktu (UTC): {r['evaluated_at']}",
             "- Penulis jawaban: " + (f"Gemini asli `{r['gemini_model']}`" if r["gemini_model"] else "template, tanpa Gemini"),
             f"- Embedding: {r['embedding']}", f"- Data penjualan: {r.get('data_source', 'DUMMY')}. Pertanyaan dibuat untuk pengujian, bukan dari owner asli.", "",
             f"**Di luar konteks: {o['refused']} dari {o['total']} ditolak**, {o['clarify']} diminta menulis ulang, "
             f"{o['total'] - o['refused'] - o['clarify']} lolos ke jalur lain.", "",
             f"**Pertanyaan bisnis: {i['correct_intent']} dari {i['total']} masuk topik yang benar**, "
             f"{i['wrongly_refused']} salah ditolak.", ""]
    if r["gemini_model"]:
        lines += [f"**Jawaban berfakta: {a['sources'].get('gemini', 0)} dari {a['total']} ditulis Gemini dan lolos pemeriksaan angka.** "
                  f"Alasan memakai template: {a['fallback_reasons'] or 'tidak ada'}. Median waktu {a['median_seconds']} detik.", ""]
    label = {"refuse": "Ditolak", "clarify": "Minta tulis ulang"}
    lines += ["## Pertanyaan di luar konteks", "", "| Pertanyaan | Tindakan | Intent |", "|---|---|---|"]
    lines += [f"| {x['question']} | {label.get(x['action'], '**Lolos**')} | {x['intent']} |" for x in r["rows"] if x["expected"] == OUT_OF_SCOPE]
    lines += ["", "## Pertanyaan bisnis", "", "| Pertanyaan | Intent | Sumber | Jawaban |", "|---|---|---|---|"]
    lines += [f"| {x['question']} | {x['intent']}{'' if x['intent'] == x['expected'] else ' (seharusnya ' + x['expected'] + ')'} | "
              f"{x['source']} | {cell(x['reply'])} |" for x in r["rows"] if x["expected"] != OUT_OF_SCOPE]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None, reports_dir: Path | None = None) -> dict:
    ap = argparse.ArgumentParser(description="Uji chatbot owner")
    ap.add_argument("--gemini", action="store_true", help="pakai Gemini asli untuk menulis jawaban")
    args = ap.parse_args(argv)
    if args.gemini:
        load_dotenv(ML_ROOT / ".env")
        if not (os.environ.get("GEMINI_API_KEY", "").strip() and os.environ.get("GEMINI_MODEL", "").strip()):
            raise SystemExit("Isi GEMINI_API_KEY dan GEMINI_MODEL di chatbot-service/.env dulu.")
    else:
        os.environ["GEMINI_API_KEY"] = ""  # embedding juga lokal
    cfg = load_config()
    gemini = GeminiClient(settings=MessageSettings.from_config(cfg)) if args.gemini else GeminiClient(api_key="", model="")
    source, source_label = sales_source()
    service = OwnerChatService.create(gemini, OwnerChatSettings.from_config(cfg), source,
                                      today=lambda: RECORDED_TODAY)
    if service is None:
        raise SystemExit("Model chatbot belum ada. Jalankan `python -m chatbot_ml.train_text_models` dulu.")
    report = run(service, DELAY_SECONDS if args.gemini else 0.0)
    report["gemini_model"] = gemini.model if args.gemini else None
    report["embedding"] = service.knowledge.active_embedding
    report["data_source"] = source_label
    gemini.close()
    out, stem = reports_dir or resolve("reports"), "owner_chat_eval_gemini" if args.gemini else "owner_chat_eval"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{stem}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out / f"{stem}.md").write_text(render(report), encoding="utf-8")
    o, i, a = report["out_of_scope"], report["in_scope"], report["answers"]
    print(f"Di luar konteks ditolak {o['refused']}/{o['total']}; intent benar {i['correct_intent']}/{i['total']}; "
          f"penulis jawaban {a['sources']}. Laporan: {stem}.md")
    return report


if __name__ == "__main__":
    main()
