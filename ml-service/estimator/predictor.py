"""Logika prediksi untuk serving (dipakai FastAPI). Tidak bergantung pada CSV mentah."""
from __future__ import annotations

import json
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

import joblib
import pandas as pd

from .baseline import MacroComboMedian
from .data_prep import macro_slug, normalize_name
from .features import feature_columns

log = logging.getLogger(__name__)


class ServiceUnavailable(RuntimeError):
    """Model DAN fallback tidak tersedia."""


@dataclass
class PredictionResult:
    estimate_minutes: int
    range_min: int
    range_max: int
    method: str
    model_version: str
    is_synthetic: bool
    warnings: list[str] = field(default_factory=list)


class Predictor:
    def __init__(self, models_dir: str | Path):
        self.models_dir = Path(models_dir)
        self.model = None
        self.baseline: MacroComboMedian | None = None
        self.metadata: dict = {}
        self.mapping: dict = {}
        self.load_errors: list[str] = []
        self._load()

    # ------------------------------------------------------------ loading
    def _load(self) -> None:
        try:
            self.metadata = json.loads((self.models_dir / "metadata.json").read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            self.load_errors.append(f"metadata: {type(e).__name__}")
        try:
            self.mapping = json.loads((self.models_dir / "menu_mapping.json").read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            self.load_errors.append(f"menu_mapping: {type(e).__name__}")
        try:
            self.baseline = MacroComboMedian.load(self.models_dir / "baseline.json")
        except Exception as e:  # noqa: BLE001
            self.load_errors.append(f"baseline: {type(e).__name__}")
        try:
            if not self.metadata:
                raise FileNotFoundError("metadata.json tidak ada")
            self.model = joblib.load(self.models_dir / "model.joblib")
        except Exception as e:  # noqa: BLE001
            self.model = None
            self.load_errors.append(f"model: {type(e).__name__}")
        if self.load_errors:
            log.warning("Sebagian artefak gagal dimuat: %s", self.load_errors)

    @property
    def status(self) -> str:
        if self.model is not None:
            return "ok"
        return "degraded" if self.baseline is not None else "unavailable"

    @property
    def macro_order(self) -> list[str]:
        if self.metadata.get("macro_categories"):
            return self.metadata["macro_categories"]
        if self.baseline is not None:
            return self.baseline.macro_order
        return ["Minuman", "Makanan Berat (Nasi)", "Makanan Berat (Mie)", "Snack & Roti Bakar",
                "Topping & Tambahan", "Lainnya"]

    @property
    def model_version(self) -> str:
        return self.metadata.get("model_version", "unknown")

    @property
    def is_synthetic(self) -> bool:
        # bila metadata hilang, anggap sintetis (lebih aman / tidak overclaim)
        return bool(self.metadata.get("is_synthetic", True))

    # ------------------------------------------------------------ helper (dipakai fitur dan konteks pesan)
    def macro_of(self, item_name: str) -> str | None:
        """macro_category item, atau None bila item tidak ada di menu."""
        macro = self.mapping.get(normalize_name(item_name))
        return macro if macro in self.macro_order else None

    def local_time(self, store_id: str, ordered_at: datetime) -> datetime:
        if ordered_at.tzinfo is None:
            raise ValueError("ordered_at wajib memiliki zona waktu")
        offsets = self.metadata.get("store_offsets_hours", {})
        off = int(offsets.get(store_id, self.metadata.get("default_offset_hours", 8)))
        return ordered_at.astimezone(timezone.utc) + timedelta(hours=off)

    # ------------------------------------------------------------ features
    def build_features(self, store_id: str, ordered_at: datetime, items: list[tuple[str, float]],
                       queue_size: int | None) -> tuple[pd.DataFrame, list[str]]:
        warnings: list[str] = []
        md = self.metadata
        unknown_macro = md.get("unknown_macro", "Lainnya")
        macros = self.macro_order
        row = {macro_slug(m): 0.0 for m in macros}
        unknown_names = []
        for name, qty in items:
            macro = self.macro_of(name)
            if macro is None:
                unknown_names.append(name)
                macro = unknown_macro
            row[macro_slug(macro)] += float(qty)
        if unknown_names:
            warnings.append(
                f"Item tidak dikenal dimasukkan ke kategori '{unknown_macro}': " + ", ".join(sorted(set(unknown_names)))
            )
        row["n_lines"] = float(len(items))
        row["total_qty"] = float(sum(q for _, q in items))

        offsets = md.get("store_offsets_hours", {})
        if store_id not in offsets:
            off = int(md.get("default_offset_hours", 8))
            warnings.append(f"store_id tidak dikenal; jam lokal memakai UTC+{off}.")
        local = self.local_time(store_id, ordered_at)
        row["hour_local"] = float(local.hour)
        row["dow_local"] = float(local.weekday())
        row["is_busy_hour"] = float(local.hour in set(md.get("busy_hours_local", [])))

        ratio = float(md.get("queue_10_to_15_ratio", 0.7))
        if queue_size is None:
            q15 = md.get("queue_default_15m", {}).get(f"{store_id}|{local.hour}")
            q15 = float(q15) if q15 is not None else 0.0
            warnings.append("queue_size tidak dikirim; memakai rata-rata historis toko pada jam ini.")
        else:
            q15 = float(queue_size)
        row["queue_15m"] = q15
        row["queue_10m"] = float(round(q15 * ratio))

        cols = md.get("feature_columns") or feature_columns(macros)
        X = pd.DataFrame([row])[cols].astype(float)
        for c, v in (md.get("quantity_caps") or {}).items():
            if c in X:
                X[c] = X[c].clip(upper=v)
        return X, warnings

    # ------------------------------------------------------------ predict
    def predict(self, store_id: str, ordered_at: datetime, items: list[tuple[str, float]],
                queue_size: int | None = None) -> PredictionResult:
        X, warnings = self.build_features(store_id, ordered_at, items, queue_size)
        lo_b, hi_b = self.metadata.get("label_bounds", [2, 60])
        method = "model"
        est = None
        if self.model is not None:
            try:
                est = float(self.model.predict(X)[0])
                iv = self.metadata.get("interval", {})
                lo_r, hi_r = float(iv.get("lower_residual", -2)), float(iv.get("upper_residual", 2))
            except Exception as e:  # noqa: BLE001
                log.warning("Prediksi model gagal (%s); memakai fallback.", type(e).__name__)
                est = None
        if est is None:
            if self.baseline is None:
                raise ServiceUnavailable("Model dan fallback tidak tersedia")
            method = "fallback"
            est = float(self.baseline.predict(X)[0])
            rq = self.baseline.residual_quantiles or {}
            lo_r, hi_r = float(rq.get("lower", -3)), float(rq.get("upper", 3))
            warnings.append("Model utama tidak tersedia; estimasi memakai median per macro_category.")

        est = min(max(est, lo_b), hi_b)
        e = int(round(est))
        rmin = max(int(lo_b), int(math.floor(est + lo_r)))
        rmax = min(int(hi_b), int(math.ceil(est + hi_r)))
        rmin, rmax = min(rmin, e), max(rmax, e)
        return PredictionResult(e, rmin, rmax, method, self.model_version, self.is_synthetic, warnings)
