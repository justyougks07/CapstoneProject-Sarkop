"""Pipeline data: baris mentah Supabase -> item & transaksi bersih -> tabel agregat."""

import json

import pandas as pd

from . import config
from .constants import DAYS_ID, STORE_NAMES, shift_of
from .supabase_client import RAW_COLUMNS

DEDUPE_KEY = ["store_id", "transaction_code", "line_number"]
PAIR_MIN_ITEM_ORDERS = 20
PAIR_MIN_ORDERS = 10
PAIR_TOP_N = 50


# ------------------------------------------------------------------ data mentah
def rows_to_frame(rows: list[dict]) -> pd.DataFrame:
    df = pd.DataFrame(rows)
    for c in RAW_COLUMNS:
        if c not in df.columns:
            df[c] = None
    return df[RAW_COLUMNS]


def merge_raw(old: pd.DataFrame | None, new: pd.DataFrame) -> pd.DataFrame:
    """Gabungkan data lama + baru, baris terbaru menang (dedupe toko+kode+nomor baris)."""
    df = new if old is None or old.empty else pd.concat([old, new], ignore_index=True)
    df = df.astype({"store_id": str, "transaction_code": str})
    df["line_number"] = pd.to_numeric(df["line_number"], errors="coerce").fillna(0).astype(int)
    return df.drop_duplicates(DEDUPE_KEY, keep="last").reset_index(drop=True)


def max_cursor(raw: pd.DataFrame) -> str | None:
    """Timestamp synced_at terbaru (ISO UTC) untuk pengambilan incremental berikutnya."""
    if raw is None or raw.empty:
        return None
    ts = pd.to_datetime(raw["synced_at"], utc=True, errors="coerce", format="ISO8601").max()
    if pd.isna(ts):
        return None
    ts -= pd.Timedelta(minutes=config.INCREMENTAL_OVERLAP_MIN)
    return ts.strftime("%Y-%m-%dT%H:%M:%S+00:00")


def save_raw(raw: pd.DataFrame, path=None):
    path = path or config.RAW_FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    raw.to_csv(path, index=False, encoding="utf-8")


def load_raw(path=None) -> pd.DataFrame:
    path = path or config.RAW_FILE
    if not path.exists():
        raise FileNotFoundError(f"{path} belum ada. Jalankan `python run.py fetch` dulu.")
    return pd.read_csv(path, dtype={"store_id": str, "transaction_code": str, "item_code": str})


# ------------------------------------------------------------------ pembersihan
def load_category_mapping() -> dict:
    with config.CATEGORY_MAPPING_FILE.open(encoding="utf-8") as f:
        return json.load(f)


def clean_items(raw: pd.DataFrame, mapping: dict | None = None) -> pd.DataFrame:
    mapping = mapping if mapping is not None else load_category_mapping()
    df = raw.copy()
    df["store_id"] = df["store_id"].astype(str)
    df["transaction_code"] = df["transaction_code"].astype(str)
    df["transaction_key"] = df["store_id"] + "|" + df["transaction_code"]
    df["store_name"] = df["store_id"].map(STORE_NAMES).fillna("Cabang " + df["store_id"].str[:8])

    df["business_date"] = pd.to_datetime(df["business_date"], errors="coerce").dt.date
    df["hour"] = pd.to_numeric(df["business_hour"], errors="coerce")
    df = df.dropna(subset=["business_date", "hour"])
    df["hour"] = df["hour"].astype(int) % 24
    df["shift"] = df["hour"].map(shift_of)
    df["day_name"] = df["business_date"].map(lambda d: DAYS_ID[d.weekday()])

    qty = pd.to_numeric(df["quantity"], errors="coerce").fillna(0)
    ret = pd.to_numeric(df["returned_quantity"], errors="coerce").fillna(0)
    df["net_quantity"] = (qty - ret).clip(lower=0)
    df["revenue"] = pd.to_numeric(df["gross_sales"], errors="coerce").fillna(0)

    cat = df["category"].fillna("Uncategorized").astype(str).str.strip()
    df["category_clean"] = (cat.str.replace(r"^\d{1,2}\s+", "", regex=True).str.strip().str.title()
                            .replace({"Uncategorized": "Lainnya"}))
    df["macro_category"] = df["category_clean"].map(
        lambda c: mapping.get(c, {}).get("macro_category", "Lainnya"))
    df["item_name_clean"] = (df["item_name"].fillna("").astype(str).str.strip()
                             .str.replace(r"\s+", " ", regex=True).str.title())
    df["payment_type"] = df["payment_type"].fillna("lainnya").astype(str).str.strip().str.lower()

    cols = ["business_date", "day_name", "hour", "shift", "store_name", "store_id", "transaction_key",
            "transaction_code", "receipt_number", "line_number", "item_code", "item_name_clean",
            "category_clean", "macro_category", "net_quantity", "revenue", "payment_type",
            "occurred_at", "synced_at"]
    return df[cols].sort_values(["business_date", "store_name", "transaction_code", "line_number"]).reset_index(drop=True)


def build_transactions(items: pd.DataFrame) -> pd.DataFrame:
    """1 baris = 1 transaksi (omzet = jumlah gross_sales item)."""
    return (items.groupby("transaction_key", as_index=False, sort=False)
            .agg(store_name=("store_name", "first"), business_date=("business_date", "first"),
                 day_name=("day_name", "first"), hour=("hour", "first"), shift=("shift", "first"),
                 payment_type=("payment_type", "first"), occurred_at=("occurred_at", "first"),
                 revenue=("revenue", "sum"), units=("net_quantity", "sum"), lines=("revenue", "size")))


# ------------------------------------------------------------------ agregat
def hourly_table(tx: pd.DataFrame) -> pd.DataFrame:
    return (tx.groupby(["store_name", "business_date", "hour"], as_index=False)
            .agg(orders=("transaction_key", "size"), revenue=("revenue", "sum"), units=("units", "sum")))


def payments_table(tx: pd.DataFrame) -> pd.DataFrame:
    return (tx.groupby(["store_name", "business_date", "payment_type"], as_index=False)
            .agg(orders=("transaction_key", "size"), revenue=("revenue", "sum")))


def menu_table(items: pd.DataFrame) -> pd.DataFrame:
    """Penjualan menu per cabang per tanggal."""
    return (items.groupby(["store_name", "business_date", "item_name_clean", "macro_category"], as_index=False)
            .agg(qty=("net_quantity", "sum"), revenue=("revenue", "sum"), orders=("transaction_key", "nunique")))


def pairs_table(items: pd.DataFrame) -> pd.DataFrame:
    """Pasangan menu yang sering dibeli dalam satu transaksi (per cabang, seluruh periode)."""
    out = []
    for store, sub in items.groupby("store_name"):
        n_tx = sub["transaction_key"].nunique()
        src = sub[["transaction_key", "item_name_clean"]].drop_duplicates()
        item_tx = src.groupby("item_name_clean").size()
        src = src[src["item_name_clean"].isin(item_tx[item_tx >= PAIR_MIN_ITEM_ORDERS].index)]
        m = src.merge(src, on="transaction_key")
        m = m[m["item_name_clean_x"] < m["item_name_clean_y"]]
        c = m.groupby(["item_name_clean_x", "item_name_clean_y"]).size().rename("orders_together").reset_index()
        c = c[c["orders_together"] >= PAIR_MIN_ORDERS]
        if c.empty:
            continue
        c.columns = ["item_a", "item_b", "orders_together"]
        ta, tb = c["item_a"].map(item_tx), c["item_b"].map(item_tx)
        c["store_name"] = store
        c["pct_of_item_a"] = (c["orders_together"] / ta * 100).round(1)
        c["pct_of_item_b"] = (c["orders_together"] / tb * 100).round(1)
        c["lift"] = (c["orders_together"] * n_tx / (ta * tb)).round(2)
        out.append(c.sort_values("orders_together", ascending=False).head(PAIR_TOP_N))
    cols = ["store_name", "item_a", "item_b", "orders_together", "pct_of_item_a", "pct_of_item_b", "lift"]
    return pd.concat(out, ignore_index=True)[cols] if out else pd.DataFrame(columns=cols)


def run(raw: pd.DataFrame, mapping: dict | None = None) -> dict[str, pd.DataFrame]:
    """Pipeline lengkap di memori."""
    items = clean_items(raw, mapping)
    tx = build_transactions(items)
    return {
        "items": items,
        "transactions": tx,
        "hourly": hourly_table(tx),
        "payments": payments_table(tx),
        "menu": menu_table(items),
        "pairs": pairs_table(items),
    }


CLEAN_FILES = {"items": "items_clean.csv", "transactions": "transactions_clean.csv",
               "hourly": "hourly_sales.csv", "payments": "payments_daily.csv",
               "menu": "menu_daily.csv", "pairs": "menu_pairs.csv"}


def export_clean(tables: dict[str, pd.DataFrame], out_dir=None):
    out_dir = out_dir or config.CLEAN_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    for key, name in CLEAN_FILES.items():
        tables[key].to_csv(out_dir / name, index=False, encoding="utf-8")
