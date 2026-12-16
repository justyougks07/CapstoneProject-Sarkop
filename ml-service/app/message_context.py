"""Konteks yang boleh dikirim ke Gemini: HANYA label hasil olahan sistem.

Tidak ada store_id, kode transaksi, waktu persis, jumlah item, atau data pelanggan.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime

from estimator.data_prep import normalize_name
from estimator.predictor import Predictor

MAX_MENU = 2  # paling banyak dua menu agar prompt tetap pendek
NUMBER_WORDS = re.compile(
    r"\b(nol|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|sebelas|belas|belasan|puluh|puluhan|"
    r"seratus|ratus|ratusan|seribu|ribu|ribuan|setengah|seperempat)\b",
    re.IGNORECASE,
)
# (nama macro_category, label untuk prompt), diurutkan dari menu paling utama
CATEGORY_LABELS = (
    ("Makanan Berat (Nasi)", "makanan berat"),
    ("Makanan Berat (Mie)", "makanan berat"),
    ("Snack & Roti Bakar", "camilan"),
    ("Minuman", "minuman"),
    ("Topping & Tambahan", "menu tambahan"),
    ("Lainnya", "menu lain"),
)
_LABEL = dict(CATEGORY_LABELS)
_ORDER = {macro: i for i, (macro, _) in enumerate(CATEGORY_LABELS)}


@dataclass(frozen=True)
class MessageContext:
    """frozen=True supaya bisa dipakai langsung sebagai kunci cache."""
    queue_label: str
    day_part: str
    order_label: str
    menu: tuple[str, ...]


def contains_number(text: str) -> bool:
    return bool(re.search(r"\d", text) or NUMBER_WORDS.search(text))


def queue_label(queue_size: int | None) -> str:
    if queue_size is None:
        return "tidak diketahui"  # jangan mengarang "sepi" bila datanya tidak dikirim
    return "sepi" if queue_size <= 2 else "ramai" if queue_size <= 6 else "sangat ramai"


def day_part(hour_local: int) -> str:
    if 4 <= hour_local < 11:
        return "pagi"
    if 11 <= hour_local < 15:
        return "siang"
    if 15 <= hour_local < 18:
        return "sore"
    return "malam"


def order_label(macros: set[str]) -> str:
    labels = list(dict.fromkeys(_LABEL.get(m, "menu lain") for m in sorted(macros, key=lambda m: _ORDER.get(m, 99))))
    if len(labels) == 1:
        return f"{labels[0]} saja"
    return ", ".join(labels[:-1]) + f" dan {labels[-1]}"


def build_context(predictor: Predictor, store_id: str, ordered_at: datetime, item_names: list[str],
                  queue_size: int | None) -> MessageContext:
    entries = set()
    for raw in item_names:
        macro = predictor.macro_of(raw)
        label = _LABEL.get(macro or "Lainnya", "menu lain")
        name = normalize_name(raw)
        # Nama hanya ikut bila ada di menu resmi dan tanpa angka. Teks bebas dari request
        # tidak pernah masuk prompt, sehingga tidak bisa dipakai menyisipkan perintah ke LLM.
        shown = name if macro is not None and not contains_number(name) else label
        entries.add((_ORDER.get(macro or "Lainnya", 99), shown))
    macros = {predictor.macro_of(raw) or "Lainnya" for raw in item_names}
    menu = tuple(dict.fromkeys(shown for _, shown in sorted(entries)))[:MAX_MENU]
    return MessageContext(
        queue_label=queue_label(queue_size),
        day_part=day_part(predictor.local_time(store_id, ordered_at).hour),
        order_label=order_label(macros),
        menu=menu,
    )
