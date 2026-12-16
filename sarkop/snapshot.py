"""Bangun snapshot JSON (agregat siap pakai) dari hasil pipeline."""

from datetime import datetime, timezone

import pandas as pd

from .constants import SHIFTS, STORES

SNAPSHOT_VERSION = 1


def _records(df: pd.DataFrame, rename: dict, round_cols=()) -> list[dict]:
    d = df.rename(columns=rename).copy()
    if "date" in d.columns:
        d["date"] = d["date"].astype(str)
    for c in round_cols:
        d[c] = d[c].round(2)
    for c in d.columns:
        if pd.api.types.is_float_dtype(d[c]) and (d[c] % 1 == 0).all():
            d[c] = d[c].astype("int64")
    return d.to_dict(orient="records")


def build(tables: dict[str, pd.DataFrame]) -> dict:
    tx = tables["transactions"]
    common = {"store_name": "store", "business_date": "date"}
    dates = tx["business_date"]
    last_tx = pd.to_datetime(tx["occurred_at"], utc=True, errors="coerce", format="ISO8601").max()
    return {
        "version": SNAPSHOT_VERSION,
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "data_from": str(dates.min()) if len(tx) else None,
            "data_to": str(dates.max()) if len(tx) else None,
            "last_transaction_at": last_tx.isoformat() if pd.notna(last_tx) else None,
            "transactions": int(len(tx)),
            "item_lines": int(len(tables["items"])),
            "stores": sorted(set(tx["store_name"]), key=lambda s: (s not in STORES, s)),
            "shifts": SHIFTS,
        },
        "hourly": _records(tables["hourly"], common, ["revenue", "units"]),
        "payments": _records(tables["payments"], {**common, "payment_type": "payment"}, ["revenue"]),
        "menu": _records(tables["menu"], {**common, "item_name_clean": "item", "macro_category": "category"},
                         ["qty", "revenue"]),
        "pairs": _records(tables["pairs"], {"store_name": "store"}),
    }
