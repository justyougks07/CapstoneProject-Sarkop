"""Profil waktu masak per menu (service time), terpisah dari waktu antrean.

    python -m estimator.menu_profile      # tulis data/processed/menu_time_profile.json

Urutan sumber nilai (yang belakangan menimpa yang sebelumnya):
1. "category_rule": nilai kategori dari config (label.synthetic.base_minutes_by_macro dan
   per_extra_quantity_minutes). Semua menu dalam kategori yang sama mulai dari nilai yang sama.
2. "manual": config/menu_time_overrides.csv, untuk perkiraan staf dapur Sarkop per menu.
3. Nanti: "kds", dihitung dari waktu selesai asli. Sumber ini belum ada.

Waktu kerja satu bill = waktu dasar item terberat + tambahan per porsi untuk semua porsi lain.
Dengan nilai tambahan yang sama untuk semua menu, rumus ini sama dengan aturan sintetis lama.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from .config import load_config, resolve
from .data_prep import load_menu_mapping, normalize_name

PROFILE_VERSION = 1


def category_times(cfg: dict) -> dict[str, dict[str, float]]:
    s = cfg["label"]["synthetic"]
    extra = float(s["per_extra_quantity_minutes"])
    return {m: {"base_minutes": float(s["base_minutes_by_macro"].get(m, 0.0)), "per_extra_qty_minutes": extra}
            for m in cfg["macro_categories"]}


def read_overrides(path: Path) -> pd.DataFrame:
    """CSV: item_name, base_minutes, per_extra_qty_minutes, catatan. Kolom angka boleh kosong."""
    if not path.exists():
        return pd.DataFrame(columns=["key", "base_minutes", "per_extra_qty_minutes"])
    df = pd.read_csv(path, encoding="utf-8-sig", comment="#")
    df["key"] = df["item_name"].map(normalize_name)
    df = df[df["key"] != ""]
    for c in ("base_minutes", "per_extra_qty_minutes"):
        df[c] = pd.to_numeric(df.get(c), errors="coerce")
        bad = df[c].notna() & ((df[c] < 0) | (df[c] > 120))
        if bad.any():
            raise ValueError(f"{path.name}: {c} harus 0-120 menit (baris: {', '.join(df.loc[bad, 'item_name'])})")
    return df


def build_profile(cfg: dict, mapping: dict[str, str], display_names: dict[str, str] | None = None) -> dict:
    cats = category_times(cfg)
    unknown = cfg["unknown_macro"]
    items = {}
    for key, macro in sorted(mapping.items()):
        t = cats.get(macro, cats[unknown])
        items[key] = {"name": (display_names or {}).get(key, key), "macro": macro, **t, "source": "category_rule"}
    ov = read_overrides(resolve(cfg["menu_time"]["overrides_csv"]))
    for row in ov.itertuples():
        entry = items.get(row.key) or {"name": row.item_name, "macro": unknown, **cats[unknown]}
        for c in ("base_minutes", "per_extra_qty_minutes"):
            v = getattr(row, c)
            if not pd.isna(v):
                entry[c] = float(v)
        entry["source"] = "manual"
        items[row.key] = entry
    return {
        "version": PROFILE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "is_synthetic": all(i["source"] == "category_rule" for i in items.values()),
        "note": "Nilai kategori berasal dari aturan sintetis di config, belum diukur di dapur Sarkop.",
        "unknown_macro": unknown,
        "categories": cats,
        "items": items,
    }


@dataclass
class MenuTimeProfile:
    data: dict

    @classmethod
    def load(cls, path) -> "MenuTimeProfile":
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    def save(self, path) -> None:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_text(json.dumps(self.data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")

    @property
    def unknown_macro(self) -> str:
        return self.data.get("unknown_macro", "Lainnya")

    def item_time(self, name: str) -> tuple[float, float, str, bool]:
        """(base, per_extra, macro, dikenal). Item tidak dikenal memakai nilai kategori unknown_macro."""
        entry = self.data["items"].get(normalize_name(name))
        if entry is not None:
            return float(entry["base_minutes"]), float(entry["per_extra_qty_minutes"]), entry["macro"], True
        c = self.data["categories"][self.unknown_macro]
        return float(c["base_minutes"]), float(c["per_extra_qty_minutes"]), self.unknown_macro, False

    def bill_workload(self, items: list[tuple[str, float]]) -> tuple[float, list[str]]:
        """Waktu masak satu bill (menit) dan daftar nama item yang tidak dikenal."""
        rows = [(*self.item_time(n), q, n) for n, q in items]
        unknown = sorted({r[5] for r in rows if not r[3]})
        if not rows:
            return 0.0, unknown
        heavy = max(range(len(rows)), key=lambda i: rows[i][0])
        total = rows[heavy][0] - rows[heavy][1] + sum(r[1] * r[4] for r in rows)
        return float(max(total, rows[heavy][0])), unknown


def bills_workload(items: pd.DataFrame, profile: MenuTimeProfile) -> pd.Series:
    """Versi vektor bill_workload untuk data historis. items butuh store_id, transaction_code,
    item_name dan net_quantity. Hasil diindeks (store_id, transaction_code)."""
    t = items["item_name"].map(profile.item_time)
    df = pd.DataFrame({
        "store_id": items["store_id"].to_numpy(), "transaction_code": items["transaction_code"].to_numpy(),
        "base": [x[0] for x in t], "extra": [x[1] for x in t], "q": items["net_quantity"].to_numpy(dtype=float),
    })
    df["extra_q"] = df["extra"] * df["q"]
    key = ["store_id", "transaction_code"]
    heavy = df.sort_values("base", ascending=False, kind="stable").groupby(key, sort=False).first()
    total = heavy["base"] - heavy["extra"] + df.groupby(key, sort=False)["extra_q"].sum()
    return np.maximum(total, heavy["base"]).rename("own_workload_minutes")


def main() -> None:
    cfg = load_config()
    mapping, _ = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), cfg["macro_categories"], cfg["unknown_macro"])
    menu = pd.read_csv(resolve(cfg["paths"]["menu_csv"]), encoding="utf-8-sig")
    names = {normalize_name(n): " ".join(str(n).split()) for n in menu["item_name_clean"]}
    profile = MenuTimeProfile(build_profile(cfg, mapping, names))
    out = resolve(cfg["menu_time"]["profile_json"])
    profile.save(out)
    src = pd.Series([i["source"] for i in profile.data["items"].values()]).value_counts().to_dict()
    print(f"{len(profile.data['items'])} menu -> {out.relative_to(resolve('.'))} (sumber: {src})")


if __name__ == "__main__":
    main()
