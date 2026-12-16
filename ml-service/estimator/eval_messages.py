"""Evaluasi pesan generatif lewat jalur yang sama dengan /predict.

    python -m estimator.eval_messages --n 20          # Gemini asli bila GEMINI_API_KEY tersedia
    python -m estimator.eval_messages --n 20 --mock   # paksa Gemini tiruan (tanpa kuota)

Hasil: reports/gemini_eval.md dan reports/gemini_eval.json. API key tidak pernah dicetak atau ditulis.
"""
from __future__ import annotations

import argparse
import itertools
import json
import os
import random
import re
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import numpy as np
from dotenv import load_dotenv

from app.gemini_client import PLACEHOLDER, GeminiClient, MessageSettings
from app.message_context import MessageContext, build_context

from .config import ML_ROOT, load_config, resolve
from .predictor import Predictor

SEED = 42
DEFAULT_N, MAX_N = 20, 50
REAL_DELAY_SECONDS = 5.0  # jeda antar permintaan asli supaya batas per menit tidak cepat tercapai
MOCK_LABEL = "MOCK, bukan hasil Gemini asli"
BASE_DATE = datetime(2026, 12, 14, tzinfo=timezone.utc)
HOURS_LOCAL = (9, 12, 16, 20)     # pagi, siang, sore, malam
QUEUE_SIZES = (1, 5, 10)          # sepi, ramai, sangat ramai
COMBOS = (
    ("Minuman",),
    ("Makanan Berat (Nasi)",),
    ("Makanan Berat (Mie)", "Minuman"),
    ("Makanan Berat (Nasi)", "Minuman"),
    ("Snack & Roti Bakar",),
    ("Snack & Roti Bakar", "Minuman"),
    ("Makanan Berat (Mie)", "Topping & Tambahan"),
)


def build_scenarios(predictor: Predictor, n: int, seed: int = SEED) -> list[dict]:
    """Skenario tetap untuk seed yang sama; kombinasinya tidak berulang (maksimal 84)."""
    rng = random.Random(seed)
    menu: dict[str, list[str]] = {}
    for name, macro in sorted(predictor.mapping.items()):
        menu.setdefault(macro, []).append(name)
    combos = list(itertools.product(COMBOS, QUEUE_SIZES, HOURS_LOCAL))
    rng.shuffle(combos)
    stores = sorted(predictor.metadata.get("store_offsets_hours", {})) or ["toko-evaluasi"]
    scenarios = []
    for macros, queue, hour in combos[:n]:
        store = rng.choice(stores)
        offset = predictor.local_time(store, BASE_DATE).hour
        scenarios.append({
            "store_id": store,
            "ordered_at": BASE_DATE + timedelta(hours=hour - offset),
            "items": [(rng.choice(menu.get(m) or [m]), float(rng.randint(1, 3))) for m in macros],
            "queue_size": queue,
        })
    return scenarios


def mock_transport() -> httpx.MockTransport:
    """Gemini tiruan: kebanyakan pesan valid, ditambah beberapa kegagalan yang disengaja."""
    counter = itertools.count()
    openings = ("Terima kasih sudah memesan di Sarkop!", "Pesanan Anda sudah kami terima.",
                "Mohon ditunggu, ya.", "Terima kasih atas kesabarannya.")

    def handler(_: httpx.Request) -> httpx.Response:
        i = next(counter)
        time.sleep(0.01)
        if i % 10 == 3:
            return httpx.Response(500, json={})
        text = f"{openings[i % len(openings)]} Perkiraan siap sekitar {PLACEHOLDER} menit sejak dipesan."
        if i % 10 == 6:
            text = "Pesanan Anda siap sekitar 5 menit sejak dipesan."
        if i % 10 == 9:
            text = f"Sabar ya, tinggal sekitar {PLACEHOLDER} menit lagi."
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})

    return httpx.MockTransport(handler)


def _context_label(c: MessageContext) -> str:
    return f"antrean {c.queue_label}, {c.day_part}, {c.order_label}"


def _percentile(values: list[float], q: float) -> int | None:
    return round(float(np.percentile(values, q))) if values else None


def evaluate(n: int, mock: bool, delay: float, models_dir: Path, settings: MessageSettings) -> dict:
    predictor = Predictor(models_dir)
    if predictor.status == "unavailable":
        raise SystemExit("Model tidak ditemukan. Jalankan `python -m estimator.train` dulu.")
    client = (GeminiClient(api_key="mock", model="mock", timeout=3, max_retries=0, transport=mock_transport(),
                           settings=settings)
              if mock else GeminiClient(settings=settings))
    rows = []
    try:
        for i, s in enumerate(build_scenarios(predictor, n)):
            if i and delay > 0:
                time.sleep(delay)
            result = predictor.predict(s["store_id"], s["ordered_at"], s["items"], s["queue_size"])
            context = build_context(predictor, s["store_id"], s["ordered_at"], [x for x, _ in s["items"]],
                                    s["queue_size"])
            start = time.perf_counter()
            message = client.generate(context, result.range_min, result.range_max)
            ms = (time.perf_counter() - start) * 1000
            rows.append((context, result, message, ms))
            print(f"[{i + 1}/{n}] {message.source}"
                  + (f" ({message.fallback_reason})" if message.fallback_reason else "") + f" {ms:.0f} ms")
    finally:
        client.close()

    accepted = [(c, m) for c, _, m, _ in rows if m.source == "gemini"]
    # Angka rentang dikembalikan ke penanda supaya beda angka tidak dihitung sebagai beda pesan.
    templates = [re.sub(r"\d+-\d+", PLACEHOLDER, m.text) for _, m in accepted]
    latencies = [ms for *_, m, ms in rows if m.gemini_calls]
    rejections = Counter(d for _, _, m, _ in rows for d in m.rejections)
    return {
        "is_mock": mock,
        "label": MOCK_LABEL if mock else "Gemini asli",
        "evaluated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gemini_model": None if mock else client.model,
        "eta_model_version": predictor.model_version,
        "eta_is_synthetic": predictor.is_synthetic,
        "seed": SEED,
        "requests": len(rows),
        "gemini_calls": sum(m.gemini_calls for _, _, m, _ in rows),
        "source": {"gemini": len(accepted), "template": len(rows) - len(accepted)},
        "fallback_reasons": dict(Counter(m.fallback_reason for _, _, m, _ in rows if m.fallback_reason)),
        "latency_ms": {"measured": len(latencies), "p50": _percentile(latencies, 50),
                       "p95": _percentile(latencies, 95)},
        "rejected_outputs": {"total": sum(rejections.values()), "reasons": dict(rejections)},
        "diversity": {"unique": len(set(templates)), "total": len(templates),
                      "ratio": round(len(set(templates)) / len(templates), 2) if templates else None},
        "examples": [{"context": _context_label(c), "message": m.text} for c, m in accepted[:5]],
    }


def render_markdown(r: dict) -> str:
    def table(d: dict) -> list[str]:
        return [f"| `{k}` | {v} |" for k, v in sorted(d.items(), key=lambda x: -x[1])] or ["| (tidak ada) | 0 |"]

    div, lat = r["diversity"], r["latency_ms"]
    lines = ["# Evaluasi pesan generatif", ""]
    if r["is_mock"]:
        lines += [f"> **{MOCK_LABEL}.** Laporan ini hanya membuktikan script berjalan. Angkanya tidak boleh dipakai "
                  "sebagai hasil evaluasi.", ""]
    lines += [
        f"- Sumber: **{r['label']}**",
        f"- Model Gemini: `{r['gemini_model'] or 'tidak ada (tiruan)'}`",
        f"- Waktu evaluasi (UTC): {r['evaluated_at']}",
        f"- Model estimasi: `{r['eta_model_version']}`"
        + (" (label **sintetis**, menit belum mewakili dapur nyata)" if r["eta_is_synthetic"] else ""),
        f"- Seed skenario: {r['seed']}", "",
        "| Ukuran | Nilai |", "|---|---|",
        f"| Permintaan pesan | {r['requests']} |",
        f"| Panggilan ke Gemini | {r['gemini_calls']} |",
        f"| Sumber `gemini` | {r['source']['gemini']} |",
        f"| Sumber `template` | {r['source']['template']} |",
        f"| Latensi p50 | {lat['p50']} ms |",
        f"| Latensi p95 | {lat['p95']} ms |",
        f"| Output ditolak validasi | {r['rejected_outputs']['total']} |",
        f"| Pesan unik | {div['unique']} dari {div['total']} (rasio {div['ratio']}) |", "",
        f"Latensi dihitung dari {lat['measured']} permintaan yang benar-benar memanggil Gemini. Keberagaman dihitung "
        "dari pesan Gemini yang lolos, setelah angka rentang disamakan.", "",
        "## Alasan memakai template", "", "| fallback_reason | Jumlah |", "|---|---|", *table(r["fallback_reasons"]),
        "", "## Alasan output ditolak validasi", "", "| Alasan | Jumlah |", "|---|---|",
        *table(r["rejected_outputs"]["reasons"]),
        "", "## Contoh pesan yang lolos", "",
    ]
    lines += [f"{i}. _{e['context']}_: {e['message']}" for i, e in enumerate(r["examples"], 1)] or ["Tidak ada."]
    return "\n".join(lines) + "\n"


def write_reports(report: dict, reports_dir: Path) -> list[Path]:
    """Laporan mock tidak pernah menimpa laporan asli yang sudah ada."""
    reports_dir.mkdir(parents=True, exist_ok=True)
    stem = "gemini_eval"
    existing = reports_dir / "gemini_eval.json"
    if report["is_mock"] and existing.exists():
        try:
            keep = not json.loads(existing.read_text(encoding="utf-8")).get("is_mock", False)
        except ValueError:
            keep = False
        stem = "gemini_eval_mock" if keep else stem
    js, md = reports_dir / f"{stem}.json", reports_dir / f"{stem}.md"
    js.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    md.write_text(render_markdown(report), encoding="utf-8")
    return [md, js]


def main(argv: list[str] | None = None, reports_dir: Path | None = None) -> dict:
    ap = argparse.ArgumentParser(description="Evaluasi pesan generatif Gemini")
    ap.add_argument("--n", type=int, default=DEFAULT_N, help=f"jumlah permintaan, 1-{MAX_N} (default {DEFAULT_N})")
    ap.add_argument("--mock", action="store_true", help="paksa memakai Gemini tiruan")
    ap.add_argument("--delay", type=float, default=None,
                    help=f"jeda antar permintaan dalam detik (default {REAL_DELAY_SECONDS:g} untuk Gemini asli)")
    args = ap.parse_args(argv)
    if not 1 <= args.n <= MAX_N:
        ap.error(f"--n harus 1 sampai {MAX_N}")

    load_dotenv(ML_ROOT / ".env")
    mock = args.mock or not os.environ.get("GEMINI_API_KEY", "").strip()
    if not mock and not os.environ.get("GEMINI_MODEL", "").strip():
        raise SystemExit("GEMINI_API_KEY ada, tetapi GEMINI_MODEL kosong. Isi dulu di ml-service/.env.")
    delay = args.delay if args.delay is not None else (0.0 if mock else REAL_DELAY_SECONDS)

    cfg = load_config()
    print(f"Sumber: {MOCK_LABEL}" if mock else f"Sumber: Gemini asli ({os.environ['GEMINI_MODEL']})")
    report = evaluate(args.n, mock, delay, resolve(cfg["paths"]["models_dir"]), MessageSettings.from_config(cfg))
    paths = write_reports(report, reports_dir or resolve(cfg["paths"]["reports_dir"]))
    s = report["source"]
    print(f"Selesai: {s['gemini']} gemini, {s['template']} template. Laporan: " + ", ".join(p.name for p in paths))
    return report


if __name__ == "__main__":
    main()
