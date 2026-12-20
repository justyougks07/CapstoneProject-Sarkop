"""Simulasi antrean, profil waktu masak, model antrean, dan POST /predict-queue."""
import shutil
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from estimator.menu_profile import MenuTimeProfile, bills_workload, build_profile
from estimator.queue_sim import Entry, queue_labels, schedule_from_now, simulate_history

STORE = "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e"
NOW = datetime(2026, 12, 14, 11, 30, tzinfo=timezone.utc)          # 19.30 WITA
NASI, MIE, TEH = "Nasi Beef Shortplate", "Indomie Goreng Jumbo Special", "Teh Susu Creamy"


def order(oid, minutes_ago, items, **kw):
    return {"order_id": oid, "ordered_at": (NOW - timedelta(minutes=minutes_ago)).isoformat(),
            "items": [{"item_name": n, "quantity": q} for n, q in items], **kw}


FIVE = [order("#101", 10, [(MIE, 1)]), order("#102", 8, [("Nasi Goreng Beef Shortplate", 1)]),
        order("#103", 6, [(MIE, 2)]), order("#104", 4, [(NASI, 1)]), order("#105", 2, [(NASI, 1), (TEH, 1)])]
NEW = order("#106", 0, [(NASI, 1)])


def body(orders, **kw):
    return {"store_id": STORE, "now": NOW.isoformat(), "orders": orders, **kw}


def bills_frame(rows, store="s1"):
    """rows: (menit sejak awal, waktu masak profil, porsi)"""
    t0 = pd.Timestamp("2026-12-14 10:00", tz="UTC")
    return pd.DataFrame({"store_id": store, "transaction_code": [f"t{i}" for i in range(len(rows))],
                         "ordered_at": [t0 + pd.Timedelta(minutes=m) for m, _, _ in rows],
                         "own_workload_minutes": [s for _, s, _ in rows], "total_qty": [q for _, _, q in rows]})


@pytest.fixture
def client(trained_queue_models, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(trained_queue_models))
    from app.main import app
    with TestClient(app) as c:
        yield c


# ------------------------------------------------------------------ profil waktu masak
def test_profile_matches_old_category_rule_and_unknown_item(cfg):
    profile = MenuTimeProfile(build_profile(cfg, {"nasi a": "Makanan Berat (Nasi)", "teh b": "Minuman"}))
    s = cfg["label"]["synthetic"]
    base = s["base_minutes_by_macro"]["Makanan Berat (Nasi)"]
    assert profile.bill_workload([("Nasi A", 2), ("Teh B", 1)]) == (base + s["per_extra_quantity_minutes"] * 2, [])
    minutes, unknown = profile.bill_workload([("Menu Rahasia", 1)])
    assert unknown == ["Menu Rahasia"] and minutes == s["base_minutes_by_macro"][cfg["unknown_macro"]]


def test_manual_override_per_menu(cfg, tmp_path, monkeypatch):
    csv = tmp_path / "overrides.csv"
    csv.write_text("# komentar\nitem_name,base_minutes,per_extra_qty_minutes,catatan\nNasi A,12,,staf dapur\n",
                   encoding="utf-8")
    local = {**cfg, "menu_time": {**cfg["menu_time"], "overrides_csv": str(csv)}}
    profile = MenuTimeProfile(build_profile(local, {"nasi a": "Makanan Berat (Nasi)"}))
    entry = profile.data["items"]["nasi a"]
    assert entry["base_minutes"] == 12 and entry["source"] == "manual" and not profile.data["is_synthetic"]
    assert entry["per_extra_qty_minutes"] == cfg["label"]["synthetic"]["per_extra_quantity_minutes"]
    csv.write_text("item_name,base_minutes\nNasi A,-1\n", encoding="utf-8")
    with pytest.raises(ValueError):
        build_profile(local, {"nasi a": "Makanan Berat (Nasi)"})


def test_vectorized_workload_equals_single_bill(cfg):
    profile = MenuTimeProfile(build_profile(cfg, {"nasi a": "Makanan Berat (Nasi)", "teh b": "Minuman"}))
    items = pd.DataFrame({"store_id": ["s", "s", "s"], "transaction_code": ["t1", "t1", "t2"],
                          "item_name": ["Teh B", "Nasi A", "Menu X"], "net_quantity": [2.0, 1.0, 1.0]})
    w = bills_workload(items, profile)
    assert w[("s", "t1")] == profile.bill_workload([("Teh B", 2), ("Nasi A", 1)])[0]
    assert w[("s", "t2")] == profile.bill_workload([("Menu X", 1)])[0]


# ------------------------------------------------------------------ simulasi
def test_empty_queue_starts_immediately():
    plan, overflow = schedule_from_now([Entry(False, 8)], 0.0, 2)
    assert (plan[0].start, plan[0].end, overflow) == (0.0, 8.0, False)
    snap = simulate_history(bills_frame([(0, 8, 1)]), 2)
    assert snap.iloc[0][["wait_minutes", "queue_bills_ahead", "queue_workload_minutes"]].tolist() == [0, 0, 0]


def test_one_slot_versus_two_slots():
    rows = [(0, 8, 1), (0, 8, 1), (0, 8, 2)]
    one, two = simulate_history(bills_frame(rows), 1), simulate_history(bills_frame(rows), 2)
    assert one["wait_minutes"].tolist() == [0, 8, 16]
    assert two["wait_minutes"].tolist() == [0, 0, 8]
    assert two.iloc[2][["queue_bills_ahead", "queue_items_ahead", "queue_workload_minutes"]].tolist() == [2, 2, 16]


def test_cooking_orders_count_remaining_work_only():
    # pesanan pertama sudah dimasak 5 dari 8 menit saat pesanan kedua masuk
    snap = simulate_history(bills_frame([(0, 8, 1), (5, 4, 1)]), 1)
    assert snap.iloc[1]["queue_workload_minutes"] == 3 and snap.iloc[1]["wait_minutes"] == 3
    assert snap.iloc[1]["sim_end_minutes"] == 7


def test_more_cooking_than_slots_opens_slot_when_count_drops():
    plan, overflow = schedule_from_now([Entry(True, 1), Entry(True, 2), Entry(True, 5), Entry(False, 4)], 0.0, 2)
    assert overflow and plan[-1].start == 2  # dua masih dimasak sampai menit 2


def test_no_future_leakage_and_stores_are_independent():
    rows = [(0, 8, 1), (1, 7, 2), (2, 8, 1), (3, 5, 1)]
    base = simulate_history(bills_frame(rows), 2)
    later = bills_frame(rows + [(3.5, 30, 9), (4, 30, 9)])                     # bill sesudahnya ditambah
    other = pd.concat([bills_frame(rows), bills_frame([(0.5, 30, 9)] * 3, store="s2")]).sort_values(
        "ordered_at", kind="stable").reset_index(drop=True)                    # store lain di waktu yang sama
    cols = ["wait_minutes", "queue_workload_minutes", "queue_bills_ahead", "queue_items_ahead", "sim_end_minutes"]
    pd.testing.assert_frame_equal(simulate_history(later, 2).iloc[:4][cols], base[cols])
    s1 = simulate_history(other, 2)
    pd.testing.assert_frame_equal(s1[other["store_id"] == "s1"][cols].reset_index(drop=True), base[cols])


def test_unsorted_history_is_rejected():
    with pytest.raises(ValueError):
        simulate_history(bills_frame([(5, 8, 1), (0, 8, 1)]), 2)


def test_synthetic_labels_reproducible_and_bounded(cfg):
    bills = bills_frame([(i * 0.5, 8, 1) for i in range(40)])
    a, b = queue_labels(bills, cfg)[0], queue_labels(bills, cfg)[0]
    pd.testing.assert_frame_equal(a, b)
    lo, hi = cfg["label"]["min_minutes"], cfg["label"]["max_minutes"]
    assert a["duration_minutes"].between(lo, hi).all() and a["is_synthetic"].all()


def test_training_table_and_metadata(trained_queue_models, cfg):
    import json
    from estimator.config import resolve
    meta = json.loads((trained_queue_models / "queue" / "metadata.json").read_text(encoding="utf-8"))
    assert meta["is_synthetic"] is True and "SINTETIS" in meta["synthetic_warning"]
    assert set(meta["test_metrics"]) == {"simulasi_murni", "gradient_boosting_current", "gradient_boosting_queue"}
    main = json.loads((trained_queue_models / "metadata.json").read_text(encoding="utf-8"))
    assert main["queue_model"]["model_version"] == meta["model_version"] and main["is_synthetic"] is True
    table = resolve(cfg["queue_label"]["training_table"])
    if table.exists():
        df = pd.read_csv(table, nrows=50)
        assert {"queue_workload_minutes", "wait_minutes", "duration_minutes"} <= set(df.columns)


# ------------------------------------------------------------------ POST /predict-queue
def test_predict_queue_all_orders(client):
    r = client.post("/predict-queue", json=body(FIVE + [NEW]))
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["method"] == "model" and d["is_synthetic"] is True and d["kitchen_slots"] == 5
    assert [e["order_id"] for e in d["estimates"]] == ["#101", "#102", "#103", "#104", "#105", "#106"]
    assert [e["position_in_queue"] for e in d["estimates"]] == [1, 2, 3, 4, 5, 6]
    for e, o in zip(d["estimates"], FIVE + [NEW]):
        assert e["range_min"] <= e["estimate_minutes"] <= e["range_max"]
        assert e["queue_status"] in {"cooking", "waiting"}
        ready = datetime.fromisoformat(e["estimated_ready_at"])
        expected = datetime.fromisoformat(o["ordered_at"]) + timedelta(minutes=e["estimate_minutes"])
        assert abs((ready - expected).total_seconds()) <= 60 and ready >= NOW - timedelta(seconds=30)


def test_new_order_does_not_change_orders_ahead(client):
    before = client.post("/predict-queue", json=body(FIVE)).json()["estimates"]
    after = client.post("/predict-queue", json=body(FIVE + [NEW])).json()["estimates"]
    assert after[:5] == before
    only = client.post("/predict-queue", json=body(FIVE + [NEW], target_order_id="#106")).json()
    assert [e["order_id"] for e in only["estimates"]] == ["#106"] and only["estimates"][0] == after[5]


def test_busier_queue_means_longer_estimate(client):
    quiet = client.post("/predict-queue", json=body([NEW], target_order_id="#106")).json()["estimates"][0]
    crowd = [order(f"x{i}", 5 - i * 0.3, [(NASI, 3)], status="waiting") for i in range(12)]
    busy = client.post("/predict-queue", json=body(crowd + [NEW], target_order_id="#106")).json()["estimates"][0]
    assert busy["estimate_minutes"] > quiet["estimate_minutes"] + 5 and busy["queue_status"] == "waiting"


def test_status_and_started_at_are_used(client):
    cooking = order("#1", 9, [(NASI, 1)], status="cooking", started_at=(NOW - timedelta(minutes=7)).isoformat())
    waiting = order("#1", 9, [(NASI, 1)], status="waiting")
    a = client.post("/predict-queue", json=body([cooking])).json()
    b = client.post("/predict-queue", json=body([waiting])).json()
    assert a["estimates"][0]["queue_status"] == "cooking" and b["estimates"][0]["queue_status"] == "waiting"
    assert a["estimates"][0]["estimate_minutes"] < b["estimates"][0]["estimate_minutes"]
    assert not any("status" in w for w in a["warnings"])


def test_guessed_status_respects_fifo(client):
    orders = [order("#1", 4, [(NASI, 1)], status="cooking", started_at=(NOW - timedelta(minutes=3)).isoformat()),
              order("#2", 2, [(MIE, 2)], status="waiting"), order("#3", 1, [(NASI, 1)]), NEW]
    d = client.post("/predict-queue", json=body(orders)).json()
    assert [e["queue_status"] for e in d["estimates"]] == ["cooking", "waiting", "waiting", "waiting"]
    just_now = client.post("/predict-queue", json=body([NEW])).json()["estimates"][0]
    assert just_now["queue_status"] == "waiting"  # baru masuk: belum dimasak, tunggu 0 menit


def test_transaction_code_alias_and_unknown_items(client):
    o = order("x", 0, [("Menu Rahasia Baru", 1)])
    o["transaction_code"] = o.pop("order_id")
    d = client.post("/predict-queue", json=body([o], store_id="toko-baru")).json()
    assert d["estimates"][0]["order_id"] == "x"
    assert any("tidak dikenal" in w and "Menu Rahasia Baru" in w for w in d["warnings"])
    assert any("store_id tidak dikenal" in w for w in d["warnings"])


@pytest.mark.parametrize("patch", [
    {"orders": []},
    {"orders": [order("#1", 1, [(NASI, 1)]), order("#1", 0, [(NASI, 1)])]},          # order_id ganda
    {"target_order_id": "#999"},
    {"now": "2026-12-14T11:30:00"},                                                   # tanpa zona waktu
    {"orders": [order("#1", -10, [(NASI, 1)])]},                                      # pesanan dari masa depan
    {"orders": [order("#1", 1, [(NASI, 1)], status="waiting", started_at=NOW.isoformat())]},
    {"orders": [order("#1", 1, [(NASI, 1)], status="selesai")]},
    {"orders": [order("#1", 1, [(NASI, 0)])]},
    {"orders": [order("#1", 1, [])]},
    {"orders": [{**order("#1", 1, [(NASI, 1)]), "meja": 3}]},
    {"lain": 1},
    {"orders": [order("#1", 1, [(NASI, 1)], status="hold", started_at=NOW.isoformat())]},
    {"batching": {"items": [{"item_name": NASI, "max_portions": 0}]}},
    {"batching": {"items": [{"item_name": NASI}], "max_overtake_orders": -1}},
    {"batching": {"items": [{"item_name": NASI}], "join_window_minutes": -1}},
    {"batching": {"items": [{"item_name": NASI}], "aktif": True}},
])
def test_predict_queue_invalid_input(client, patch):
    r = client.post("/predict-queue", json={**body([order("#1", 1, [(NASI, 1)])]), **patch})
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_INPUT"
    assert "Traceback" not in r.text


def test_missing_queue_model_falls_back_to_simulation(trained_queue_models, tmp_path, monkeypatch):
    shutil.copytree(trained_queue_models, tmp_path / "m", ignore=shutil.ignore_patterns("text"))
    (tmp_path / "m" / "queue" / "model.joblib").write_bytes(b"rusak")
    monkeypatch.setenv("MODEL_DIR", str(tmp_path / "m"))
    from app.main import app
    with TestClient(app) as c:
        d = c.post("/predict-queue", json=body(FIVE + [NEW])).json()
        assert d["method"] == "fallback" and any("simulasi" in w for w in d["warnings"])
        assert all(e["range_min"] <= e["estimate_minutes"] <= e["range_max"] for e in d["estimates"])
        assert c.post("/predict", json={"store_id": STORE, "ordered_at": NOW.isoformat(),
                                        "items": [{"item_name": NASI, "quantity": 1}]}).json()["method"] == "model"


def test_no_queue_artifacts_returns_503_but_predict_still_works(trained_queue_models, tmp_path, monkeypatch):
    shutil.copytree(trained_queue_models, tmp_path / "m", ignore=shutil.ignore_patterns("text", "queue"))
    monkeypatch.setenv("MODEL_DIR", str(tmp_path / "m"))
    from app.main import app
    with TestClient(app) as c:
        r = c.post("/predict-queue", json=body([NEW]))
        assert r.status_code == 503 and r.json()["error"]["code"] == "MODEL_UNAVAILABLE"
        assert c.post("/predict", json={"store_id": STORE, "ordered_at": NOW.isoformat(),
                                        "items": [{"item_name": NASI, "quantity": 1}]}).status_code == 200


def test_predict_queue_requires_api_key_when_set(trained_queue_models, monkeypatch):
    monkeypatch.setenv("MODEL_DIR", str(trained_queue_models))
    monkeypatch.setenv("SERVICE_API_KEY", "kunci-service")
    from app.main import app
    with TestClient(app) as c:
        assert c.post("/predict-queue", json=body([NEW])).status_code == 401
        assert c.get("/menu-items").status_code == 401
        assert c.post("/predict-queue", json=body([NEW]), headers={"X-API-Key": "kunci-service"}).status_code == 200


# ------------------------------------------------------------------ hold dan penggabungan (v0.4.0+)
NG = "Nasi Goreng Beef Shortplate"
FULL = [order(f"#10{i}", 6 - i, [(NASI, 1)], status="cooking",
              started_at=(NOW - timedelta(minutes=5 - i)).isoformat()) for i in range(1, 6)]   # 5 slot terisi
WAIT = [order("#106", 0.8, [(NG, 1)], status="waiting"), order("#107", 0.5, [(MIE, 1)], status="waiting"),
        order("#108", 0, [(NG, 1)], status="waiting")]
RULES = {"items": [{"item_name": NG, "max_portions": 3}], "max_overtake_orders": 1}


def by_id(d):
    return {e["order_id"]: e for e in d["estimates"]}


def test_batching_null_is_same_as_not_sent(client):
    a = client.post("/predict-queue", json=body(FULL + WAIT)).json()
    b = client.post("/predict-queue", json=body(FULL + WAIT, batching=None)).json()
    assert a == b and all(e["batched_with"] == [] for e in a["estimates"])


def test_overtaking_order_shares_ready_time_with_its_batch(client):
    plain = by_id(client.post("/predict-queue", json=body(FULL + WAIT)).json())
    d = client.post("/predict-queue", json=body(FULL + WAIT, batching=RULES)).json()
    est = by_id(d)
    assert est["#108"]["batched_with"] == ["#106"] and est["#106"]["batched_with"] == ["#108"]
    assert est["#108"]["estimated_ready_at"] == est["#106"]["estimated_ready_at"]       # digabung, bukan dijumlah
    assert est["#108"]["estimated_ready_at"] < plain["#108"]["estimated_ready_at"]
    assert est["#107"] == plain["#107"]                                                  # yang disalip tidak berubah
    assert any("digabung" in w for w in d["warnings"])


@pytest.mark.parametrize("rules", [
    {**RULES, "max_overtake_orders": 0},                                  # batas salip
    {"items": [{"item_name": NG, "max_portions": 1}]},                    # wajan hanya 1 porsi
    {"items": [{"item_name": MIE}]},                                      # menu nasi goreng tidak dicentang
])
def test_rules_can_block_batching(client, rules):
    plain = client.post("/predict-queue", json=body(FULL + WAIT)).json()["estimates"]
    d = client.post("/predict-queue", json=body(FULL + WAIT, batching=rules)).json()
    assert d["estimates"] == plain


def test_no_batching_when_a_slot_is_free(client):
    quiet = [order("#201", 1, [(NG, 1)], status="waiting"), order("#202", 0, [(NG, 1)], status="waiting")]
    d = client.post("/predict-queue", json=body(quiet, batching=RULES)).json()
    assert all(e["batched_with"] == [] for e in d["estimates"])


def test_join_window_lets_order_join_a_pan_already_cooking(client):
    started = (NOW - timedelta(minutes=1)).isoformat()
    busy = [order("#301", 1, [(NG, 1)], status="cooking", started_at=started)] + [
        order(f"#30{i}", 1, [(NASI, 1)], status="cooking", started_at=started) for i in range(2, 6)]
    new = order("#306", 0, [(NG, 1)])
    no_window = by_id(client.post("/predict-queue", json=body(busy + [new], batching=RULES)).json())
    assert no_window["#306"]["batched_with"] == []                       # null: hanya yang belum mulai dimasak
    est = by_id(client.post("/predict-queue", json=body(busy + [new], batching={**RULES, "join_window_minutes": 2})).json())
    assert est["#306"]["batched_with"] == ["#301"] and est["#306"]["queue_status"] == "cooking"
    assert est["#306"]["estimated_ready_at"] == est["#301"]["estimated_ready_at"]
    assert est["#306"]["estimated_ready_at"] < no_window["#306"]["estimated_ready_at"]
    late = by_id(client.post("/predict-queue", json=body(busy + [new], batching={**RULES, "join_window_minutes": 0.5})).json())
    assert late["#306"]["batched_with"] == []                            # sudah lewat 0,5 menit


def test_hold_orders_are_left_out_of_the_queue(client):
    held = {**WAIT[1], "status": "hold"}
    d = client.post("/predict-queue", json=body(FULL + [WAIT[0], held, WAIT[2]])).json()
    without = client.post("/predict-queue", json=body(FULL + [WAIT[0], WAIT[2]])).json()
    assert d["held_order_ids"] == ["#107"] and "#107" not in by_id(d)
    assert d["estimates"] == without["estimates"]
    t = client.post("/predict-queue", json=body(FULL + [held], target_order_id="#107")).json()
    assert t["estimates"] == [] and t["held_order_ids"] == ["#107"] and any("hold" in w for w in t["warnings"])
    only_hold = client.post("/predict-queue", json=body([held])).json()
    assert only_hold["estimates"] == [] and only_hold["held_order_ids"] == ["#107"]


def test_guessed_cooking_never_exceeds_slots(client):
    d = client.post("/predict-queue", json=body(FULL + [order("#106", 1.5, [(NASI, 1)])])).json()  # sebelum #105
    assert by_id(d)["#106"]["queue_status"] == "waiting"
    assert not any("lebih banyak dari kitchen_slots" in w for w in d["warnings"])


def test_menu_items_for_checkboxes(client):
    d = client.get("/menu-items").json()
    names = [m["item_name"] for m in d["items"]]
    assert d["is_synthetic"] is True and len(names) == len(set(names)) > 100
    assert NG in names and {m["category"] for m in d["items"]} >= {"Minuman"}
    unknown = client.post("/predict-queue", json=body([NEW], batching={"items": [{"item_name": "Menu Fiktif"}]})).json()
    assert any("tidak ada di daftar menu" in w for w in unknown["warnings"])


# ------------------------------------------------------------------ kolom null, izin salip, hanya menu dicentang
@pytest.mark.parametrize("rules", [
    {"items": None},
    {"items": []},
    {"items": [{"item_name": NG, "checked": False}, {"item_name": NG.lower(), "checked": None}]},
    {"items": [{"item_name": None}, {"item_name": None, "max_portions": None, "checked": None}]},
    {"items": None, "allow_overtake": None, "max_overtake_orders": None, "join_window_minutes": None},
])
def test_null_or_unchecked_fields_are_skipped_without_error(client, rules):
    plain = client.post("/predict-queue", json=body(FULL + WAIT)).json()["estimates"]
    r = client.post("/predict-queue", json=body(FULL + WAIT, batching=rules))
    assert r.status_code == 200 and r.json()["estimates"] == plain


def test_null_rule_values_add_no_limit(client):
    explicit = client.post("/predict-queue", json=body(FULL + WAIT, batching={
        "items": [{"item_name": NG, "max_portions": None, "checked": True}], "allow_overtake": None,
        "max_overtake_orders": None, "join_window_minutes": None})).json()["estimates"]
    short = client.post("/predict-queue", json=body(FULL + WAIT, batching={"items": [{"item_name": NG}]})).json()
    assert explicit == short["estimates"] and by_id(short)["#108"]["batched_with"] == ["#106"]


def test_duplicate_menu_does_not_error_and_uses_smallest_limit(client):
    plain = client.post("/predict-queue", json=body(FULL + WAIT)).json()["estimates"]
    r = client.post("/predict-queue", json=body(FULL + WAIT, batching={
        "items": [{"item_name": NG, "max_portions": 3}, {"item_name": " nasi goreng BEEF shortplate", "max_portions": 1}]}))
    assert r.status_code == 200 and r.json()["estimates"] == plain          # batas 1 porsi: tidak bisa digabung
    assert any("ganda" in w for w in r.json()["warnings"])


def test_overtake_permission(client):
    blocked = client.post("/predict-queue", json=body(FULL + WAIT, batching={**RULES, "allow_overtake": False})).json()
    assert all(e["batched_with"] == [] for e in blocked["estimates"])       # #108 harus menyalip #107: dilarang
    neighbours = [WAIT[0], WAIT[2]]                                          # tanpa #107: tidak ada yang disalip
    ok = by_id(client.post("/predict-queue", json=body(FULL + neighbours, batching={**RULES, "allow_overtake": False})).json())
    assert ok["#108"]["batched_with"] == ["#106"]


def test_only_checked_menus_join_the_pan(client):
    mixed = [WAIT[0], WAIT[1], order("#108", 0, [(NG, 1), (MIE, 1)], status="waiting")]
    plain = by_id(client.post("/predict-queue", json=body(FULL + mixed)).json())
    est = by_id(client.post("/predict-queue", json=body(FULL + mixed, batching=RULES)).json())
    assert est["#108"]["batched_with"] == ["#106"]
    # Indomie #108 tidak dicentang, jadi tetap mengantre: #108 tidak siap bersamaan dengan #106.
    assert est["#108"]["estimated_ready_at"] > est["#106"]["estimated_ready_at"]
    assert est["#108"]["estimated_ready_at"] <= plain["#108"]["estimated_ready_at"]
    no_shared = [WAIT[0], WAIT[1], order("#108", 0, [(MIE, 1)], status="waiting")]
    both = {"items": [{"item_name": NG}, {"item_name": MIE}], "max_overtake_orders": 1}
    d = client.post("/predict-queue", json=body(FULL + no_shared, batching=both)).json()
    assert by_id(d)["#108"]["batched_with"] == ["#107"]    # ikut wajan Indomie #107, bukan Nasi Goreng #106


def test_status_source_shows_where_status_came_from(client):
    d = by_id(client.post("/predict-queue", json=body([order("#1", 3, [(NASI, 1)], status="cooking"),
                                                       order("#2", 1, [(NASI, 1)])])).json())
    assert d["#1"]["status_source"] == "input" and d["#2"]["status_source"] == "antrean"
