"""Pembacaan data POS dan pemetaan menu (dipakai chatbot_ml.build_menu_knowledge untuk bahan RAG menu).

Asalnya preprocessing modul estimasi: item mentah -> satu baris per bill.

Jalankan ulang dengan:  python -m chatbot_ml.preprocess
"""
from __future__ import annotations

import re
import unicodedata
from collections import Counter

import numpy as np
import pandas as pd

KEY_ITEM = ["store_id", "transaction_code", "line_number"]
KEY_BILL = ["store_id", "transaction_code"]


def normalize_name(name: object) -> str:
    """Huruf kecil, NFKC, tanda baca -> spasi, spasi ganda dirapikan."""
    if name is None or (isinstance(name, float) and np.isnan(name)):
        return ""
    s = unicodedata.normalize("NFKC", str(name)).lower().strip()
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def macro_slug(macro: str) -> str:
    return "qty_" + normalize_name(macro).replace(" ", "_")


# ---------------------------------------------------------------- menu mapping
def load_menu_mapping(menu_csv, macro_order: list[str], unknown_macro: str = "Lainnya"):
    """Kembalikan (mapping nama_ternormalisasi -> macro_category, laporan).

    File menu berisi nama ganda yang kadang dipetakan ke macro berbeda.
    Aturan: ambil macro yang paling sering muncul untuk nama itu; bila seri,
    utamakan yang BUKAN 'Lainnya', lalu urutan kanonik di config.
    """
    menu = pd.read_csv(menu_csv, encoding="utf-8-sig")
    menu["key"] = menu["item_name_clean"].map(normalize_name)
    menu = menu[menu["key"] != ""]
    rank = {m: i for i, m in enumerate(macro_order)}
    mapping, conflicts = {}, {}
    for key, grp in menu.groupby("key"):
        counts = Counter(grp["macro_category"])
        best = sorted(
            counts.items(),
            key=lambda kv: (-kv[1], kv[0] == unknown_macro, rank.get(kv[0], 99)),
        )[0][0]
        mapping[key] = best
        if len(counts) > 1:
            conflicts[key] = {"pilihan": best, "kandidat": dict(counts)}
    report = {
        "menu_rows": int(len(menu)),
        "unique_names": len(mapping),
        "names_with_conflicting_macro": len(conflicts),
        "conflicts": conflicts,
    }
    return mapping, report


# ---------------------------------------------------------------- items
def load_items(items_csv) -> tuple[pd.DataFrame, dict]:
    raw = pd.read_csv(items_csv, encoding="utf-8-sig")
    return clean_items(raw)


def clean_items(raw: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    report: dict = {"rows_in": int(len(raw))}
    df = raw.copy()
    df["store_id"] = df["store_id"].astype("string").str.strip()
    df["transaction_code"] = df["transaction_code"].astype("string").str.strip()

    # 1) nilai kosong pada kolom wajib -> baris dibuang (tidak bisa ditebak)
    required = KEY_ITEM + ["item_name", "occurred_at"]
    na_mask = df[required].isna().any(axis=1) | (df["store_id"] == "") | (df["transaction_code"] == "")
    report["rows_dropped_missing_required"] = int(na_mask.sum())
    df = df[~na_mask]

    # net_quantity kosong -> hitung dari quantity - returned_quantity
    if "net_quantity" not in df:
        df["net_quantity"] = np.nan
    fill = df["net_quantity"].isna()
    if fill.any():
        q = df.get("quantity", pd.Series(np.nan, index=df.index))
        r = df.get("returned_quantity", pd.Series(0.0, index=df.index)).fillna(0)
        df.loc[fill, "net_quantity"] = q[fill] - r[fill]
    report["rows_net_quantity_filled"] = int(fill.sum())

    # 2) duplikat: identitas item = (store_id, transaction_code, line_number)
    dup = df.duplicated(KEY_ITEM, keep="first")
    report["rows_dropped_duplicate_key"] = int(dup.sum())
    df = df[~dup]

    # 3) item yang seluruhnya diretur / qty tidak valid tidak perlu disiapkan
    bad_qty = ~(df["net_quantity"] > 0)
    report["rows_dropped_nonpositive_qty"] = int(bad_qty.sum())
    df = df[~bad_qty]

    df["occurred_at"] = pd.to_datetime(df["occurred_at"], utc=True, errors="coerce")
    bad_t = df["occurred_at"].isna()
    report["rows_dropped_bad_timestamp"] = int(bad_t.sum())
    df = df[~bad_t]

    report["rows_out"] = int(len(df))
    report["uncategorized_rows"] = int((df.get("category") == "Uncategorized").sum())
    return df.reset_index(drop=True), report


def assign_macro(items: pd.DataFrame, mapping: dict, unknown_macro: str = "Lainnya"):
    """Tentukan macro_category dari NAMA item (bukan kolom category).

    Kolom category POS memuat 'Uncategorized' untuk ~2% baris, jadi tidak
    dipakai; nama item dicocokkan ke file menu. Nama tak dikenal -> unknown_macro.
    """
    df = items.copy()
    df["item_key"] = df["item_name"].map(normalize_name)
    df["macro_category"] = df["item_key"].map(mapping)
    unmatched = df["macro_category"].isna()
    df["is_unknown_item"] = unmatched
    df["macro_category"] = df["macro_category"].fillna(unknown_macro)
    uncat = df.get("category") == "Uncategorized"
    report = {
        "match_rate_rows_pct": round(100 * (1 - unmatched.mean()), 3) if len(df) else 0.0,
        "unmatched_rows_pct": round(100 * unmatched.mean(), 3) if len(df) else 0.0,
        "unmatched_unique_names": sorted(df.loc[unmatched, "item_name"].unique().tolist())[:50],
        "uncategorized_rows_macro": df.loc[uncat, "macro_category"].value_counts().to_dict(),
    }
    return df, report


# ---------------------------------------------------------------- time zone
def detect_store_offsets(items: pd.DataFrame, candidates=range(5, 11), min_ratio=0.95, default=8):
    """Untuk tiap store, cari offset jam (UTC+X) yang membuat jam occurred_at
    sama dengan business_hour. Kembalikan (offset_per_store, laporan)."""
    offsets, report = {}, {}
    for store, g in items.groupby("store_id"):
        hrs = g["occurred_at"].dt.hour.to_numpy()
        bh = g["business_hour"].to_numpy()
        ratios = {off: float(np.mean((hrs + off) % 24 == bh)) for off in candidates}
        best = max(ratios, key=ratios.get)
        chosen = best if ratios[best] >= min_ratio else default
        offsets[str(store)] = int(chosen)
        report[str(store)] = {
            "offset_hours": int(chosen),
            "match_ratio": round(ratios[best], 4),
            "rows": int(len(g)),
            "used_default": ratios[best] < min_ratio,
        }
    return offsets, report


def to_local(ts_utc: pd.Series, store_ids: pd.Series, offsets: dict, default: int = 8) -> pd.Series:
    off = store_ids.astype(str).map(offsets).fillna(default).astype(int)
    return ts_utc + pd.to_timedelta(off, unit="h")


# ---------------------------------------------------------------- bills
def build_bills(items: pd.DataFrame, offsets: dict, macro_order: list[str], default_offset: int = 8):
    """Satu baris per bill (store_id, transaction_code). Tidak ada informasi
    sesudah pesanan masuk yang dipakai."""
    df = items.copy()
    for m in macro_order:
        df[macro_slug(m)] = np.where(df["macro_category"] == m, df["net_quantity"], 0.0)
    agg = {
        "ordered_at": ("occurred_at", "min"),
        "n_lines": ("line_number", "size"),
        "total_qty": ("net_quantity", "sum"),
        "n_unknown_items": ("is_unknown_item", "sum"),
    }
    for m in macro_order:
        agg[macro_slug(m)] = (macro_slug(m), "sum")
    bills = df.groupby(KEY_BILL, sort=False).agg(**agg).reset_index()
    local = to_local(bills["ordered_at"], bills["store_id"], offsets, default_offset)
    bills["hour_local"] = local.dt.hour.astype(int)
    bills["dow_local"] = local.dt.day_of_week.astype(int)  # 0 = Senin
    return bills.sort_values(["ordered_at", "store_id", "transaction_code"]).reset_index(drop=True)
