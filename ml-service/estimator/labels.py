"""Sumber label durasi (menit).

Satu pintu: get_labels(source=...). Ganti `label.source` di config dari
"synthetic" ke "kds_export" untuk memakai label asli tanpa mengubah kode lain.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .data_prep import KEY_BILL, KEY_ITEM, macro_slug


def synthetic_labels(bills: pd.DataFrame, cfg: dict, macro_order: list[str]) -> pd.DataFrame:
    """Label SINTETIS dari aturan transparan di config (is_synthetic=True)."""
    s = cfg["label"]["synthetic"]
    base = s["base_minutes_by_macro"]
    qty = np.column_stack([bills[macro_slug(m)].to_numpy() for m in macro_order])
    base_vec = np.array([float(base.get(m, 0)) for m in macro_order])
    heaviest = np.where(qty > 0, base_vec, 0.0).max(axis=1)
    from .features import queue_counts

    q = queue_counts(bills, int(s["queue_window_minutes"])).to_numpy()
    rng = np.random.default_rng(int(s["random_seed"]))
    noise = rng.normal(0.0, float(s["noise_std_minutes"]), size=len(bills))
    dur = (
        float(s["intercept_minutes"])
        + heaviest
        + float(s["per_extra_quantity_minutes"]) * (bills["total_qty"].to_numpy() - 1)
        + float(s["per_queue_bill_minutes"]) * q
        + noise
    )
    lo, hi = float(cfg["label"]["min_minutes"]), float(cfg["label"]["max_minutes"])
    out = bills[KEY_BILL].copy()
    out["duration_minutes"] = np.clip(dur, lo, hi)
    out["is_synthetic"] = True
    return out


def load_kds_labels(bills: pd.DataFrame, items: pd.DataFrame, verified: pd.DataFrame, cfg: dict):
    """Label ASLI dari ekspor KDS.

    verified: satu baris per item terverifikasi dengan kolom store_id,
    transaction_code, line_number, dan waktu verifikasi bernama `done_at`
    (branch single-db) atau `occurred_at` (tabel pesanan_selesai).
    Target = waktu verifikasi item TERAKHIR - ordered_at bill (menit).
    Bill yang belum semua itemnya terverifikasi dibuang (belum selesai).
    """
    v = verified.copy()
    tcol = "done_at" if "done_at" in v.columns else "occurred_at"
    if tcol not in v.columns:
        raise ValueError("verified CSV harus punya kolom done_at atau occurred_at")
    for c in KEY_ITEM:
        v[c] = v[c].astype("string").str.strip()
    v["verified_at"] = pd.to_datetime(v[tcol], utc=True, errors="coerce")
    v = v.dropna(subset=["verified_at"]).drop_duplicates(KEY_ITEM, keep="last")

    it = items[KEY_ITEM].copy()
    for c in KEY_ITEM:
        it[c] = it[c].astype("string").str.strip()
    merged = it.merge(v[KEY_ITEM + ["verified_at"]], on=KEY_ITEM, how="left")
    per_bill = merged.groupby(KEY_BILL).agg(
        n_items=("line_number", "size"),
        n_verified=("verified_at", "count"),
        done_at=("verified_at", "max"),
    ).reset_index()
    complete = per_bill[per_bill["n_items"] == per_bill["n_verified"]]

    b = bills[KEY_BILL + ["ordered_at"]].copy()
    b["store_id"] = b["store_id"].astype("string")
    b["transaction_code"] = b["transaction_code"].astype("string")
    out = b.merge(complete[KEY_BILL + ["done_at"]], on=KEY_BILL, how="inner")
    out["duration_minutes"] = (out["done_at"] - out["ordered_at"]).dt.total_seconds() / 60.0
    lo, hi = float(cfg["label"]["min_minutes"]), float(cfg["label"]["max_minutes"])
    # outlier durasi: negatif / di luar batas wajar -> dibuang (bukan di-clip),
    # karena biasanya berarti checker lupa mencentang atau jam salah.
    out = out[(out["duration_minutes"] >= 0) & (out["duration_minutes"] <= hi)].copy()
    out["duration_minutes"] = out["duration_minutes"].clip(lower=lo)
    out["is_synthetic"] = False
    return out[KEY_BILL + ["duration_minutes", "is_synthetic"]]


def get_labels(bills: pd.DataFrame, cfg: dict, macro_order, items: pd.DataFrame | None = None,
               verified: pd.DataFrame | None = None, source: str | None = None) -> pd.DataFrame:
    source = source or cfg["label"]["source"]
    if source == "synthetic":
        return synthetic_labels(bills, cfg, macro_order)
    if source == "kds_export":
        if items is None or verified is None:
            raise ValueError("source=kds_export butuh items dan data verifikasi KDS")
        return load_kds_labels(bills, items, verified, cfg)
    raise ValueError(f"label.source tidak dikenal: {source}")
