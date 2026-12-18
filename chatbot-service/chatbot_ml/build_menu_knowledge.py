"""Membuat knowledge/menu.json (bahan RAG) dari data POS: hanya nama, kategori, dan penanda populer.

    python -m chatbot_ml.build_menu_knowledge

Harga SENGAJA tidak disertakan: harga di data POS berbeda antar toko dan waktu. Jumlah penjualan dan data
transaksi juga tidak ikut. Butuh data/raw/items_all.csv, yang hanya dibaca.
"""
from __future__ import annotations

import json

import pandas as pd

from .config import load_config, resolve
from .data_prep import load_menu_mapping, normalize_name

ACTIVE_DAYS = 30      # menu dianggap aktif bila terjual dalam 30 hari terakhir data
POPULAR_PER_CATEGORY = 8


def build(items: pd.DataFrame, mapping: dict[str, str]) -> list[dict]:
    df = items.copy()
    df["key"] = df["item_name"].map(normalize_name)
    df["at"] = pd.to_datetime(df["occurred_at"], utc=True, format="ISO8601")
    df = df[df["key"].isin(mapping) & (df["at"] >= df["at"].max() - pd.Timedelta(days=ACTIVE_DAYS))]
    stats = df.groupby("key").agg(name=("item_name", lambda s: s.mode().iloc[0]), sold=("net_quantity", "sum"))
    stats["category"] = stats.index.map(mapping)
    rank = stats.groupby("category")["sold"].rank(ascending=False, method="first")
    stats["popular"] = rank <= POPULAR_PER_CATEGORY
    return [{"name": " ".join(str(r.name_).split()), "category": r.category, "popular": bool(r.popular)}
            for r in stats.rename(columns={"name": "name_"}).sort_values(["category", "name_"]).itertuples()]


def main() -> None:
    cfg = load_config()
    mapping, _ = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), cfg["macro_categories"], cfg["unknown_macro"])
    items = pd.read_csv(resolve(cfg["paths"]["items_csv"]), encoding="utf-8-sig")
    menu = build(items, mapping)
    out = resolve("knowledge/menu.json")
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(menu, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{len(menu)} menu aktif -> knowledge/menu.json")


if __name__ == "__main__":
    main()
