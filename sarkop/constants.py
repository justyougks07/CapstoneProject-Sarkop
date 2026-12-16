"""Konstanta bisnis murni (tanpa dependensi) — dipakai dashboard maupun API."""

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
