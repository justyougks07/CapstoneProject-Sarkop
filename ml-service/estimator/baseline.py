"""Baseline & fallback: median durasi per kombinasi macro_category dalam bill."""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from .data_prep import macro_slug


def combo_key(row_qty: dict, macro_order) -> str:
    present = [m for m in macro_order if row_qty.get(macro_slug(m), 0) > 0]
    return "|".join(present) if present else "(kosong)"


class MacroComboMedian:
    def __init__(self, macro_order, min_count: int = 5):
        self.macro_order = list(macro_order)
        self.min_count = min_count
        self.combo_median: dict[str, float] = {}
        self.single_median: dict[str, float] = {}
        self.global_median: float = float("nan")
        self.residual_quantiles: dict[str, float] = {}

    def _keys(self, X: pd.DataFrame) -> list[str]:
        cols = [macro_slug(m) for m in self.macro_order]
        arr = X[cols].to_numpy() > 0
        return ["|".join(m for m, p in zip(self.macro_order, r) if p) or "(kosong)" for r in arr]

    def fit(self, X: pd.DataFrame, y) -> "MacroComboMedian":
        y = pd.Series(np.asarray(y, dtype=float), index=X.index)
        keys = pd.Series(self._keys(X), index=X.index)
        g = y.groupby(keys)
        med, cnt = g.median(), g.size()
        self.combo_median = {k: float(v) for k, v in med[cnt >= self.min_count].items()}
        for m in self.macro_order:  # cadangan: median bill yang memuat macro m
            mask = X[macro_slug(m)] > 0
            if mask.sum() >= self.min_count:
                self.single_median[m] = float(y[mask].median())
        self.global_median = float(y.median())
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        out = []
        cols = [macro_slug(m) for m in self.macro_order]
        for key, row in zip(self._keys(X), X[cols].to_numpy()):
            if key in self.combo_median:
                out.append(self.combo_median[key])
                continue
            cands = [self.single_median[m] for m, q in zip(self.macro_order, row) if q > 0 and m in self.single_median]
            out.append(max(cands) if cands else self.global_median)
        return np.asarray(out, dtype=float)

    def to_dict(self) -> dict:
        return {
            "type": "macro_combo_median",
            "macro_order": self.macro_order,
            "min_count": self.min_count,
            "combo_median": self.combo_median,
            "single_median": self.single_median,
            "global_median": self.global_median,
            "residual_quantiles": self.residual_quantiles,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "MacroComboMedian":
        obj = cls(d["macro_order"], d.get("min_count", 5))
        obj.combo_median = d["combo_median"]
        obj.single_median = d["single_median"]
        obj.global_median = d["global_median"]
        obj.residual_quantiles = d.get("residual_quantiles", {})
        return obj

    def save(self, path) -> None:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self.to_dict(), f, indent=2, ensure_ascii=False)

    @classmethod
    def load(cls, path) -> "MacroComboMedian":
        with open(path, encoding="utf-8") as f:
            return cls.from_dict(json.load(f))
