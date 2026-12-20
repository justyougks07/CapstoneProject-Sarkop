"""Script preprocessing yang bisa dijalankan ulang.

    cd ml-service && python -m estimator.preprocess
Output: data/processed/bills.csv, data/processed/store_offsets.json,
        data/processed/menu_time_profile.json, reports/preprocessing_report.json
"""
from __future__ import annotations

import json

import pandas as pd

from .config import load_config, resolve
from .data_prep import assign_macro, build_bills, detect_store_offsets, load_items, load_menu_mapping, normalize_name


def run(cfg: dict | None = None) -> dict:
    cfg = cfg or load_config()
    macros = cfg["macro_categories"]
    unknown = cfg["unknown_macro"]
    tz = cfg["timezone"]

    mapping, menu_rep = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), macros, unknown)
    items, item_rep = load_items(resolve(cfg["paths"]["items_csv"]))
    items, macro_rep = assign_macro(items, mapping, unknown)
    offsets, tz_rep = detect_store_offsets(
        items, min_ratio=tz["min_match_ratio"], default=tz["default_offset_hours"]
    )
    bills = build_bills(items, offsets, macros, tz["default_offset_hours"])

    out = resolve(cfg["paths"]["processed_bills"])
    out.parent.mkdir(parents=True, exist_ok=True)
    bills.to_csv(out, index=False)
    (out.parent / "store_offsets.json").write_text(json.dumps(offsets, indent=2))
    (out.parent / "menu_mapping.json").write_text(json.dumps(mapping, indent=2, ensure_ascii=False))

    tc_multi = bills.groupby("transaction_code")["store_id"].nunique()
    report = {
        "items": item_rep,
        "menu": {k: v for k, v in menu_rep.items() if k != "conflicts"},
        "menu_conflicts_sample": dict(list(menu_rep["conflicts"].items())[:15]),
        "macro_matching": macro_rep,
        "timezone": tz_rep,
        "bills": {
            "n_bills": int(len(bills)),
            "transaction_codes_in_multiple_stores": int((tc_multi > 1).sum()),
            "total_qty_quantiles": bills["total_qty"].quantile([0.5, 0.9, 0.99, 0.999, 1]).round(2).to_dict(),
            "ordered_at_min": str(bills["ordered_at"].min()),
            "ordered_at_max": str(bills["ordered_at"].max()),
        },
    }
    from .menu_profile import MenuTimeProfile, build_profile  # profil waktu masak per menu (/predict-queue)

    menu = pd.read_csv(resolve(cfg["paths"]["menu_csv"]), encoding="utf-8-sig")
    names = {normalize_name(n): " ".join(str(n).split()) for n in menu["item_name_clean"]}
    MenuTimeProfile(build_profile(cfg, mapping, names)).save(resolve(cfg["menu_time"]["profile_json"]))

    rep_dir = resolve(cfg["paths"]["reports_dir"])
    rep_dir.mkdir(parents=True, exist_ok=True)
    (rep_dir / "preprocessing_report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False, default=str)
    )
    return report


if __name__ == "__main__":
    rep = run()
    print(json.dumps({k: rep[k] for k in ("items", "menu", "timezone", "bills")}, indent=2, default=str))
    print("match rate item->macro (%):", rep["macro_matching"]["match_rate_rows_pct"])
