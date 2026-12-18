"""Data untuk chatbot owner: membaca API dashboard DS (baca-saja), lalu menyusunnya menjadi kalimat fakta.

Semua angka dihitung oleh API dashboard atau kode di sini, tidak pernah oleh LLM.
Coba: python -m app.owner_data
"""
from __future__ import annotations

import os
import re
from datetime import date, timedelta

import httpx

from chatbot_ml.config import ML_ROOT
from chatbot_ml.text_models import normalize_text

from .owner_filters import Period, rentang, tanggal


class DashboardError(Exception):
    """reason: not_configured | timeout | network_error | no_data | http_error"""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def rp(x: float) -> str:
    return "Rp " + f"{x:,.0f}".replace(",", ".")


def num(x: float) -> str:
    return f"{x:,.1f}".replace(",", "_").replace(".", ",").replace("_", ".").removesuffix(",0")


class DashboardClient:
    def __init__(self, base_url: str | None = None, timeout: float = 10, transport: httpx.BaseTransport | None = None):
        self.base_url = (base_url if base_url is not None else os.environ.get("DASHBOARD_API_URL", "")).strip().rstrip("/")
        self.timeout, self.transport = timeout, transport

    def get(self, path: str, **params):
        if not self.base_url:
            raise DashboardError("not_configured")
        params = {k: str(v) for k, v in params.items() if v is not None}
        try:
            with httpx.Client(timeout=self.timeout, transport=self.transport) as c:
                r = c.get(self.base_url + path, params=params)
            if r.status_code == 503:  # API hidup, tetapi dashboard belum mengirim data
                raise DashboardError("no_data")
            if r.status_code != 200:
                raise DashboardError("http_error")
            return r.json()
        except httpx.TimeoutException as e:
            raise DashboardError("timeout") from e
        except (httpx.HTTPError, httpx.InvalidURL) as e:
            raise DashboardError("network_error") from e
        except ValueError as e:
            raise DashboardError("http_error") from e


def _f(store: str | None, period: Period | None) -> dict:
    return {"store": store, "start": period.start if period else None, "end": period.end if period else None}


def _where(store: str | None) -> str:
    return store or "semua cabang"


def _fill(visual: dict | None, **parts) -> None:
    """Data tampilan (kartu, grafik, peringkat) untuk halaman owner. Diisi dari angka yang SAMA dengan fakta."""
    if visual is not None:
        visual.update({k: v for k, v in parts.items() if v})


def card(label: str, value: str) -> dict:
    return {"label": label, "value": value}


def rank(label: str, value: float, display: str) -> dict:
    return {"label": label, "value": float(value), "display": display}


def ringkasan(api, store, period, visual=None, **_) -> list[str]:
    k = api.get("/kpi", **_f(store, period))
    if not k["orders"]:
        return []
    facts = [f"Omzet {_where(store)} periode {rentang(k['date_from'], k['date_to'])}: {rp(k['revenue'])} dari "
             f"{num(k['orders'])} pesanan.",
             f"Rata-rata belanja per pesanan {rp(k['avg_order_value'])}."]
    if k["active_days"] > 1:
        facts.append(f"Rata-rata per hari: omzet {rp(k['avg_daily_revenue'])}, {num(k['avg_daily_orders'])} pesanan.")
        days: dict[str, float] = {}
        for r in api.get("/daily-sales", **_f(store, period)):
            days[r["date"]] = days.get(r["date"], 0) + r["revenue"]
        best = max(days, key=days.get)
        facts.append(f"Omzet harian tertinggi: {rp(days[best])} pada {tanggal(best)}.")
        order = sorted(days)
        _fill(visual, chart={"title": "Omzet harian", "unit": "Rp", "labels": [tanggal(d) for d in order],
                             "values": [days[d] for d in order], "highlight": order.index(best)})
    cards = [card("Omzet", rp(k["revenue"])), card("Pesanan", num(k["orders"])), card("Rata-rata belanja", rp(k["avg_order_value"]))]
    if k["active_days"] > 1:
        cards.append(card("Rata-rata omzet per hari", rp(k["avg_daily_revenue"])))
    _fill(visual, cards=cards)
    return facts


def tren(api, store, period, meta, visual=None, **_) -> list[str]:
    """Periode yang ditanya dibanding periode sebelumnya. Bawaan: 7 hari lengkap terakhir."""
    data_to, data_from = date.fromisoformat(meta["data_to"]), date.fromisoformat(meta["data_from"])
    trimmed = False
    last_full = data_to - timedelta(days=1)  # hari terakhir bisa belum penuh, jadi tidak adil dibandingkan
    if period is None:
        period = Period(last_full - timedelta(days=6), last_full, "range")
    elif period.unit != "day" and period.start <= last_full < period.end:
        period, trimmed = Period(period.start, last_full, period.unit), True
    before = period.previous()
    if before.start < data_from:
        return [f"Data belum cukup untuk membandingkan {rentang(period.start, period.end)} dengan periode sebelumnya, "
                f"karena data baru ada sejak {tanggal(data_from)}."]
    now, old = (api.get("/kpi", **_f(store, p)) for p in (period, before))
    if not now["orders"]:
        return []
    facts = [f"Omzet {_where(store)} {rentang(period.start, period.end)}: {rp(now['revenue'])} dari {num(now['orders'])} pesanan.",
             f"Periode pembanding {rentang(before.start, before.end)}: {rp(old['revenue'])} dari {num(old['orders'])} pesanan."]
    cards = [card(f"Omzet {rentang(period.start, period.end)}", rp(now["revenue"])),
             card(f"Pembanding {rentang(before.start, before.end)}", rp(old["revenue"]))]
    if old["revenue"]:
        change = round((now["revenue"] - old["revenue"]) / old["revenue"] * 100, 1)
        facts.append("Omzet tidak berubah." if change == 0 else
                     f"Omzet {'naik' if change > 0 else 'turun'} {num(abs(change))}% dibanding periode pembanding.")
        cards.append(card("Perubahan", "tetap" if change == 0 else f"{'naik' if change > 0 else 'turun'} {num(abs(change))}%"))
    _fill(visual, cards=cards)
    if trimmed:
        facts.append(f"Tanggal {tanggal(data_to)} belum dihitung karena datanya bisa belum lengkap.")
    elif period.end >= data_to:
        facts.append(f"Data {tanggal(data_to)} bisa belum lengkap.")
    return facts


def jam_ramai(api, store, period, question="", visual=None, **_) -> list[str]:
    text = normalize_text(question)
    about_day = re.search(r"\b(hari (apa|paling|ter\w+|yang|mana)|akhir pekan|weekend)\b", text)
    about_hour = re.search(r"\b(jam|pukul|shift|rush)\b", text)
    rush = api.get("/rush-hour", **_f(store, period))
    peaks = [p for p in rush["peaks"] if p["avg_orders_at_peak"] > 0]
    hours: dict[int, float] = {}
    for r in rush.get("by_hour", []):
        hours[r["hour"]] = hours.get(r["hour"], 0) + r["avg_orders"]
    if peaks and hours:
        order = sorted(hours)
        top = max(order, key=hours.get)
        _fill(visual, chart={"title": f"Rata-rata pesanan per jam, {_where(store)}", "unit": "pesanan",
                             "labels": [f"{h:02d}.00" for h in order], "values": [round(hours[h], 1) for h in order],
                             "highlight": order.index(top)},
              cards=[card("Jam paling ramai", f"{top:02d}.00–{top:02d}.59"), card("Rata-rata saat itu", f"{num(hours[top])} pesanan")])
    facts = [f"{p['store']}, shift {p['shift']}: paling ramai jam {p['peak_label']}, rata-rata "
             f"{num(p['avg_orders_at_peak'])} pesanan." for p in peaks]
    if about_hour and not about_day:
        return facts
    by_day: dict[str, list] = {}
    for r in api.get("/stores", **_f(store, period))["by_weekday"] if facts else []:
        by_day.setdefault(r["store"], []).append(r)
    if about_day and not about_hour and any(len(rows) > 1 for rows in by_day.values()):
        facts = []
    for s, rows in by_day.items():
        if len(rows) > 1:
            top, low = max(rows, key=lambda r: r["avg_orders"]), min(rows, key=lambda r: r["avg_orders"])
            facts.append(f"{s}: hari paling ramai {top['day']} (rata-rata {num(top['avg_orders'])} pesanan), "
                         f"paling sepi {low['day']} ({num(low['avg_orders'])} pesanan).")
    return facts


def cabang(api, period, visual=None, **_) -> list[str]:
    rows = api.get("/stores", **_f(None, period))["summary"]  # membandingkan selalu memakai semua cabang
    total = sum(s["revenue"] for s in rows) or 1
    _fill(visual, ranking={"title": "Omzet per cabang", "rows": [rank(s["store"], s["revenue"], f"{num(round(s['revenue'] / total * 100))}%")
                                                                for s in rows]},
          cards=[card(f"Belanja per pesanan, {s['store']}", rp(s["avg_order_value"])) for s in rows])
    return [f"{s['store']}: omzet {rp(s['revenue'])}, {num(s['orders'])} pesanan, rata-rata belanja "
            f"{rp(s['avg_order_value'])}, hari paling ramai {s['busiest_day']}." for s in rows]


def menu(api, store, period, question="", visual=None, **_) -> list[str]:
    d = api.get("/top-menu", limit=100, **_f(store, period))
    if not d["top"]:
        return []
    text = f" {normalize_text(question)} "
    every = {r["item"]: r for r in d["top"] + d["least"]}
    named = [n for n in every if len(n.split()) > 1 and f" {normalize_text(n)} " in text]
    if named:
        r = every[max(named, key=len)]
        rank_no = next((i for i, x in enumerate(d["top"], 1) if x["item"] == r["item"]), None)
        _fill(visual, cards=[card("Porsi terjual", num(r["qty"])), card("Pesanan", num(r["orders"])), card("Omzet", rp(r["revenue"])),
                             *([card("Peringkat", f"{rank_no} dari {num(d['total_menu_sold'])}")] if rank_no else [])])
        return [f"{r['item']} di {_where(store)}: {num(r['qty'])} porsi terjual dalam {num(r['orders'])} pesanan, omzet {rp(r['revenue'])}.",
                (f"Peringkat {rank_no} dari {num(d['total_menu_sold'])} menu yang terjual." if rank_no
                 else f"Termasuk menu yang jarang laku dari {num(d['total_menu_sold'])} menu yang terjual.")]

    def names(rows):
        return ", ".join(f"{r['item']} ({num(r['qty'])} porsi)" for r in rows)
    top = d["top"][:5]
    least = [r for r in d["least"] if r["item"] not in {t["item"] for t in top}][:5]
    best, worst = f"Menu terlaris di {_where(store)}: {names(top)}.", f"Menu paling jarang laku di {_where(store)}: {names(least)}."
    def ranking(title, rows):
        return {"title": title, "rows": [rank(r["item"], r["qty"], f"{num(r['qty'])} porsi") for r in rows]}
    if least and re.search(r"\b(jarang|kurang|sepi|sedikit|rendah|terbawah|dihapus|dihentikan|dicoret|dihilangkan|susah|buruk|"
                           r"(tidak|belum|paling tidak) (laku|laris|diminati|pernah))\b", normalize_text(question)):
        _fill(visual, ranking=ranking(f"Menu paling jarang laku, {_where(store)}", least))
        return [worst]
    _fill(visual, ranking=ranking(f"Menu terlaris, {_where(store)}", top))
    return [best, worst] if least else [best]


def paket(api, store, question="", visual=None, **_) -> list[str]:
    rows = api.get("/menu-pairs", store=store, limit=100)
    text = f" {normalize_text(question)} "
    names = {n for p in rows for n in (p["item_a"], p["item_b"]) if len(n.split()) > 1 and f" {normalize_text(n)} " in text}
    rows = [p for p in rows if not names or names & {p["item_a"], p["item_b"]}][:5]
    _fill(visual, ranking={"title": "Sering dibeli bersama", "rows": [
        rank(f"{p['item_a']} + {p['item_b']}", p["orders_together"], f"{num(p['orders_together'])} kali") for p in rows]})
    return [f"{p['item_a']} dan {p['item_b']} dibeli bersama {num(p['orders_together'])} kali di {p['store']}." for p in rows]


def _payment(name: str) -> str:
    return name.upper() if name.lower() in {"qris", "edc"} else name.capitalize()


def pembayaran(api, store, period, visual=None, **_) -> list[str]:
    rows = api.get("/payments", **_f(store, period))
    _fill(visual, ranking={"title": "Metode pembayaran", "rows": [
        rank(_payment(p["payment_type"]), p["orders"], f"{num(p['pct_orders'])}%") for p in rows]})
    return [f"{_payment(p['payment_type'])}: {num(p['orders'])} pesanan ({num(p['pct_orders'])}%), omzet {rp(p['revenue'])}."
            for p in rows]


# intent -> (pengambil fakta, judul sumber, apakah periode berpengaruh)
TOPICS = {
    "ringkasan_omzet": (ringkasan, "Ringkasan penjualan", True),
    "tren_omzet": (tren, "Tren omzet", True),
    "jam_ramai": (jam_ramai, "Jam ramai", True),
    "perbandingan_cabang": (cabang, "Cabang dan hari", True),
    "performa_menu": (menu, "Menu laris", True),
    "ide_paket": (paket, "Sering dibeli bersama (seluruh riwayat)", False),
    "metode_bayar": (pembayaran, "Metode pembayaran", True),
}


def get_facts(topic: str, api: DashboardClient, store: str | None = None, period: Period | None = None,
              question: str = "", meta: dict | None = None, visual: dict | None = None) -> list[str]:
    """Fakta siap pakai. Daftar kosong berarti tidak ada transaksi pada filter itu.

    visual (opsional) diisi kartu, grafik, dan peringkat dari angka yang sama, untuk halaman owner.
    """
    meta = meta or api.get("/meta")
    if not meta["data_to"]:
        return []
    return TOPICS[topic][0](api=api, store=store, period=period, question=question, meta=meta, visual=visual)


if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv(ML_ROOT / ".env")
    client = DashboardClient()
    for name in TOPICS:
        print(f"\n[{name}]")
        try:
            for line in get_facts(name, client) or ["(tidak ada data)"]:
                print("-", line)
        except DashboardError as err:
            print("GAGAL:", err.reason)
            break
