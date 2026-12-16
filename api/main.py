"""API publik (read-only) analitik Sarkop.

Tidak mengakses Supabase. Menyimpan snapshot terbaru yang dikirim dashboard
(POST /snapshot dengan header X-Push-Token) di memori + file JSON lokal.
"""

import csv
import json
import os
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import Body, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from sarkop import metrics  # noqa: E402  (murni Python, tanpa pandas)
from sarkop.constants import SHIFTS, STORES  # noqa: E402

SNAPSHOT_FILE = Path(os.environ.get("SNAPSHOT_FILE", ROOT / "data" / "snapshot.json"))
CLEAN_DIR = Path(os.environ.get("CLEAN_DIR", ROOT / "data" / "clean"))
PUSH_TOKEN = os.environ.get("API_PUSH_TOKEN", "")
REQUIRED_KEYS = {"meta", "hourly", "payments", "menu", "pairs"}

app = FastAPI(
    title="Sarkop Analytics API",
    description="Data penjualan Sarkop (read-only). Diperbarui otomatis dari dashboard setiap beberapa menit. "
                "Filter opsional: `store` (nama cabang), `start` & `end` (YYYY-MM-DD).",
    version="1.0.0",
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"], allow_headers=["*"])

_lock = threading.Lock()
_state: dict = {"snapshot": None}


def _read_csv(path: Path) -> list[dict]:
    with path.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def _load_from_clean_csv() -> Optional[dict]:
    """Bangun snapshot dari CSV agregat di data/clean saat snapshot.json tidak tersedia."""
    files = {
        "hourly": CLEAN_DIR / "hourly_sales.csv",
        "payments": CLEAN_DIR / "payments_daily.csv",
        "menu": CLEAN_DIR / "menu_daily.csv",
        "pairs": CLEAN_DIR / "menu_pairs.csv",
    }
    if not all(p.exists() for p in files.values()):
        return None
    try:
        hourly = [
            {
                "store": r["store_name"],
                "date": r["business_date"],
                "hour": int(float(r["hour"])),
                "orders": int(float(r["orders"])),
                "revenue": round(float(r["revenue"]), 2),
                "units": round(float(r["units"]), 2),
            }
            for r in _read_csv(files["hourly"])
        ]
        if not hourly:
            return None
        payments = [
            {
                "store": r["store_name"],
                "date": r["business_date"],
                "payment": r["payment_type"],
                "orders": int(float(r["orders"])),
                "revenue": round(float(r["revenue"]), 2),
            }
            for r in _read_csv(files["payments"])
        ]
        menu = [
            {
                "store": r["store_name"],
                "date": r["business_date"],
                "item": r["item_name_clean"],
                "category": r["macro_category"],
                "qty": round(float(r["qty"]), 2),
                "revenue": round(float(r["revenue"]), 2),
                "orders": int(float(r["orders"])),
            }
            for r in _read_csv(files["menu"])
        ]
        pairs = [
            {
                "store": r["store_name"],
                "item_a": r["item_a"],
                "item_b": r["item_b"],
                "orders_together": int(float(r["orders_together"])),
                "pct_of_item_a": round(float(r["pct_of_item_a"]), 1),
                "pct_of_item_b": round(float(r["pct_of_item_b"]), 1),
                "lift": round(float(r["lift"]), 2),
            }
            for r in _read_csv(files["pairs"])
        ]
    except (OSError, ValueError, KeyError):
        return None

    dates = [r["date"] for r in hourly]
    return {
        "version": 1,
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "data_from": min(dates),
            "data_to": max(dates),
            "last_transaction_at": None,
            "transactions": sum(r["orders"] for r in hourly),
            "item_lines": sum(r["orders"] for r in menu) if menu else 0,
            "stores": sorted({r["store"] for r in hourly}, key=lambda s: (s not in STORES, s)),
            "shifts": SHIFTS,
        },
        "hourly": hourly,
        "payments": payments,
        "menu": menu,
        "pairs": pairs,
    }


def _load():
    if SNAPSHOT_FILE.exists():
        try:
            _state["snapshot"] = json.loads(SNAPSHOT_FILE.read_text(encoding="utf-8"))
            return
        except (OSError, ValueError):
            pass
    _state["snapshot"] = _load_from_clean_csv()


_load()


def snap() -> dict:
    s = _state["snapshot"]
    if s is None:
        raise HTTPException(503, "Belum ada data. Buka dashboard dan login agar data dikirim ke API.")
    return s


Store = Query(None, description="Nama cabang, mis. 'Sarkop Tanjung Satu'")
Start = Query(None, description="Tanggal awal YYYY-MM-DD", pattern=r"^\d{4}-\d{2}-\d{2}$")
End = Query(None, description="Tanggal akhir YYYY-MM-DD", pattern=r"^\d{4}-\d{2}-\d{2}$")


@app.get("/", tags=["info"])
def root():
    return {"name": "Sarkop Analytics API", "docs": "/docs",
            "endpoints": ["/health", "/meta", "/kpi", "/rush-hour", "/daily-sales", "/stores",
                          "/top-menu", "/menu-pairs", "/payments"]}


@app.get("/health", tags=["info"])
def health():
    return {"status": "ok", "has_snapshot": _state["snapshot"] is not None}


@app.get("/meta", tags=["info"], summary="Waktu pembaruan terakhir & cakupan data")
def get_meta():
    return metrics.meta(snap())


@app.get("/kpi", tags=["penjualan"], summary="Ringkasan omzet, pesanan, rata-rata belanja")
def get_kpi(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End):
    return metrics.kpi(snap(), store, start, end)


@app.get("/rush-hour", tags=["penjualan"], summary="Kapan rush hour terjadi di tiap shift?")
def get_rush_hour(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End):
    return metrics.rush_hour(snap(), store, start, end)


@app.get("/daily-sales", tags=["penjualan"], summary="Tren omzet harian / mingguan")
def get_daily_sales(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End,
                    period: Literal["day", "week"] = "day"):
    return metrics.daily_sales(snap(), store, start, end, period)


@app.get("/stores", tags=["penjualan"], summary="Perbandingan cabang & hari paling ramai")
def get_stores(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End):
    return metrics.stores(snap(), store, start, end)


@app.get("/top-menu", tags=["menu"], summary="Menu paling laku & paling jarang laku")
def get_top_menu(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End,
                 limit: int = Query(10, ge=1, le=100)):
    return metrics.top_menu(snap(), store, start, end, limit)


@app.get("/menu-pairs", tags=["menu"], summary="Menu yang sering dibeli bersamaan (seluruh periode)")
def get_menu_pairs(store: Optional[str] = Store, limit: int = Query(10, ge=1, le=100)):
    return metrics.menu_pairs(snap(), store, limit)


@app.get("/payments", tags=["penjualan"], summary="Metode pembayaran")
def get_payments(store: Optional[str] = Store, start: Optional[str] = Start, end: Optional[str] = End):
    return metrics.payments(snap(), store, start, end)


@app.post("/snapshot", tags=["internal"], summary="Kirim snapshot baru (khusus dashboard)")
def post_snapshot(payload: dict = Body(...), x_push_token: Optional[str] = Header(None)):
    if not PUSH_TOKEN or x_push_token != PUSH_TOKEN:
        raise HTTPException(401, "Token tidak valid.")
    missing = REQUIRED_KEYS - payload.keys()
    if missing:
        raise HTTPException(422, f"Snapshot tidak lengkap: {sorted(missing)}")
    with _lock:
        _state["snapshot"] = payload
        try:
            SNAPSHOT_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = SNAPSHOT_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            tmp.replace(SNAPSHOT_FILE)
        except OSError:
            pass  # tetap tersimpan di memori
    return {"ok": True, "generated_at": payload["meta"].get("generated_at")}
