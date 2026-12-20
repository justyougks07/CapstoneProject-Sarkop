"""Serving estimasi berbasis antrean (POST /predict-queue). Tidak bergantung pada CSV mentah."""
from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

from .data_prep import macro_slug, normalize_name
from .menu_profile import MenuTimeProfile
from .predictor import ServiceUnavailable
from .queue_sim import Entry, fifo_true_run, schedule_from_now, snapshot

log = logging.getLogger(__name__)
QUEUE_DIR = "queue"


@dataclass
class QueueOrderIn:
    order_id: str
    ordered_at: datetime
    items: list[tuple[str, float]]
    status: str | None = None          # "waiting" | "cooking" | "hold" | None
    started_at: datetime | None = None


@dataclass
class BatchRules:
    """Aturan penggabungan pesanan bermenu sama, dikirim FS per request (tidak ada nilai bawaan).

    Nilai None berarti aturan itu dilewati (tidak membatasi), bukan diganti nilai tebakan.
    items: menu yang dicentang boleh digabung -> porsi maksimal sekali masak (None = tanpa batas).
    join_window_minutes: pesanan masih boleh ikut wajan yang sudah mulai dimasak sampai X menit setelah
        mulai (None = dilewati: hanya bergabung dengan pesanan yang belum mulai dimasak).
    max_overtake_orders: batas antrean, berapa pesanan menunggu yang boleh disalip (None = tanpa batas).
    allow_overtake: izin penyalipan. False = hanya boleh bergabung tanpa menyalip siapa pun (None = dilewati).
    """
    items: dict[str, int | None]
    join_window_minutes: float | None = None
    max_overtake_orders: int | None = None
    allow_overtake: bool | None = None
    notes: list[str] = field(default_factory=list)

    def __post_init__(self):
        self.items = {normalize_name(k): v for k, v in self.items.items()}

    @classmethod
    def from_entries(cls, entries, join_window_minutes=None, max_overtake_orders=None, allow_overtake=None):
        """entries: (item_name, checked, max_portions). Nama null, tidak dicentang (false/null), atau hanya tanda
        baca dilewati. Menu ganda tidak membuat error: digabung dan batas porsi terkecil yang dipakai."""
        items: dict[str, int | None] = {}
        dup: set[str] = set()
        for name, checked, cap in entries or []:
            key = normalize_name(name) if name is not None and checked is True else ""
            if not key:
                continue
            if key in items:
                dup.add(name)
                old = items[key]
                items[key] = cap if old is None else (old if cap is None else min(old, cap))
            else:
                items[key] = cap
        notes = ["Menu ganda di batching.items digabung (batas porsi terkecil dipakai): " + ", ".join(sorted(dup))] \
            if dup else []
        return cls(items, join_window_minutes, max_overtake_orders, allow_overtake, notes)


@dataclass
class _Job:
    """Satu pekerjaan dapur: satu bill, atau beberapa bill yang digabung (dimasak sekaligus)."""
    members: list[int]
    cooking: bool
    start: float | None                 # menit relatif ke now; hanya untuk cooking
    items: list[tuple[str, float]]


@dataclass
class QueueEstimate:
    order_id: str
    position_in_queue: int
    queue_status: str
    estimate_minutes: int
    range_min: int
    range_max: int
    estimated_ready_at: datetime
    batched_with: list[str] = field(default_factory=list)
    status_source: str = "input"        # "input" (dari FS) atau "antrean" (status kosong: dari urutan FIFO)


@dataclass
class QueueResult:
    method: str
    model_version: str
    is_synthetic: bool
    kitchen_slots: int
    estimates: list[QueueEstimate]
    warnings: list[str] = field(default_factory=list)
    held_order_ids: list[str] = field(default_factory=list)


class QueuePredictor:
    def __init__(self, models_dir: str | Path):
        self.dir = Path(models_dir) / QUEUE_DIR
        self.metadata: dict = {}
        self.profile: MenuTimeProfile | None = None
        self.model = None
        self.load_errors: list[str] = []
        for name, loader in (("metadata", lambda: json.loads((self.dir / "metadata.json").read_text(encoding="utf-8"))),
                             ("profile", lambda: MenuTimeProfile.load(self.dir / "menu_time_profile.json")),
                             ("model", lambda: joblib.load(self.dir / "model.joblib"))):
            try:
                value = loader()
            except Exception as e:  # noqa: BLE001
                self.load_errors.append(f"{name}: {type(e).__name__}")
                continue
            setattr(self, name, value)
        if self.load_errors:
            log.warning("Sebagian artefak antrean gagal dimuat: %s", self.load_errors)

    @property
    def status(self) -> str:
        if not self.metadata or self.profile is None:
            return "unavailable"
        if self.metadata.get("method") == "model" and self.model is None:
            return "degraded"  # model terpilih tidak bisa dimuat: memakai simulasi
        return "ok"

    @property
    def model_version(self) -> str:
        return self.metadata.get("model_version", "unknown")

    @property
    def is_synthetic(self) -> bool:
        return bool(self.metadata.get("is_synthetic", True))

    @property
    def kitchen_slots(self) -> int:
        return int(self.metadata.get("kitchen", {}).get("kitchen_slots", 5))

    # ------------------------------------------------------------ estimasi
    def estimate(self, store_id: str, now: datetime, orders: list[QueueOrderIn],
                 target_order_id: str | None = None, batching: BatchRules | None = None) -> QueueResult:
        if self.status == "unavailable":
            raise ServiceUnavailable("Artefak model antrean tidak tersedia")
        md, profile, slots = self.metadata, self.profile, self.kitchen_slots
        handover = float(md.get("kitchen", {}).get("handover_minutes", 2))
        warnings: list[str] = []
        # Pesanan hold dikirim FS setiap request, tidak disimpan di model, dan tidak ikut antrean dapur.
        held = [o.order_id for o in orders if o.status == "hold"]
        orders = [o for o in orders if o.status != "hold"]
        if held:
            warnings.append(f"{len(held)} pesanan hold tidak dihitung di antrean: " + ", ".join(held))
        if target_order_id is not None and target_order_id in held:
            warnings.append(f"Pesanan {target_order_id} sedang hold; tidak ada estimasi sampai hold dilepas.")
            return QueueResult("none", self.model_version, self.is_synthetic, slots, [], warnings, held)
        if not orders:
            return QueueResult("none", self.model_version, self.is_synthetic, slots, [], warnings, held)
        if batching is not None:
            warnings += batching.notes
            if not batching.items:
                warnings.append("Tidak ada menu yang dicentang di batching; penggabungan tidak dipakai.")
                batching = None
        orders = sorted(orders, key=lambda o: o.ordered_at)  # FIFO; urutan kiriman dipakai bila waktunya sama
        if target_order_id is not None and batching is None:  # pesanan di belakang target tidak memengaruhi target
            orders = orders[:[o.order_id for o in orders].index(target_order_id) + 1]
        # Dengan penggabungan, pesanan di belakang target bisa ikut wajan target, jadi semua pesanan dihitung.

        rel = [(o.ordered_at - now).total_seconds() / 60 for o in orders]
        svc, unknown = [], set()
        for o in orders:
            minutes, unk = profile.bill_workload(o.items)
            svc.append(minutes)
            unknown.update(unk)
        if unknown:
            warnings.append(f"Item tidak dikenal dimasukkan ke kategori '{profile.unknown_macro}': "
                            + ", ".join(sorted(unknown)))

        natural, _ = fifo_true_run(np.array(rel), np.array(svc), slots)  # perkiraan bila status tidak dikirim
        cook, starts, guessed = [], [], False
        someone_waiting = False  # FIFO: setelah ada yang menunggu, pesanan di belakangnya belum mulai dimasak
        occupied = sum(o.status == "cooking" for o in orders)  # slot yang pasti terpakai menurut FS
        for o, n_start, t in zip(orders, natural, rel):
            if o.status == "waiting":
                cooking, started = False, None
            elif o.status == "cooking":
                cooking = True
                if o.started_at is not None:
                    started = (o.started_at - now).total_seconds() / 60
                else:
                    started, guessed = min(max(n_start, t), 0.0), True
            else:
                guessed = True
                cooking = n_start < 0 and not someone_waiting and occupied < slots
                started = n_start
                occupied += cooking
            someone_waiting = someone_waiting or not cooking
            cook.append(cooking)
            starts.append(started if cooking else None)
        if guessed:
            warnings.append("Sebagian status atau started_at tidak dikirim; diperkirakan dari simulasi antrean.")

        # Pekerjaan dapur. Tanpa aturan penggabungan: satu pesanan = satu pekerjaan (perilaku v0.3.0).
        jobs: list[_Job] = []
        jobs_of: list[list[int]] = []
        for k, o in enumerate(orders):
            plan = None if batching is None or cook[k] else self._find_batch(o, jobs, batching, slots)
            if plan is None:
                jobs.append(_Job([k], cook[k], starts[k], list(o.items)))
                jobs_of.append([len(jobs) - 1])
                continue
            # Hanya menu dicentang yang sama ikut wajan pesanan di depan; menu lain tetap di posisi antreannya.
            j, shared, rest = plan
            jobs[j].members.append(k)
            jobs[j].items += shared
            mine = [j]
            if rest:
                jobs.append(_Job([k], False, None, rest))
                mine.append(len(jobs) - 1)
            jobs_of.append(mine)
        if batching is not None:
            warnings += self._batch_warnings(batching, jobs, orders)

        entries = [self._job_entry(jb) for jb in jobs]
        jqty = [sum(q for _, q in jb.items) for jb in jobs]
        if sum(jb.cooking for jb in jobs) > slots:
            warnings.append(f"Pesanan yang sedang dimasak lebih banyak dari kitchen_slots ({slots}).")

        local, store_warn = self._local_time(store_id, now)
        warnings += store_warn
        snaps = [snapshot(list(zip(entries[:i], jqty[:i])), entries[i], 0.0, slots) for i in range(len(jobs))]
        X = self._features(jobs, snaps, local)

        method, lo_r, hi_r = "model", None, None
        remaining = None
        if self.model is not None and md.get("method") == "model":
            try:
                remaining = np.asarray(self.model.predict(X), dtype=float)
                iv = md.get("interval", {})
                lo_r, hi_r = float(iv.get("lower_residual", -2)), float(iv.get("upper_residual", 3))
            except Exception as e:  # noqa: BLE001
                log.warning("Prediksi model antrean gagal (%s); memakai simulasi.", type(e).__name__)
                remaining = None
        if remaining is None:
            method = "fallback" if md.get("method") == "model" else "simulation"
            if method == "fallback":
                warnings.append("Model antrean tidak tersedia; estimasi memakai simulasi antrean.")
            remaining = np.array([handover + sn["sim_end_minutes"] for sn in snaps])
            iv = md.get("simulation_interval", {})
            lo_r, hi_r = float(iv.get("lower_residual", -2)), float(iv.get("upper_residual", 3))

        lo_b = float(md.get("label_bounds", [2, 60])[0])
        out = []
        for k, (o, t) in enumerate(zip(orders, rel)):
            mine = jobs_of[k]
            rem = max(remaining[j] for j in mine)   # selesai saat bagian terakhirnya selesai
            cooking = any(jobs[j].cooking for j in mine)
            elapsed = max(0.0, -t)
            total = max(lo_b, elapsed + max(0.0, float(rem)))
            e = int(round(total))
            rmin = max(int(lo_b), int(math.floor(total + lo_r)), int(math.floor(elapsed)))
            rmax = int(math.ceil(total + hi_r))
            ready = o.ordered_at + timedelta(minutes=total)
            ready = (ready + timedelta(seconds=30)).replace(second=0, microsecond=0).astimezone(now.tzinfo)
            others = [orders[m].order_id for m in sorted({m for j in mine for m in jobs[j].members}) if m != k]
            source = "input" if o.status in ("waiting", "cooking") else "antrean"
            out.append(QueueEstimate(o.order_id, k + 1, "cooking" if cooking else "waiting", e,
                                     min(rmin, e), max(rmax, e), ready, others, source))
        if target_order_id is not None:
            out = [x for x in out if x.order_id == target_order_id]
        return QueueResult(method, self.model_version, self.is_synthetic, slots, out, warnings, held)

    # ------------------------------------------------------------ penggabungan
    def _job_entry(self, jb: _Job) -> Entry:
        w = self.profile.bill_workload(jb.items)[0]   # bill gabungan dihitung seperti satu bill
        return Entry(True, max(0.0, jb.start + w)) if jb.cooking else Entry(False, w)

    def _find_batch(self, o: QueueOrderIn, jobs: list[_Job], rules: BatchRules, slots: int):
        """(indeks pekerjaan, item yang ikut wajan, item sisa) untuk pesanan menunggu `o`, atau None.

        Yang ikut wajan hanya menu `o` yang DICENTANG dan juga ada di pekerjaan itu. Syarat lain: porsi tiap menu
        itu tidak melebihi max_portions; bila pekerjaan sudah dimasak, sekarang masih di dalam
        join_window_minutes sejak mulai; penyalipan diizinkan (allow_overtake) dan jumlah pesanan menunggu yang
        disalip tidak melebihi max_overtake_orders; dan `o` selesai LEBIH CEPAT daripada dimasak sendiri. Bila
        tidak ada yang memenuhi, `o` tetap di urutan antreannya (tidak menyalip).
        """
        profile = self.profile
        entries = [self._job_entry(jb) for jb in jobs]
        alone = schedule_from_now(entries + [Entry(False, profile.bill_workload(o.items)[0])], 0.0, slots)[0][-1].end
        window = rules.join_window_minutes or 0.0
        best, best_end = None, alone
        for j, jb in enumerate(jobs):
            have: dict[str, float] = {}
            for name, q in jb.items:
                have[normalize_name(name)] = have.get(normalize_name(name), 0.0) + q
            shared = [(n, q) for n, q in o.items if normalize_name(n) in rules.items and normalize_name(n) in have]
            if not shared:
                continue
            rest = [(n, q) for n, q in o.items if not (normalize_name(n) in rules.items and normalize_name(n) in have)]
            add: dict[str, float] = {}
            for n, q in shared:
                add[normalize_name(n)] = add.get(normalize_name(n), 0.0) + q
            if any(rules.items[n] is not None and have[n] + q > rules.items[n] for n, q in add.items()):
                continue
            if jb.cooking and jb.start + window < 0.0:
                continue
            overtaken = len({m for x in jobs[j + 1:] if not x.cooking for m in x.members} - set(jb.members))
            if overtaken and rules.allow_overtake is False:
                continue
            if rules.max_overtake_orders is not None and overtaken > rules.max_overtake_orders:
                continue
            cand = entries[:j] + [self._job_entry(_Job(jb.members, jb.cooking, jb.start, jb.items + shared))] \
                + entries[j + 1:]
            if rest:
                cand.append(Entry(False, profile.bill_workload(rest)[0]))
            sched = schedule_from_now(cand, 0.0, slots)[0]
            end = max(sched[j].end, sched[-1].end) if rest else sched[j].end
            if end < best_end - 1e-9:
                best, best_end = (j, shared, rest), end
        return best

    def _batch_warnings(self, rules: BatchRules, jobs: list[_Job], orders: list[QueueOrderIn]) -> list[str]:
        out = []
        unknown = sorted(n for n in rules.items if n not in self.profile.data["items"])
        if unknown:
            out.append("Menu untuk digabung tidak ada di daftar menu: " + ", ".join(unknown))
        merged = sum(len(jb.members) - 1 for jb in jobs)
        if merged:
            out.append(f"{merged} pesanan digabung dengan pesanan lain yang menunya sama. Aturan penggabungan "
                       "dari request; model belum dilatih dengan data penggabungan nyata.")
        return out

    def _local_time(self, store_id: str, now: datetime) -> tuple[datetime, list[str]]:
        offsets = self.metadata.get("store_offsets_hours", {})
        default = int(self.metadata.get("default_offset_hours", 8))
        warn = [] if store_id in offsets else [f"store_id tidak dikenal; jam lokal memakai UTC+{default}."]
        off = int(offsets.get(store_id, default))
        return now.astimezone(timezone.utc) + timedelta(hours=off), warn

    def _features(self, orders, snaps, local: datetime) -> pd.DataFrame:
        md, profile = self.metadata, self.profile
        macros = md.get("macro_categories", [])
        busy = set(md.get("busy_hours_local", []))
        rows = []
        for o, sn in zip(orders, snaps):
            row = {macro_slug(m): 0.0 for m in macros}
            for name, q in o.items:
                slug = macro_slug(profile.item_time(name)[2])
                row[slug] = row.get(slug, 0.0) + q
            row.update(n_lines=float(len(o.items)), total_qty=float(sum(q for _, q in o.items)),
                       hour_local=float(local.hour), dow_local=float(local.weekday()),
                       is_busy_hour=float(local.hour in busy), **sn)
            rows.append(row)
        X = pd.DataFrame(rows)
        cols = md.get("feature_columns") or list(X.columns)
        X = X.reindex(columns=cols, fill_value=0.0).astype(float)
        for c, v in (md.get("quantity_caps") or {}).items():
            if c in X:
                X[c] = X[c].clip(upper=v)
        return X
