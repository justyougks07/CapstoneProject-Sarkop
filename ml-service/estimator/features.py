"""Pembuatan fitur. Semua fitur hanya memakai informasi yang tersedia SAAT
pesanan masuk (tanpa data leakage)."""
from __future__ import annotations

import numpy as np
import pandas as pd

from .data_prep import macro_slug


def queue_counts(bills: pd.DataFrame, window_minutes: int) -> pd.Series:
    """Jumlah bill pada store yang SAMA dengan ordered_at di [t - w, t).

    Batas kanan terbuka: bill dengan waktu sama persis atau sesudahnya tidak
    dihitung, sehingga hanya masa lalu yang dipakai.
    """
    out = pd.Series(0, index=bills.index, dtype=int)
    w = np.int64(window_minutes * 60 * 1000)  # milidetik
    epoch = pd.Timestamp("1970-01-01", tz="UTC")
    for _, g in bills.groupby("store_id", sort=False):
        # konversi eksplisit ke milidetik (resolusi datetime pandas bisa ns/us)
        t = ((g["ordered_at"] - epoch) // pd.Timedelta(milliseconds=1)).to_numpy(dtype=np.int64)
        order = np.argsort(t, kind="stable")
        ts = t[order]
        left = np.searchsorted(ts, ts - w, side="left")
        right = np.searchsorted(ts, ts, side="left")  # hanya yang < t
        cnt = np.empty_like(ts)
        cnt[order] = right - left
        out.loc[g.index] = cnt
    return out


def add_queue_features(bills: pd.DataFrame, windows=(10, 15)) -> pd.DataFrame:
    df = bills.copy()
    for w in windows:
        df[f"queue_{w}m"] = queue_counts(df, w)
    return df


def compute_busy_hours(train_bills: pd.DataFrame, quantile: float) -> list[int]:
    counts = train_bills.groupby("hour_local").size().reindex(range(24), fill_value=0)
    thr = counts.quantile(quantile)
    return sorted(int(h) for h in counts[counts >= thr].index)


def feature_columns(macro_order: list[str], windows=(10, 15)) -> list[str]:
    return (
        ["n_lines", "total_qty"]
        + [macro_slug(m) for m in macro_order]
        + ["hour_local", "dow_local", "is_busy_hour"]
        + [f"queue_{w}m" for w in windows]
    )


def make_feature_frame(bills: pd.DataFrame, macro_order, busy_hours, caps: dict | None, windows=(10, 15)):
    df = bills.copy()
    df["is_busy_hour"] = df["hour_local"].isin(busy_hours).astype(int)
    cols = feature_columns(macro_order, windows)
    X = df[cols].astype(float)
    if caps:  # winsorize kuantitas (batas dihitung dari data train)
        for c, v in caps.items():
            if c in X:
                X[c] = X[c].clip(upper=v)
    return X


def quantity_caps(train_X: pd.DataFrame, macro_order, quantile: float) -> dict:
    cols = ["n_lines", "total_qty"] + [macro_slug(m) for m in macro_order]
    return {c: float(max(1.0, train_X[c].quantile(quantile))) for c in cols}
