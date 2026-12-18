"""Konstanta bisnis murni (tanpa dependensi) — dipakai dashboard maupun API."""

STORE_NAMES = {
    "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e": "Sarkop Tanjung Satu",
    "658fc576-2940-4bb4-9b79-a0c1519ff7a0": "Sarkop Jatinangor",
}
STORES = list(STORE_NAMES.values())
STORE_COLORS = {"Sarkop Tanjung Satu": "#2D5A44", "Sarkop Jatinangor": "#B85D3B"}
STORE_COLORS_DARK = {"Sarkop Tanjung Satu": "#529E78", "Sarkop Jatinangor": "#D47A55"}

DAYS_ID = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"]

# 5 shift operasional (8 jam, saling beririsan pada jam sibuk).
SHIFTS = [
    {"name": "Shift 1", "start": 6, "end": 14, "label": "Shift 1 (06:00–14:00)", "range": "06:00–14:00"},
    {"name": "Shift 2", "start": 8, "end": 16, "label": "Shift 2 (08:00–16:00)", "range": "08:00–16:00"},
    {"name": "Shift 3", "start": 14, "end": 22, "label": "Shift 3 (14:00–22:00)", "range": "14:00–22:00"},
    {"name": "Shift 4", "start": 18, "end": 2, "label": "Shift 4 (18:00–02:00)", "range": "18:00–02:00"},
    {"name": "Shift 5", "start": 22, "end": 6, "label": "Shift 5 (22:00–06:00)", "range": "22:00–06:00"},
]
SHIFT_NAMES = [s["name"] for s in SHIFTS]
SHIFT_COLORS = {
    "Shift 1": "#9A7B38",
    "Shift 2": "#2D5A44",
    "Shift 3": "#2E6472",
    "Shift 4": "#B85D3B",
    "Shift 5": "#525B66",
}
SHIFT_COLORS_DARK = {
    "Shift 1": "#C8A45D",
    "Shift 2": "#529E78",
    "Shift 3": "#5B9AA9",
    "Shift 4": "#D47A55",
    "Shift 5": "#8A94A0",
}
HOUR_CYCLE = [(6 + i) % 24 for i in range(24)]


def _in_shift(hour: int, s: dict) -> bool:
    h = hour % 24
    if s["start"] < s["end"]:
        return s["start"] <= h < s["end"]
    return h >= s["start"] or h < s["end"]


def shifts_of(hour: int) -> list[str]:
    """Semua nama shift yang jam kerjanya mencakup `hour`."""
    return [s["name"] for s in SHIFTS if _in_shift(hour, s)]


def shift_of(hour: int) -> str:
    """Shift pertama yang mencakup `hour` (kompatibilitas tabel item/transaksi)."""
    hits = shifts_of(hour)
    return hits[0] if hits else SHIFTS[-1]["name"]


def shift_hours(name: str) -> list[int]:
    """Urutan jam dalam satu shift (mis. Malam: 22, 23, 0 … 5)."""
    s = next(x for x in SHIFTS if x["name"] == name)
    n = (s["end"] - s["start"]) % 24
    return [(s["start"] + i) % 24 for i in range(n)]
