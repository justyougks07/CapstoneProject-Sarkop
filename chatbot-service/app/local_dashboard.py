"""Sumber data chatbot owner tanpa server dashboard: snapshot dibangun dari items_all.csv.

Aturan pembersihan mengikuti pipeline dashboard tim DS (sarkop/pipeline.py), dan angka dihitung dengan salinan
rumusnya (app/dashboard_metrics.py). Hasilnya sama dengan API dashboard untuk data yang sama.
Kelas LocalDashboard punya method get(path, **params) seperti DashboardClient, jadi owner_data tidak perlu tahu
datanya datang dari mana.

Coba: python -m app.local_dashboard
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd

from chatbot_ml.config import resolve

from . import dashboard_metrics as m
from .owner_data import DashboardClient, DashboardError

log = logging.getLogger(__name__)
PAIR_MIN_ITEM_ORDERS, PAIR_MIN_ORDERS, PAIR_TOP_N = 20, 10, 50  # sama dengan pipeline dashboard


def clean_items(raw: pd.DataFrame, mapping: dict) -> pd.DataFrame:
    df = raw.copy()
    df["store_id"] = df["store_id"].astype(str)
    df["transaction_code"] = df["transaction_code"].astype(str)
    df = df.drop_duplicates(["store_id", "transaction_code", "line_number"], keep="last")
    df["transaction_key"] = df["store_id"] + "|" + df["transaction_code"]
    df["store_name"] = df["store_id"].map(m.STORE_NAMES).fillna("Cabang " + df["store_id"].str[:8])
    df["business_date"] = pd.to_datetime(df["business_date"], errors="coerce").dt.date
    df["hour"] = pd.to_numeric(df["business_hour"], errors="coerce")
    df = df.dropna(subset=["business_date", "hour"])
    df["hour"] = df["hour"].astype(int) % 24
    qty = pd.to_numeric(df["quantity"], errors="coerce").fillna(0)
    ret = pd.to_numeric(df["returned_quantity"], errors="coerce").fillna(0)
    df["net_quantity"] = (qty - ret).clip(lower=0)
    df["revenue"] = pd.to_numeric(df["gross_sales"], errors="coerce").fillna(0)
    cat = df["category"].fillna("Uncategorized").astype(str).str.strip()
    cat = cat.str.replace(r"^\d{1,2}\s+", "", regex=True).str.strip().str.title().replace({"Uncategorized": "Lainnya"})
    df["macro_category"] = cat.map(lambda c: mapping.get(c, {}).get("macro_category", "Lainnya"))
    df["item_name_clean"] = (df["item_name"].fillna("").astype(str).str.strip()
                             .str.replace(r"\s+", " ", regex=True).str.title())
    df["payment_type"] = df["payment_type"].fillna("lainnya").astype(str).str.strip().str.lower()
    return df


def pairs_table(items: pd.DataFrame) -> list[dict]:
    out = []
    for store, sub in items.groupby("store_name"):
        n_tx = sub["transaction_key"].nunique()
        src = sub[["transaction_key", "item_name_clean"]].drop_duplicates()
        item_tx = src.groupby("item_name_clean").size()
        src = src[src["item_name_clean"].isin(item_tx[item_tx >= PAIR_MIN_ITEM_ORDERS].index)]
        p = src.merge(src, on="transaction_key")
        p = p[p["item_name_clean_x"] < p["item_name_clean_y"]]
        c = p.groupby(["item_name_clean_x", "item_name_clean_y"]).size().rename("orders_together").reset_index()
        c = c[c["orders_together"] >= PAIR_MIN_ORDERS]
        c.columns = ["item_a", "item_b", "orders_together"]
        ta, tb = c["item_a"].map(item_tx), c["item_b"].map(item_tx)
        c["store"] = store
        c["pct_of_item_a"] = (c["orders_together"] / ta * 100).round(1)
        c["pct_of_item_b"] = (c["orders_together"] / tb * 100).round(1)
        c["lift"] = (c["orders_together"] * n_tx / (ta * tb)).round(2)
        out += c.sort_values("orders_together", ascending=False).head(PAIR_TOP_N).to_dict(orient="records")
    return out


def build_snapshot(items_csv: str | Path = "data/raw/items_all.csv",
                   mapping_json: str | Path = "data/raw/category_mapping.json") -> dict:
    raw = pd.read_csv(resolve(items_csv), encoding="utf-8-sig", dtype={"store_id": str, "transaction_code": str})
    items = clean_items(raw, json.loads(resolve(mapping_json).read_text(encoding="utf-8")))
    tx = (items.groupby("transaction_key", as_index=False, sort=False)
          .agg(store=("store_name", "first"), date=("business_date", "first"), hour=("hour", "first"),
               payment=("payment_type", "first"), occurred_at=("occurred_at", "first"),
               revenue=("revenue", "sum"), units=("net_quantity", "sum")))
    tx["date"] = tx["date"].astype(str)
    hourly = (tx.groupby(["store", "date", "hour"], as_index=False)
              .agg(orders=("transaction_key", "size"), revenue=("revenue", "sum"), units=("units", "sum")))
    payments = (tx.groupby(["store", "date", "payment"], as_index=False)
                .agg(orders=("transaction_key", "size"), revenue=("revenue", "sum")))
    menu = (items.assign(date=items["business_date"].astype(str))
            .groupby(["store_name", "date", "item_name_clean", "macro_category"], as_index=False)
            .agg(qty=("net_quantity", "sum"), revenue=("revenue", "sum"), orders=("transaction_key", "nunique"))
            .rename(columns={"store_name": "store", "item_name_clean": "item", "macro_category": "category"}))
    last = pd.to_datetime(tx["occurred_at"], utc=True, errors="coerce", format="ISO8601").max()
    records = lambda d: json.loads(d.to_json(orient="records"))  # noqa: E731 - tipe numpy -> Python biasa
    return {
        "version": 1,
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "data_from": tx["date"].min(), "data_to": tx["date"].max(),
            "last_transaction_at": last.isoformat() if pd.notna(last) else None,
            "transactions": int(len(tx)), "item_lines": int(len(items)),
            "stores": sorted(set(tx["store"]), key=lambda s: (s not in m.STORES, s)), "shifts": m.SHIFTS,
            "source": "csv",
        },
        "hourly": records(hourly), "payments": records(payments), "menu": records(menu), "pairs": pairs_table(items),
    }


class LocalDashboard:
    """Pengganti API dashboard yang membaca snapshot di memori."""

    ROUTES = {"/meta": lambda s, **_: m.meta(s), "/kpi": m.kpi, "/rush-hour": m.rush_hour, "/daily-sales": m.daily_sales,
              "/stores": m.stores, "/top-menu": m.top_menu, "/menu-pairs": m.menu_pairs, "/payments": m.payments}
    label = "salinan data penjualan"

    def __init__(self, snapshot: dict | None = None, **paths):
        self._snapshot, self._paths = snapshot, paths

    @property
    def snapshot(self) -> dict:
        if self._snapshot is None:
            try:
                self._snapshot = build_snapshot(**self._paths)
            except FileNotFoundError as e:
                raise DashboardError("not_configured") from e
        return self._snapshot

    def get(self, path: str, **params):
        if path not in self.ROUTES:
            raise DashboardError("http_error")
        params = {k: (str(v) if k in {"start", "end"} else v) for k, v in params.items() if v is not None}
        return self.ROUTES[path](self.snapshot, **params)


class DashboardSource:
    """API dashboard bila DASHBOARD_API_URL diisi (data terbaru), selain itu atau bila API gagal: CSV lokal."""

    def __init__(self, api: DashboardClient | None = None, local: LocalDashboard | None = None):
        self.api, self.local = api or DashboardClient(), local or LocalDashboard()
        self.label = self.local.label

    def get(self, path: str, **params):
        if self.api.base_url:
            try:
                out = self.api.get(path, **params)
                self.label = "data dashboard"
                return out
            except DashboardError as e:
                log.warning("API dashboard gagal (%s); memakai CSV lokal.", e.reason)
        self.label = self.local.label
        return self.local.get(path, **params)


if __name__ == "__main__":
    d = LocalDashboard()
    meta = d.get("/meta")
    print("Data:", meta["data_from"], "sampai", meta["data_to"], "|", meta["transactions"], "transaksi |", meta["stores"])
    print("KPI Desember:", d.get("/kpi", start="2026-12-01", end="2026-12-15"))
    print("Top 3:", [(r["item"], r["qty"]) for r in d.get("/top-menu", start="2026-12-01", end="2026-12-15", limit=3)["top"]])
