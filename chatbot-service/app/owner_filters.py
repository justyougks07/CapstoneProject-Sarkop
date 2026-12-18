"""Membaca cabang dan periode dari pertanyaan owner, tanpa LLM supaya hasilnya selalu sama dan bisa diuji."""
from __future__ import annotations

import re
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta

from chatbot_ml.text_models import normalize_text

MONTHS = ("januari februari maret april mei juni juli agustus september oktober november desember").split()
DAY = timedelta(days=1)


def tanggal(d: date | str) -> str:
    d = date.fromisoformat(d) if isinstance(d, str) else d
    return f"{d.day} {MONTHS[d.month - 1].capitalize()} {d.year}"


def rentang(start: date | str, end: date | str) -> str:
    return tanggal(start) if str(start) == str(end) else f"{tanggal(start)} sampai {tanggal(end)}"


@dataclass(frozen=True)
class Period:
    start: date
    end: date
    unit: str  # "day" | "week" | "month" | "range": menentukan periode pembandingnya

    def previous(self) -> "Period":
        if self.unit == "month":
            last = self.start - DAY
            first = last.replace(day=1)
            full = self.end.day == monthrange(self.end.year, self.end.month)[1]
            return Period(first, last if full else first.replace(day=min(self.end.day, last.day)), "month")
        shift = timedelta(days=7) if self.unit == "week" else self.end - self.start + DAY
        return Period(self.start - shift, self.end - shift, self.unit)


def month_period(year: int, month: int, today: date) -> Period:
    first = date(year, month, 1)
    last = first.replace(day=monthrange(year, month)[1])
    return Period(first, min(last, today) if first <= today else last, "month")


def parse_period(text: str, today: date) -> Period | None:
    """None bila pertanyaan tidak menyebut periode."""
    t = normalize_text(text)
    m = re.search(r"\b(\d{1,3}) hari (terakhir|belakangan|ke belakang)\b", t)
    if m and int(m[1]) > 0:
        return Period(today - timedelta(days=int(m[1]) - 1), today, "range")
    monday = today - timedelta(days=today.weekday())
    m = re.search(rf"\b(?:(\d{{1,2}}) )?({'|'.join(MONTHS)})(?: (20\d\d))?\b", t)
    if m:
        month = MONTHS.index(m[2]) + 1
        year = int(m[3]) if m[3] else today.year - (month > today.month)  # tanpa tahun: yang terakhir sudah lewat
        if m[1]:
            try:
                d = date(year, month, int(m[1]))
            except ValueError:
                return None
            return Period(d, d, "day")
        return month_period(year, month, today)
    last_month_day = today.replace(day=1) - DAY
    # Periode yang disebut lebih dulu adalah subjeknya: "minggu ini dibanding minggu lalu" -> minggu ini.
    rules = [
        (r"hari ini", lambda: Period(today, today, "day")),
        (r"kemarin|kemaren", lambda: Period(today - DAY, today - DAY, "day")),
        (r"(se)?minggu terakhir", lambda: Period(today - 6 * DAY, today, "range")),
        (r"minggu ini", lambda: Period(monday, today, "week")),
        (r"(minggu|pekan) (lalu|kemarin|kemaren)", lambda: Period(monday - 7 * DAY, monday - DAY, "week")),
        (r"(se)?bulan terakhir", lambda: Period(today - 29 * DAY, today, "range")),
        (r"bulan ini", lambda: month_period(today.year, today.month, today)),
        (r"bulan (lalu|kemarin|kemaren)", lambda: month_period(last_month_day.year, last_month_day.month, today)),
    ]
    found = [(m.start(), -len(m[0]), make) for pattern, make in rules if (m := re.search(rf"\b(?:{pattern})\b", t))]
    return min(found, key=lambda f: f[:2])[2]() if found else None


def parse_store(text: str, stores: list[str]) -> str | None:
    """None berarti semua cabang, termasuk bila dua cabang disebut sekaligus."""
    t = f" {normalize_text(text)} "
    hits = []
    for s in stores:
        name = re.sub(r"^sarkop ", "", normalize_text(s))
        if f" {name} " in t or f" {name.split()[0]} " in t:
            hits.append(s)
    return hits[0] if len(hits) == 1 else None
