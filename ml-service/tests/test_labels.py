import copy

import pandas as pd
import pytest

from estimator.data_prep import assign_macro, build_bills, clean_items
from estimator.labels import get_labels, load_kds_labels, synthetic_labels
from tests.conftest import ROOT

MACROS = ["Minuman", "Makanan Berat (Nasi)", "Makanan Berat (Mie)", "Snack & Roti Bakar",
          "Topping & Tambahan", "Lainnya"]
MAPPING = {"nasi beef shortplate": "Makanan Berat (Nasi)", "earl grey dilmah": "Minuman",
           "mie doug doug": "Makanan Berat (Mie)", "nasi telur aje": "Makanan Berat (Nasi)",
           "air mineral": "Minuman"}


@pytest.fixture
def sample():
    raw = pd.read_csv(ROOT / "data/samples/kds_items_sample.csv")
    items, _ = clean_items(raw)
    items, _ = assign_macro(items, MAPPING)
    bills = build_bills(items, {"storeA": 8, "storeB": 7}, MACROS)
    verified = pd.read_csv(ROOT / "data/samples/kds_verified_sample.csv")
    return items, bills, verified


def test_kds_loader_real_labels(sample, cfg):
    items, bills, verified = sample
    lab = load_kds_labels(bills, items, verified, cfg).set_index(["store_id", "transaction_code"])
    # storeA/T1: item terakhir diverifikasi 12:12, pesanan 12:00 -> 12 menit
    assert lab.loc[("storeA", "T1"), "duration_minutes"] == pytest.approx(12.0)
    # storeB/T1 (transaction_code sama, store beda) tidak tercampur: 6,5 menit
    assert lab.loc[("storeB", "T1"), "duration_minutes"] == pytest.approx(6.5)
    # storeA/T2 belum semua item terverifikasi -> dibuang
    assert ("storeA", "T2") not in lab.index
    # storeA/T3 waktu verifikasi sebelum pesanan (negatif) -> dibuang sebagai outlier
    assert ("storeA", "T3") not in lab.index
    assert not lab["is_synthetic"].any()


def test_kds_loader_accepts_done_at_column(sample, cfg):
    items, bills, verified = sample
    v = verified.rename(columns={"occurred_at": "done_at"})
    lab = load_kds_labels(bills, items, v, cfg)
    assert len(lab) == 2


def test_get_labels_switches_source_without_code_change(sample, cfg):
    items, bills, verified = sample
    c = copy.deepcopy(cfg)
    c["label"]["source"] = "kds_export"
    real = get_labels(bills, c, MACROS, items=items, verified=verified)
    assert not real["is_synthetic"].any()
    c["label"]["source"] = "synthetic"
    syn = get_labels(bills, c, MACROS)
    assert syn["is_synthetic"].all() and len(syn) == len(bills)


def test_synthetic_rule_matches_config_without_noise(sample, cfg):
    _, bills, _ = sample
    c = copy.deepcopy(cfg)
    c["label"]["synthetic"]["noise_std_minutes"] = 0.0
    lab = synthetic_labels(bills, c, MACROS).set_index(["store_id", "transaction_code"])
    # storeA/T1: 2 + Nasi 8 + 0.75*(2-1) + 0.5*0 = 10.75
    assert lab.loc[("storeA", "T1"), "duration_minutes"] == pytest.approx(10.75)
    # storeA/T2 (12:05): 1 bill storeA dlm 15 mnt sebelumnya -> 2+8+0.75+0.5 = 11.25
    assert lab.loc[("storeA", "T2"), "duration_minutes"] == pytest.approx(11.25)
    # storeB/T1: 2 + Mie 7 = 9 (antrean storeA tidak ikut dihitung)
    assert lab.loc[("storeB", "T1"), "duration_minutes"] == pytest.approx(9.0)


def test_synthetic_is_deterministic_and_clipped(sample, cfg):
    _, bills, _ = sample
    a = synthetic_labels(bills, cfg, MACROS)["duration_minutes"]
    b = synthetic_labels(bills, cfg, MACROS)["duration_minutes"]
    assert a.equals(b)
    c = copy.deepcopy(cfg)
    c["label"]["synthetic"]["intercept_minutes"] = 500
    assert synthetic_labels(bills, c, MACROS)["duration_minutes"].max() == cfg["label"]["max_minutes"]
