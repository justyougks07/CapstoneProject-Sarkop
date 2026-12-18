"""Unit dan integration tests untuk pipeline, snapshot, metrics, dan FastAPI analytics API."""

import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pandas as pd
from fastapi.testclient import TestClient

from api import main as api_main
from sarkop import metrics, pipeline, snapshot
from sarkop.constants import SHIFT_NAMES, STORES, shifts_of

STORE_A_ID = "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e"  # Sarkop Tanjung Satu
STORE_B_ID = "658fc576-2940-4bb4-9b79-a0c1519ff7a0"  # Sarkop Jatinangor


def _make_synthetic_raw() -> pd.DataFrame:
    """Bangun DataFrame raw sintetis multi-store, multi-day, multi-shift, dan co-occurrence >= 20 tx."""
    rows = []

    def add_line(store_id, tx_code, line_no, item_name, cat, qty, gross, bdate, bhour, pay, synced, returned=0):
        rows.append({
            "store_id": store_id,
            "transaction_code": tx_code,
            "line_number": line_no,
            "item_code": f"ITM-{item_name[:4].upper()}",
            "item_name": item_name,
            "category": cat,
            "quantity": qty,
            "returned_quantity": returned,
            "gross_sales": gross,
            "receipt_number": f"RCP-{tx_code}",
            "business_date": bdate,
            "business_hour": bhour,
            "occurred_at": f"{bdate}T{bhour:02d}:15:00+07:00",
            "subtotal": gross,
            "grand_total": gross,
            "payment_type": pay,
            "synced_at": synced,
        })

    # 22 transaksi di Store A (Tanjung Satu) lintas 2 tanggal dan mencakup ke-5 shift (8, 15, 17, 23, 3)
    # Semua membeli Kopi Susu + Pisang Goreng agar memenuhi threshold co-occurrence (>=20 item tx, >=10 pair tx).
    for i in range(22):
        day = "2026-10-05" if i < 12 else "2026-10-12"  # Senin minggu 1 & minggu 2
        hour = [8, 15, 17, 23, 3][i % 5]
        pay = "QRIS" if i % 2 == 0 else "Tunai"
        tx = f"TX-A-{i:03d}"
        add_line(STORE_A_ID, tx, 1, "  kopi   susu ", "01 Coffee", 1, 20000, day, hour, pay, "2026-10-12T10:00:00Z")
        add_line(STORE_A_ID, tx, 2, "pisang goreng", "02 Snack", 2, 15000, day, hour, pay, "2026-10-12T10:00:00Z")
        if i < 5:
            add_line(STORE_A_ID, tx, 3, "teh tarik", "03 Non Coffee", 1, 12000, day, hour, pay, "2026-10-12T10:00:00Z")

    # 4 transaksi di Store B (Jatinangor) pada tanggal 2026-10-06 (Selasa) dengan retur sebagian
    for j in range(4):
        hour = 9 if j < 2 else 18
        tx = f"TX-B-{j:03d}"
        add_line(
            STORE_B_ID, tx, 1, "es teh manis", "03 Non Coffee", 3, 10000,
            "2026-10-06", hour, "tunai", "2026-10-12T11:30:00Z", returned=1 if j == 0 else 0,
        )

    return pipeline.rows_to_frame(rows)


class PipelineAndSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.raw = _make_synthetic_raw()
        self.mapping = {
            "Coffee": {"macro_category": "Minuman"},
            "Non Coffee": {"macro_category": "Minuman"},
            "Snack": {"macro_category": "Makanan"},
        }
        self.tables = pipeline.run(self.raw, mapping=self.mapping)
        self.snap = snapshot.build(self.tables)

    def test_merge_raw_deduplicates_keep_last_and_max_cursor(self):
        base = self.raw.iloc[:3].copy()
        update = self.raw.iloc[:1].copy()
        update.loc[update.index[0], "gross_sales"] = 99000
        update.loc[update.index[0], "synced_at"] = "2026-10-13T00:10:00+00:00"

        merged = pipeline.merge_raw(base, update)
        self.assertEqual(len(merged), 3)
        matched = merged[
            (merged["store_id"] == update.iloc[0]["store_id"])
            & (merged["transaction_code"] == update.iloc[0]["transaction_code"])
            & (merged["line_number"] == int(update.iloc[0]["line_number"]))
        ]
        self.assertEqual(int(matched.iloc[0]["gross_sales"]), 99000)

        cursor = pipeline.max_cursor(merged)
        self.assertEqual(cursor, "2026-10-13T00:00:00+00:00")
        self.assertIsNone(pipeline.max_cursor(pd.DataFrame()))

    def test_pipeline_tables_and_snapshot_structure(self):
        items = self.tables["items"]
        tx = self.tables["transactions"]
        pairs = self.tables["pairs"]

        self.assertEqual(len(tx), 26)
        self.assertEqual(set(tx["store_name"]), set(STORES))
        self.assertEqual(set(tx["shift"]), set(SHIFT_NAMES))
        # Retur pada TX-B-000: qty 3 - returned 1 = net_quantity 2
        tx_b0 = items[items["transaction_code"] == "TX-B-000"].iloc[0]
        self.assertEqual(tx_b0["net_quantity"], 2)
        self.assertEqual(tx_b0["macro_category"], "Minuman")
        self.assertEqual(tx_b0["item_name_clean"], "Es Teh Manis")

        # Co-occurrence pair untuk Kopi Susu + Pisang Goreng di Store A
        self.assertEqual(len(pairs), 1)
        pair = pairs.iloc[0]
        self.assertEqual(pair["store_name"], STORES[0])
        self.assertEqual(pair["item_a"], "Kopi Susu")
        self.assertEqual(pair["item_b"], "Pisang Goreng")
        self.assertEqual(int(pair["orders_together"]), 22)

        # Snapshot structure & meta
        self.assertEqual(self.snap["version"], 1)
        self.assertEqual(self.snap["meta"]["data_from"], "2026-10-05")
        self.assertEqual(self.snap["meta"]["data_to"], "2026-10-12")
        self.assertEqual(self.snap["meta"]["transactions"], 26)
        self.assertEqual(self.snap["meta"]["item_lines"], len(items))
        self.assertEqual(self.snap["meta"]["stores"], sorted(STORES, key=lambda s: (s not in STORES, s)))
        self.assertIsNotNone(self.snap["meta"]["last_transaction_at"])

    def test_metrics_all_functions_and_filters(self):
        # KPI tanpa filter
        k_all = metrics.kpi(self.snap)
        self.assertEqual(k_all["orders"], 26)
        # Store A: 22*(20000+15000) + 5*12000 = 830000; Store B: 4*10000 = 40000 -> 870000
        self.assertEqual(k_all["revenue"], 870000.0)
        self.assertEqual(k_all["active_days"], 3)

        # KPI dengan filter store & tanggal
        k_filtered = metrics.kpi(self.snap, store=STORES[0], start="2026-10-12", end="2026-10-12")
        self.assertEqual(k_filtered["orders"], 10)
        self.assertEqual(k_filtered["revenue"], 350000.0)
        self.assertEqual(k_filtered["active_days"], 1)

        # rush_hour (5 shift tumpang tindih + hourly_24 tanpa hitung ganda)
        self.assertEqual(shifts_of(8), ["Shift 1", "Shift 2"])
        self.assertEqual(shifts_of(14), ["Shift 2", "Shift 3"])
        self.assertEqual(shifts_of(20), ["Shift 3", "Shift 4"])
        self.assertEqual(shifts_of(23), ["Shift 4", "Shift 5"])
        self.assertEqual(shifts_of(4), ["Shift 5"])

        rh_all = metrics.rush_hour(self.snap)
        self.assertTrue(len(rh_all["by_hour"]) > 0)
        self.assertEqual(len(rh_all["peaks"]), 10)  # 2 stores * 5 shifts
        self.assertEqual(len(rh_all["hourly_24"]), 48)  # 2 stores * 24 jam
        self.assertEqual(sum(r["total_orders"] for r in rh_all["hourly_24"]), 26)
        self.assertTrue(len(rh_all["heatmap"]) > 0)
        rh_b = metrics.rush_hour(self.snap, store=STORES[1], start="2026-10-06", end="2026-10-06")
        self.assertEqual(len(rh_b["peaks"]), 5)
        self.assertEqual(len(rh_b["hourly_24"]), 24)

        # daily_sales day vs week
        ds_day = metrics.daily_sales(self.snap, period="day")
        ds_week = metrics.daily_sales(self.snap, period="week")
        self.assertEqual(len(ds_day), 3)
        self.assertEqual(len(ds_week), 3)  # Store A (2026-10-05, 2026-10-12), Store B (2026-10-05)
        ds_filtered = metrics.daily_sales(self.snap, store=STORES[1], start="2026-10-06", end="2026-10-06", period="week")
        self.assertEqual(len(ds_filtered), 1)
        self.assertEqual(ds_filtered[0]["date"], "2026-10-05")

        # stores
        st_all = metrics.stores(self.snap)
        self.assertEqual(len(st_all["summary"]), 2)
        self.assertEqual(st_all["summary"][0]["store"], STORES[0])
        st_b = metrics.stores(self.snap, store=STORES[1], start="2026-10-06", end="2026-10-06")
        self.assertEqual(len(st_b["summary"]), 1)
        self.assertEqual(st_b["summary"][0]["busiest_day"], "Selasa")

        # top_menu
        tm_all = metrics.top_menu(self.snap, limit=2)
        self.assertEqual(tm_all["total_menu_sold"], 4)
        self.assertEqual(len(tm_all["top"]), 2)
        self.assertEqual(tm_all["top"][0]["item"], "Pisang Goreng")
        self.assertEqual(tm_all["least"][0]["item"], "Teh Tarik")
        tm_b = metrics.top_menu(self.snap, store=STORES[1], start="2026-10-06", end="2026-10-06")
        self.assertEqual(tm_b["total_menu_sold"], 1)
        self.assertEqual(tm_b["top"][0]["qty"], 11.0)  # 3*3 + 2 = 11

        # menu_pairs
        mp_all = metrics.menu_pairs(self.snap, limit=5)
        self.assertEqual(len(mp_all), 1)
        self.assertEqual(metrics.menu_pairs(self.snap, store=STORES[1]), [])

        # payments
        pay_all = metrics.payments(self.snap)
        pay_map = {p["payment_type"]: p for p in pay_all}
        self.assertEqual(pay_map["tunai"]["orders"], 15)  # 11 Store A + 4 Store B
        self.assertEqual(pay_map["qris"]["orders"], 11)
        pay_b = metrics.payments(self.snap, store=STORES[1], start="2026-10-06", end="2026-10-06")
        self.assertEqual(len(pay_b), 1)
        self.assertEqual(pay_b[0]["orders"], 4)


class FastAPIEndpointsTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmpdir.name)
        self.snap_file = self.tmp_path / "snapshot.json"
        self.clean_dir = self.tmp_path / "clean"
        self.clean_dir.mkdir()

        self.orig_snap_file = api_main.SNAPSHOT_FILE
        self.orig_clean_dir = api_main.CLEAN_DIR
        self.orig_push_token = api_main.PUSH_TOKEN
        self.orig_state = api_main._state["snapshot"]

        self.raw = _make_synthetic_raw()
        self.tables = pipeline.run(self.raw, mapping={
            "Coffee": {"macro_category": "Minuman"},
            "Non Coffee": {"macro_category": "Minuman"},
            "Snack": {"macro_category": "Makanan"},
        })
        pipeline.export_clean(self.tables, out_dir=self.clean_dir)

        api_main.SNAPSHOT_FILE = self.snap_file
        api_main.CLEAN_DIR = self.clean_dir
        api_main.PUSH_TOKEN = "unit-test-token"
        api_main._load()

        self.client = TestClient(api_main.app)

    def tearDown(self):
        api_main.SNAPSHOT_FILE = self.orig_snap_file
        api_main.CLEAN_DIR = self.orig_clean_dir
        api_main.PUSH_TOKEN = self.orig_push_token
        api_main._state["snapshot"] = self.orig_state
        self.tmpdir.cleanup()

    def test_cold_start_csv_fallback_and_503_when_absent(self):
        # snapshot.json tidak ada -> _load() harus fallback ke clean CSV
        self.assertFalse(self.snap_file.exists())
        self.assertIsNotNone(api_main._state["snapshot"])
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["has_snapshot"])

        meta = self.client.get("/meta").json()
        self.assertEqual(meta["data_from"], "2026-10-05")
        self.assertEqual(meta["data_to"], "2026-10-12")
        self.assertIsNone(meta["last_transaction_at"])
        self.assertEqual(meta["transactions"], 26)
        self.assertEqual(meta["stores"], sorted(STORES, key=lambda s: (s not in STORES, s)))

        # Jika snapshot.json korup, tetap fallback ke clean CSV
        self.snap_file.write_text("{corrupt json", encoding="utf-8")
        api_main._load()
        self.assertIsNotNone(api_main._state["snapshot"])

        # Jika snapshot.json & clean_dir keduanya tidak ada -> 503
        self.snap_file.unlink()
        with patch.object(api_main, "CLEAN_DIR", self.tmp_path / "missing_clean"):
            api_main._load()
            self.assertIsNone(api_main._state["snapshot"])
            self.assertFalse(self.client.get("/health").json()["has_snapshot"])
            self.assertEqual(self.client.get("/kpi").status_code, 503)

        # Jika hourly_sales.csv ada tapi 0 baris -> tetap None / 503
        empty_clean = self.tmp_path / "empty_clean"
        empty_clean.mkdir()
        for fname in ("hourly_sales.csv", "payments_daily.csv", "menu_daily.csv", "menu_pairs.csv"):
            with (self.clean_dir / fname).open(encoding="utf-8", newline="") as src:
                header = next(csv.reader(src))
            with (empty_clean / fname).open("w", encoding="utf-8", newline="") as dst:
                csv.writer(dst).writerow(header)
        with patch.object(api_main, "CLEAN_DIR", empty_clean):
            api_main._load()
            self.assertIsNone(api_main._state["snapshot"])
            self.assertEqual(self.client.get("/meta").status_code, 503)

    def test_get_endpoints_with_and_without_filters(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.get("/meta").status_code, 200)

        kpi_all = self.client.get("/kpi").json()
        self.assertEqual(kpi_all["orders"], 26)
        kpi_f = self.client.get("/kpi", params={"store": STORES[1], "start": "2026-10-06", "end": "2026-10-06"})
        self.assertEqual(kpi_f.status_code, 200)
        self.assertEqual(kpi_f.json()["orders"], 4)

        self.assertEqual(self.client.get("/rush-hour").status_code, 200)
        self.assertEqual(
            self.client.get("/rush-hour", params={"store": STORES[0], "start": "2026-10-05", "end": "2026-10-05"}).status_code,
            200,
        )

        self.assertEqual(self.client.get("/daily-sales", params={"period": "day"}).status_code, 200)
        ds_w = self.client.get("/daily-sales", params={"period": "week", "store": STORES[0]})
        self.assertEqual(ds_w.status_code, 200)
        self.assertEqual(len(ds_w.json()), 2)

        self.assertEqual(self.client.get("/stores").status_code, 200)
        self.assertEqual(
            len(self.client.get("/stores", params={"store": STORES[1], "start": "2026-10-06", "end": "2026-10-06"}).json()["summary"]),
            1,
        )

        self.assertEqual(self.client.get("/top-menu", params={"limit": 3}).status_code, 200)
        self.assertEqual(
            self.client.get("/top-menu", params={"store": STORES[1], "start": "2026-10-06", "end": "2026-10-06"}).json()["total_menu_sold"],
            1,
        )

        self.assertEqual(len(self.client.get("/menu-pairs", params={"limit": 5}).json()), 1)
        self.assertEqual(self.client.get("/menu-pairs", params={"store": STORES[1]}).json(), [])

        self.assertEqual(self.client.get("/payments").status_code, 200)
        self.assertEqual(
            self.client.get("/payments", params={"store": STORES[1], "start": "2026-10-06", "end": "2026-10-06"}).json()[0]["orders"],
            4,
        )

    def test_post_snapshot_auth_validation_and_update(self):
        new_snap = snapshot.build(self.tables)
        new_snap["meta"]["transactions"] = 999
        new_snap["hourly"][0]["orders"] = 500

        # Missing / wrong token -> 401
        self.assertEqual(self.client.post("/snapshot", json=new_snap).status_code, 401)
        self.assertEqual(
            self.client.post("/snapshot", json=new_snap, headers={"X-Push-Token": "wrong"}).status_code,
            401,
        )

        # Incomplete payload -> 422
        self.assertEqual(
            self.client.post("/snapshot", json={"meta": {}}, headers={"X-Push-Token": "unit-test-token"}).status_code,
            422,
        )

        # Valid token & payload -> 200, writes temp SNAPSHOT_FILE, updates GET responses
        ok = self.client.post("/snapshot", json=new_snap, headers={"X-Push-Token": "unit-test-token"})
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.json()["ok"])
        self.assertTrue(self.snap_file.exists())
        self.assertEqual(json.loads(self.snap_file.read_text(encoding="utf-8"))["meta"]["transactions"], 999)
        self.assertEqual(self.client.get("/meta").json()["transactions"], 999)


class RefreshCachingAndChatbotTests(unittest.TestCase):
    def setUp(self):
        self.raw = _make_synthetic_raw()
        self.tables = pipeline.run(self.raw, mapping={
            "Coffee": {"macro_category": "Minuman"},
            "Non Coffee": {"macro_category": "Minuman"},
            "Snack": {"macro_category": "Makanan"},
        })
        self.snap = snapshot.build(self.tables)

    def test_refresh_interval_is_five_minutes_and_date_filter_params(self):
        from sarkop import config, supabase_client as sb

        self.assertEqual(config.REFRESH_SECONDS, 300)

        captured = []

        def fake_paginate(url, headers, table, params, page_size, progress=None):
            captured.append((table, list(params)))
            return []

        with patch.object(sb, "_paginate", side_effect=fake_paginate):
            sb.fetch_rows("tok", date_from="2026-10-12", url="https://example.supabase.co", key="pub")
            self.assertEqual(captured[-1][0], "pos_transactions")
            self.assertIn(("business_date", "gte.2026-10-12"), captured[-1][1])

            captured.clear()
            sb.fetch_rows("tok", date_before="2026-10-12", url="https://example.supabase.co", key="pub")
            self.assertEqual(captured[0][0], "pos_transactions")
            self.assertIn(("business_date", "lt.2026-10-12"), captured[0][1])

    def test_owner_chatbot_intents_five_shifts_followup_and_fallback(self):
        from datetime import date
        from sarkop.chatbot import GeminiClient, OwnerChatService, Previous

        # Gemini tanpa API key -> otomatis fallback ke template berbasis fakta
        svc = OwnerChatService.create(
            gemini=GeminiClient(api_key="", model=""),
            today=lambda: date(2026, 10, 12),
        )
        self.assertIsNotNone(svc)

        # 1. Ringkasan omzet
        r_kpi = svc.reply("ringkasan omzet bulan ini", snap=self.snap)
        self.assertEqual(r_kpi.action, "answer")
        self.assertEqual(r_kpi.intent, "ringkasan_omzet")
        self.assertEqual(r_kpi.source, "template")
        self.assertIsNotNone(r_kpi.visual)
        self.assertTrue(len(r_kpi.visual.get("cards", [])) >= 3)

        # 2. Pertanyaan lanjutan hanya cabang ("kalau jatinangor?")
        prev = Previous(
            intent=r_kpi.intent,
            store=r_kpi.store,
            start=r_kpi.period.start if r_kpi.period else None,
            end=r_kpi.period.end if r_kpi.period else None,
            unit=r_kpi.period.unit if r_kpi.period else "range",
        )
        r_follow = svc.reply("kalau jatinangor?", snap=self.snap, previous=prev)
        self.assertEqual(r_follow.action, "answer")
        self.assertEqual(r_follow.store, STORES[1])

        # 3. Jam ramai (5 shift, tanpa hitung ganda di visual.chart)
        r_rush = svc.reply("jam berapa paling ramai tiap shift?", snap=self.snap)
        self.assertEqual(r_rush.action, "answer")
        self.assertEqual(r_rush.intent, "jam_ramai")
        self.assertTrue(any("Shift " in f for f in r_rush.facts))
        self.assertIsNotNone(r_rush.visual)
        self.assertIn("chart", r_rush.visual)

        # 4. RAG istilah (harus memuat info 5 shift & 5 menit)
        r_gloss = svc.reply("apa arti pembagian shift di dashboard?", snap=self.snap)
        self.assertEqual(r_gloss.action, "answer")
        self.assertEqual(r_gloss.intent, "istilah")
        self.assertIn("Shift 5", r_gloss.reply)

        # 5. Penolakan data tidak tersedia (laba/profit) & di luar konteks
        r_unavail = svc.reply("berapa laba bersih bulan ini?", snap=self.snap)
        self.assertEqual(r_unavail.action, "unavailable")

        r_oos = svc.reply("siapa presiden indonesia sekarang?", snap=self.snap)
        self.assertEqual(r_oos.action, "refuse")


if __name__ == "__main__":
    unittest.main()
