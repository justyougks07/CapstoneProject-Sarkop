"""SALINAN rumus dashboard tim Data Science (repo dashboard: sarkop/metrics.py dan sarkop/constants.py).

Disalin, bukan diimpor, karena repo dashboard tidak boleh diubah dan tidak ikut di-deploy bersama chatbot-service.
Isi fungsi sama persis dengan aslinya; hanya import yang digabung ke satu file. Bila tim DS mengubah rumusnya,
salin ulang file ini supaya angka chatbot tetap sama dengan angka di dashboard.
"""
from collections import defaultdict
from datetime import date, timedelta

STORE_NAMES = {
    "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e": "Sarkop Tanjung Satu",
    "658fc576-2940-4bb4-9b79-a0c1519ff7a0": "Sarkop Jatinangor",
}
STORES = list(STORE_NAMES.values())
STORE_COLORS = {"Sarkop Tanjung Satu": "#1f6f5c", "Sarkop Jatinangor": "#d9822b"}

DAYS_ID = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"]

# Shift kerja (jam lokal toko). Shift malam melewati tengah malam.
SHIFTS = [
    {"name": "Pagi", "start": 6, "end": 14, "label": "Pagi (06.00–13.59)"},
    {"name": "Siang", "start": 14, "end": 22, "label": "Siang (14.00–21.59)"},
    {"name": "Malam", "start": 22, "end": 6, "label": "Malam (22.00–05.59)"},
]
SHIFT_NAMES = [s["name"] for s in SHIFTS]
SHIFT_COLORS = {"Pagi": "#e0a526", "Siang": "#d9822b", "Malam": "#2f4b7c"}


def shift_of(hour: int) -> str:
    for s in SHIFTS:
        if s["start"] < s["end"]:
            if s["start"] <= hour < s["end"]:
                return s["name"]
        elif hour >= s["start"] or hour < s["end"]:
            return s["name"]
    return SHIFTS[-1]["name"]


def shift_hours(name: str) -> list[int]:
    """Urutan jam dalam satu shift (mis. Malam: 22, 23, 0 … 5)."""
    s = next(x for x in SHIFTS if x["name"] == name)
    n = (s["end"] - s["start"]) % 24
    return [(s["start"] + i) % 24 for i in range(n)]

def _filter(records, store=None, start=None, end=None):
    stores = {store} if isinstance(store, str) else (set(store) if store else None)
    for r in records:
        if stores and r["store"] not in stores:
            continue
        if "date" in r and ((start and r["date"] < start) or (end and r["date"] > end)):
            continue
        yield r


def _weekday(d: str) -> int:
    return date.fromisoformat(d).weekday()


def _hour_label(h: int) -> str:
    return f"{h:02d}.00–{h:02d}.59"


def _r(x, n=2):
    return round(float(x), n)


def meta(snap):
    return snap["meta"]


def kpi(snap, store=None, start=None, end=None):
    rows = list(_filter(snap["hourly"], store, start, end))
    revenue = sum(r["revenue"] for r in rows)
    orders = sum(r["orders"] for r in rows)
    units = sum(r["units"] for r in rows)
    days = len({r["date"] for r in rows})
    return {
        "revenue": _r(revenue), "orders": orders, "units": _r(units),
        "avg_order_value": _r(revenue / orders) if orders else 0,
        "active_days": days,
        "avg_daily_revenue": _r(revenue / days) if days else 0,
        "avg_daily_orders": _r(orders / days, 1) if days else 0,
        "date_from": min((r["date"] for r in rows), default=None),
        "date_to": max((r["date"] for r in rows), default=None),
    }


def rush_hour(snap, store=None, start=None, end=None):
    """Rata-rata pesanan per jam (per hari buka) dikelompokkan per shift, jam puncak tiap shift, heatmap."""
    rows = list(_filter(snap["hourly"], store, start, end))
    active = defaultdict(set)                       # store -> tanggal buka
    tot = defaultdict(lambda: [0, 0.0])             # (store, hour) -> [orders, revenue]
    for r in rows:
        active[r["store"]].add(r["date"])
        t = tot[(r["store"], r["hour"])]
        t[0] += r["orders"]
        t[1] += r["revenue"]

    by_hour, peaks = [], []
    for s in sorted(active):
        n = len(active[s])
        for sh in SHIFT_NAMES:
            best = None
            for i, h in enumerate(shift_hours(sh)):
                o, rev = tot.get((s, h), (0, 0.0))
                rec = {"store": s, "shift": sh, "hour": h, "hour_label": _hour_label(h), "order_in_shift": i,
                       "avg_orders": _r(o / n), "avg_revenue": _r(rev / n), "total_orders": o}
                by_hour.append(rec)
                if best is None or rec["avg_orders"] > best["avg_orders"]:
                    best = rec
            shift_orders = sum(x["total_orders"] for x in by_hour if x["store"] == s and x["shift"] == sh)
            peaks.append({"store": s, "shift": sh, "peak_hour": best["hour"], "peak_label": best["hour_label"],
                          "avg_orders_at_peak": best["avg_orders"], "shift_avg_orders_per_day": _r(shift_orders / n, 1)})

    # Heatmap hari x jam: rata-rata pesanan per tanggal (gabungan cabang terpilih).
    dates_by_wd = defaultdict(set)
    cell = defaultdict(int)
    for r in rows:
        wd = _weekday(r["date"])
        dates_by_wd[wd].add(r["date"])
        cell[(wd, r["hour"])] += r["orders"]
    heatmap = [{"day": DAYS_ID[wd], "day_index": wd, "hour": h, "shift": shift_of(h),
                "avg_orders": _r(cell.get((wd, h), 0) / len(dates_by_wd[wd]))}
               for wd in sorted(dates_by_wd) for h in range(24)]
    return {"by_hour": by_hour, "peaks": peaks, "heatmap": heatmap}


def daily_sales(snap, store=None, start=None, end=None, period="day"):
    """Omzet & jumlah pesanan per hari (atau per minggu, mulai Senin) per cabang."""
    agg = defaultdict(lambda: [0.0, 0])
    for r in _filter(snap["hourly"], store, start, end):
        d = r["date"]
        if period == "week":
            dd = date.fromisoformat(d)
            d = (dd - timedelta(days=dd.weekday())).isoformat()
        a = agg[(d, r["store"])]
        a[0] += r["revenue"]
        a[1] += r["orders"]
    return [{"date": d, "store": s, "revenue": _r(v[0]), "orders": v[1]} for (d, s), v in sorted(agg.items())]


def stores(snap, store=None, start=None, end=None):
    """Perbandingan cabang + hari paling ramai."""
    rows = list(_filter(snap["hourly"], store, start, end))
    per = defaultdict(lambda: {"revenue": 0.0, "orders": 0, "dates": set()})
    wd = defaultdict(lambda: [0.0, 0, set()])
    for r in rows:
        p = per[r["store"]]
        p["revenue"] += r["revenue"]
        p["orders"] += r["orders"]
        p["dates"].add(r["date"])
        w = wd[(r["store"], _weekday(r["date"]))]
        w[0] += r["revenue"]
        w[1] += r["orders"]
        w[2].add(r["date"])
    by_weekday = [{"store": s, "day": DAYS_ID[d], "day_index": d, "avg_orders": _r(v[1] / len(v[2]), 1),
                   "avg_revenue": _r(v[0] / len(v[2]))} for (s, d), v in sorted(wd.items())]
    summary = []
    for s, p in sorted(per.items(), key=lambda x: -x[1]["revenue"]):
        n = len(p["dates"])
        days = [x for x in by_weekday if x["store"] == s]
        busiest = max(days, key=lambda x: x["avg_orders"]) if days else None
        summary.append({"store": s, "revenue": _r(p["revenue"]), "orders": p["orders"], "active_days": n,
                        "avg_order_value": _r(p["revenue"] / p["orders"]) if p["orders"] else 0,
                        "avg_daily_revenue": _r(p["revenue"] / n) if n else 0,
                        "avg_daily_orders": _r(p["orders"] / n, 1) if n else 0,
                        "busiest_day": busiest["day"] if busiest else None})
    return {"summary": summary, "by_weekday": by_weekday}


def top_menu(snap, store=None, start=None, end=None, limit=10):
    """Menu terlaris & paling jarang laku (berdasarkan jumlah porsi terjual)."""
    agg = defaultdict(lambda: {"qty": 0.0, "revenue": 0.0, "orders": 0, "category": None})
    for r in _filter(snap["menu"], store, start, end):
        a = agg[r["item"]]
        a["qty"] += r["qty"]
        a["revenue"] += r["revenue"]
        a["orders"] += r["orders"]
        a["category"] = a["category"] or r["category"]
    items = [{"item": k, "category": v["category"], "qty": _r(v["qty"]), "revenue": _r(v["revenue"]),
              "orders": v["orders"]} for k, v in agg.items() if v["qty"] > 0]
    total = sum(i["revenue"] for i in items) or 1
    for i in items:
        i["revenue_share_pct"] = _r(i["revenue"] / total * 100)
    items.sort(key=lambda x: (-x["qty"], -x["revenue"]))
    least = sorted(items, key=lambda x: (x["qty"], x["revenue"]))[:limit]
    return {"total_menu_sold": len(items), "top": items[:limit], "least": least}


def menu_pairs(snap, store=None, limit=10):
    """Pasangan menu yang sering dibeli bersamaan (seluruh periode)."""
    rows = sorted(_filter(snap["pairs"], store), key=lambda x: -x["orders_together"])
    return rows[:limit]


def payments(snap, store=None, start=None, end=None):
    agg = defaultdict(lambda: [0, 0.0])
    for r in _filter(snap["payments"], store, start, end):
        agg[r["payment"]][0] += r["orders"]
        agg[r["payment"]][1] += r["revenue"]
    total = sum(v[0] for v in agg.values()) or 1
    return sorted(({"payment_type": k, "orders": v[0], "revenue": _r(v[1]), "pct_orders": _r(v[0] / total * 100, 1)}
                   for k, v in agg.items()), key=lambda x: -x["orders"])
