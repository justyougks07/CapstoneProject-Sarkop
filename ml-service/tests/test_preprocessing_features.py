import numpy as np
import pandas as pd
import pytest

from estimator.data_prep import (assign_macro, build_bills, clean_items, detect_store_offsets,
                                 load_menu_mapping, normalize_name)
from estimator.features import add_queue_features, queue_counts
from tests.conftest import ROOT, make_items

MACROS = ["Minuman", "Makanan Berat (Nasi)", "Makanan Berat (Mie)", "Snack & Roti Bakar",
          "Topping & Tambahan", "Lainnya"]
MAPPING = {"nasi telur aje": "Makanan Berat (Nasi)", "earl grey dilmah": "Minuman", "mie doug doug": "Makanan Berat (Mie)"}


def _bills(times_by_store):
    rows = []
    for store, times in times_by_store.items():
        for i, t in enumerate(times):
            rows.append({"store_id": store, "transaction_code": f"{i}", "ordered_at": pd.Timestamp(t, tz="UTC")})
    return pd.DataFrame(rows)


def test_queue_only_uses_past_and_ignores_future_bills():
    base = _bills({"A": ["2026-12-01 12:00", "2026-12-01 12:05", "2026-12-01 12:09", "2026-12-01 12:20"]})
    q = queue_counts(base, 10).tolist()
    assert q == [0, 1, 2, 0]  # 12:20 -> 12:10..12:20 tidak ada bill sebelumnya
    # tambahkan bill MASA DEPAN: fitur bill lama tidak boleh berubah
    future = pd.concat([base, _bills({"A": ["2026-12-01 12:21", "2026-12-01 12:22"]}).assign(
        transaction_code=["f1", "f2"])], ignore_index=True)
    q2 = queue_counts(future, 10).tolist()
    assert q2[:4] == q


def test_queue_excludes_bill_at_same_timestamp_and_window_edges():
    b = _bills({"A": ["2026-12-01 12:00:00", "2026-12-01 12:00:00", "2026-12-01 12:15:00"]})
    assert queue_counts(b, 15).tolist() == [0, 0, 2]  # [t-15m, t): 12:00 termasuk
    assert queue_counts(b, 10).tolist() == [0, 0, 0]


def test_queue_is_per_store():
    b = _bills({"A": ["2026-12-01 12:00", "2026-12-01 12:05"], "B": ["2026-12-01 12:04"]})
    out = add_queue_features(b, (10, 15))
    assert out.loc[(out.store_id == "B"), "queue_10m"].item() == 0
    assert out.loc[(out.store_id == "A") & (out.transaction_code == "1"), "queue_10m"].item() == 1


def test_same_transaction_code_in_two_stores_not_mixed():
    raw = make_items([
        ["A", "T1", 0, "Nasi Telur Aje", "x", 2, "2026-12-01T12:00:00Z", 20],
        ["A", "T1", 1, "Earl Grey (Dilmah)", "x", 1, "2026-12-01T12:00:00Z", 20],
        ["B", "T1", 0, "Mie Doug-Doug", "x", 1, "2026-12-01T13:00:00Z", 20],
    ])
    items, _ = clean_items(raw)
    items, _ = assign_macro(items, MAPPING)
    bills = build_bills(items, {"A": 8, "B": 7}, MACROS)
    assert len(bills) == 2
    a = bills[bills.store_id == "A"].iloc[0]
    b = bills[bills.store_id == "B"].iloc[0]
    assert (a.n_lines, a.total_qty, a["qty_makanan_berat_mie"]) == (2, 3, 0)
    assert (b.n_lines, b.total_qty, b["qty_makanan_berat_mie"]) == (1, 1, 1)


def test_timezone_offset_detected_per_store_and_used_for_local_hour():
    raw = make_items(
        [["WIB", f"w{i}", 0, "Nasi Telur Aje", "x", 1, f"2026-12-01T{h:02d}:10:00Z", (h + 7) % 24]
         for i, h in enumerate(range(0, 24))]
        + [["WITA", f"t{i}", 0, "Nasi Telur Aje", "x", 1, f"2026-12-01T{h:02d}:10:00Z", (h + 8) % 24]
           for i, h in enumerate(range(0, 24))]
    )
    items, _ = clean_items(raw)
    offsets, rep = detect_store_offsets(items)
    assert offsets == {"WIB": 7, "WITA": 8}
    assert rep["WIB"]["match_ratio"] == 1.0
    items, _ = assign_macro(items, MAPPING)
    bills = build_bills(items, offsets, MACROS)
    row = lambda s, tc: bills[(bills.store_id == s) & (bills.transaction_code == tc)].iloc[0]  # noqa: E731
    assert row("WIB", "w12").hour_local == 19   # 12:10 UTC + 7
    assert row("WITA", "t12").hour_local == 20  # 12:10 UTC + 8


def test_clean_items_duplicates_missing_and_nonpositive():
    raw = make_items([
        ["A", "T1", 0, "Nasi Telur Aje", "x", 1, "2026-12-01T12:00:00Z", 20],
        ["A", "T1", 0, "Nasi Telur Aje", "x", 1, "2026-12-01T12:00:00Z", 20],   # duplikat kunci
        ["A", "T1", 1, None, "x", 1, "2026-12-01T12:00:00Z", 20],               # nama kosong
        ["A", "T1", 2, "Earl Grey (Dilmah)", "x", 0, "2026-12-01T12:00:00Z", 20],  # diretur semua
    ])
    items, rep = clean_items(raw)
    assert len(items) == 1
    assert rep["rows_dropped_duplicate_key"] == 1
    assert rep["rows_dropped_missing_required"] == 1
    assert rep["rows_dropped_nonpositive_qty"] == 1


def test_unknown_and_uncategorized_items_mapping():
    raw = make_items([
        ["A", "T1", 0, "  NASI telur-aje ", "Uncategorized", 1, "2026-12-01T12:00:00Z", 20],
        ["A", "T1", 1, "Menu Rahasia", "Uncategorized", 1, "2026-12-01T12:00:00Z", 20],
    ])
    items, _ = clean_items(raw)
    items, rep = assign_macro(items, MAPPING)
    assert items.macro_category.tolist() == ["Makanan Berat (Nasi)", "Lainnya"]
    assert rep["unmatched_rows_pct"] == 50.0


def test_menu_conflict_resolution_prefers_majority_then_not_lainnya():
    mapping, rep = load_menu_mapping(ROOT / "data/raw/menu_macro_category.csv", MACROS)
    assert mapping[normalize_name("Air Mineral")] == "Minuman"
    assert rep["names_with_conflicting_macro"] >= 1


def test_real_dataset_all_items_matched(cfg):
    from estimator.data_prep import load_items
    from estimator.config import resolve
    if not resolve(cfg["paths"]["items_csv"]).exists():
        pytest.skip("items_all.csv (transaksi asli) tidak disertakan di repo")
    mapping, _ = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), MACROS)
    items, _ = load_items(resolve(cfg["paths"]["items_csv"]))
    _, rep = assign_macro(items, mapping)
    assert rep["match_rate_rows_pct"] == 100.0
    assert np.isfinite(rep["match_rate_rows_pct"])
