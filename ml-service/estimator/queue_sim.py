"""Simulasi antrean dapur: FIFO dengan `kitchen_slots` pesanan yang dimasak bersamaan.

Dipakai di tiga tempat, dengan fungsi yang sama:
- rekonstruksi antrean historis untuk melatih model (simulate_history),
- label SINTETIS untuk model antrean (dapur "sebenarnya" dengan waktu masak yang bervariasi),
- estimasi saat serving dari daftar pesanan aktif (schedule_from_now).

Satuan waktu: menit (float). Tidak ada informasi masa depan: snapshot sebuah bill hanya memakai
bill yang masuk SEBELUM bill itu, dan hanya keadaannya pada saat bill itu masuk.
"""
from __future__ import annotations

import heapq
from dataclasses import dataclass

import numpy as np
import pandas as pd

QUEUE_FEATURES = ["own_workload_minutes", "queue_workload_minutes", "queue_items_ahead", "queue_bills_ahead",
                  "wait_minutes"]


@dataclass(frozen=True)
class Entry:
    """Satu pesanan aktif. cooking: `minutes` = sisa waktu masak; waiting: waktu masak penuh."""
    cooking: bool
    minutes: float


@dataclass(frozen=True)
class Schedule:
    start: float      # menit; untuk pesanan yang sedang dimasak = now
    end: float        # selesai dimasak (belum termasuk handover)


def schedule_from_now(entries: list[Entry], now: float, slots: int) -> tuple[list[Schedule], bool]:
    """Jadwal pesanan aktif mulai `now`, urutan `entries` = urutan FIFO.

    Pesanan yang sedang dimasak menempati slot sampai sisanya habis. Pesanan menunggu masuk ke
    slot yang paling cepat kosong, sesuai urutan. Kembalikan (jadwal, kelebihan_slot): yang kedua
    True bila pesanan yang sedang dimasak lebih banyak dari slot.
    """
    if slots < 1:
        raise ValueError("kitchen_slots minimal 1")
    cooking_ends = sorted(now + max(0.0, e.minutes) for e in entries if e.cooking)
    overflow = len(cooking_ends) > slots
    # Bila dimasak lebih banyak dari slot, slot baru terbuka saat jumlah yang dimasak turun di bawah `slots`.
    free = cooking_ends[len(cooking_ends) - slots:] if overflow else cooking_ends + [now] * (slots - len(cooking_ends))
    heapq.heapify(free)
    out = []
    for e in entries:
        if e.cooking:
            out.append(Schedule(now, now + max(0.0, e.minutes)))
        else:
            start = max(now, heapq.heappop(free))
            heapq.heappush(free, start + e.minutes)
            out.append(Schedule(start, start + e.minutes))
    return out, overflow


def snapshot(ahead: list[tuple[Entry, float]], own: Entry, now: float, slots: int) -> dict[str, float]:
    """Fitur beban antrean untuk satu pesanan pada waktu `now`.

    ahead: pesanan di depannya (urutan FIFO) sebagai (Entry, jumlah porsi).
    """
    plan, _ = schedule_from_now([e for e, _ in ahead] + [own], now, slots)
    mine = plan[-1]
    return {
        "own_workload_minutes": own.minutes,
        "queue_workload_minutes": float(sum(e.minutes for e, _ in ahead)),
        "queue_items_ahead": float(sum(q for _, q in ahead)),
        "queue_bills_ahead": float(len(ahead)),
        "wait_minutes": 0.0 if own.cooking else mine.start - now,
        "sim_end_minutes": mine.end - now,
    }


def fifo_true_run(arrival: np.ndarray, service: np.ndarray, slots: int) -> tuple[np.ndarray, np.ndarray]:
    """Dapur FIFO: (mulai, selesai) tiap bill. arrival harus sudah terurut."""
    free = [-np.inf] * slots
    start = np.empty(len(arrival))
    end = np.empty(len(arrival))
    for i, (t, s) in enumerate(zip(arrival, service)):
        st = max(t, heapq.heappop(free))
        start[i], end[i] = st, st + s
        heapq.heappush(free, end[i])
    return start, end


def simulate_history(bills: pd.DataFrame, slots: int, actual_service: np.ndarray | None = None) -> pd.DataFrame:
    """Rekonstruksi antrean untuk tiap bill historis, per store.

    bills: kolom store_id, ordered_at (UTC), own_workload_minutes (waktu masak menurut profil) dan total_qty,
    sudah terurut FIFO (ordered_at, lalu transaction_code). actual_service: waktu masak "sebenarnya" per bill
    untuk dapur yang disimulasikan (label sintetis); bila None sama dengan profil.

    Snapshot saat bill i masuk dibuat seperti yang dilihat sistem saat serving: pesanan sebelum i yang belum
    selesai (menurut dapur yang disimulasikan), statusnya (dimasak / menunggu), dan sisa kerjanya menurut
    PROFIL (sistem tidak tahu waktu masak sebenarnya).
    """
    expected = bills["own_workload_minutes"].to_numpy(dtype=float)
    actual = expected if actual_service is None else np.asarray(actual_service, dtype=float)
    qty = bills["total_qty"].to_numpy(dtype=float)
    epoch = pd.Timestamp("1970-01-01", tz="UTC")
    minutes = ((bills["ordered_at"] - epoch) / pd.Timedelta(minutes=1)).to_numpy(dtype=float)
    out = {c: np.zeros(len(bills)) for c in QUEUE_FEATURES + ["sim_end_minutes", "true_start", "true_end"]}
    for _, idx in bills.groupby("store_id", sort=False).indices.items():
        idx = np.asarray(idx)
        if np.any(np.diff(minutes[idx]) < 0):
            raise ValueError("bills harus terurut menurut ordered_at per store")
        t = minutes[idx]
        start, end = fifo_true_run(t, actual[idx], slots)
        out["true_start"][idx], out["true_end"][idx] = start, end
        active: list[int] = []  # posisi (dalam idx) pesanan yang belum selesai, urutan FIFO
        for k in range(len(idx)):
            now = t[k]
            active = [j for j in active if end[j] > now]
            ahead = [(Entry(True, max(0.0, start[j] + expected[idx[j]] - now)) if start[j] <= now
                      else Entry(False, expected[idx[j]]), qty[idx[j]]) for j in active]
            snap = snapshot(ahead, Entry(False, expected[idx[k]]), now, slots)
            for c, v in snap.items():
                out[c][idx[k]] = v
            active.append(k)
    out["true_start"] -= minutes
    out["true_end"] -= minutes
    df = pd.DataFrame(out, index=bills.index)
    return df.rename(columns={"true_start": "true_wait_minutes", "true_end": "true_cook_end_minutes"})


def queue_labels(bills: pd.DataFrame, cfg: dict) -> tuple[pd.DataFrame, np.ndarray]:
    """Label SINTETIS: durasi = tunggu + masak sebenarnya + handover + noise, dibatasi [min, max].

    Waktu masak sebenarnya = profil x faktor lognormal (rata-rata 1). Kembalikan (fitur+label, actual_service).
    """
    q = cfg["queue_label"]
    rng = np.random.default_rng(int(q["random_seed"]))
    sigma = float(q["service_time_sigma"])
    expected = bills["own_workload_minutes"].to_numpy(dtype=float)
    actual = expected * rng.lognormal(-sigma ** 2 / 2, sigma, size=len(bills))
    sim = simulate_history(bills, int(cfg["kitchen"]["kitchen_slots"]), actual)
    noise = rng.normal(0.0, float(q["noise_std_minutes"]), size=len(bills))
    dur = sim["true_cook_end_minutes"].to_numpy() + float(cfg["kitchen"]["handover_minutes"]) + noise
    lo, hi = float(cfg["label"]["min_minutes"]), float(cfg["label"]["max_minutes"])
    sim["duration_minutes"] = np.clip(dur, lo, hi)
    sim["is_synthetic"] = True
    return sim, actual
