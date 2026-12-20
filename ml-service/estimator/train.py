"""Pelatihan & perbandingan model.

    cd ml-service && python -m estimator.train
Langkah: preprocessing -> label (sesuai config) -> split kronologis ->
tuning di validasi -> pilih model terbaik (MAE validasi) -> test SEKALI ->
simpan model + metadata. Lalu model antrean (estimator.train_queue) untuk /predict-queue.
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from .baseline import MacroComboMedian
from .config import load_config, resolve
from .data_prep import KEY_BILL, assign_macro, build_bills, detect_store_offsets, load_items, load_menu_mapping
from .features import add_queue_features, compute_busy_hours, feature_columns, make_feature_frame, quantity_caps
from .labels import get_labels

MODEL_VERSION_PREFIX = "eta"


def metrics(y, p) -> dict:
    return {
        "mae": round(float(mean_absolute_error(y, p)), 4),
        "rmse": round(float(np.sqrt(mean_squared_error(y, p))), 4),
    }


def chronological_split(df: pd.DataFrame, train_frac: float, val_frac: float):
    df = df.sort_values("ordered_at").reset_index(drop=True)
    n = len(df)
    i1, i2 = int(n * train_frac), int(n * (train_frac + val_frac))
    return df.iloc[:i1].copy(), df.iloc[i1:i2].copy(), df.iloc[i2:].copy()


def ridge_pipeline(alpha: float, cols: list[str]) -> Pipeline:
    cat = ["hour_local", "dow_local"]
    num = [c for c in cols if c not in cat]
    pre = ColumnTransformer([
        ("cat", OneHotEncoder(handle_unknown="ignore"), cat),
        ("num", StandardScaler(), num),
    ])
    return Pipeline([("pre", pre), ("model", Ridge(alpha=alpha))])


def candidate_grid(cols, seed=42):
    for a in [0.1, 1.0, 10.0, 100.0]:
        yield "ridge", {"alpha": a}, ridge_pipeline(a, cols)
    for depth in [6, 12, None]:
        for leaf in [1, 10]:
            yield "random_forest", {"n_estimators": 150, "max_depth": depth, "min_samples_leaf": leaf}, \
                RandomForestRegressor(n_estimators=150, max_depth=depth, min_samples_leaf=leaf,
                                      n_jobs=-1, random_state=seed)
    for lr in [0.05, 0.1]:
        for depth in [3, 6]:
            yield "gradient_boosting", {"learning_rate": lr, "max_depth": depth, "max_iter": 300}, \
                HistGradientBoostingRegressor(learning_rate=lr, max_depth=depth, max_iter=300,
                                              random_state=seed)


def prepare_dataset(cfg: dict):
    macros, unknown, tz = cfg["macro_categories"], cfg["unknown_macro"], cfg["timezone"]
    mapping, _ = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), macros, unknown)
    items, _ = load_items(resolve(cfg["paths"]["items_csv"]))
    items, macro_rep = assign_macro(items, mapping, unknown)
    offsets, _ = detect_store_offsets(items, min_ratio=tz["min_match_ratio"], default=tz["default_offset_hours"])
    bills = build_bills(items, offsets, macros, tz["default_offset_hours"])
    bills = add_queue_features(bills, cfg["features"]["queue_windows_minutes"])

    verified = None
    if cfg["label"]["source"] == "kds_export":
        verified = pd.read_csv(resolve(cfg["label"]["kds_export_csv"]))
    labels = get_labels(bills, cfg, macros, items=items, verified=verified)
    data = bills.merge(labels, on=KEY_BILL, how="inner")
    return data, mapping, offsets, macro_rep


def run(cfg: dict | None = None) -> dict:
    cfg = cfg or load_config()
    macros = cfg["macro_categories"]
    windows = cfg["features"]["queue_windows_minutes"]
    data, mapping, offsets, macro_rep = prepare_dataset(cfg)
    is_synthetic = bool(data["is_synthetic"].all())

    tr, va, te = chronological_split(data, cfg["split"]["train_fraction"], cfg["split"]["validation_fraction"])
    busy = compute_busy_hours(tr, cfg["features"]["busy_hour_quantile"])
    cols = feature_columns(macros, windows)
    caps = quantity_caps(make_feature_frame(tr, macros, busy, None, windows), macros,
                         cfg["features"]["quantity_cap_quantile"])
    Xtr, Xva, Xte = (make_feature_frame(d, macros, busy, caps, windows) for d in (tr, va, te))
    ytr, yva, yte = (d["duration_minutes"].to_numpy() for d in (tr, va, te))

    results = []
    base = MacroComboMedian(macros).fit(Xtr, ytr)
    p = base.predict(Xva)
    results.append({"model": "baseline_median_macro_combo", "params": {"min_count": 5},
                    "fit_seconds": 0.0, **{f"val_{k}": v for k, v in metrics(yva, p).items()}})
    res = yva - p
    base.residual_quantiles = {
        "lower": float(np.quantile(res, cfg["interval"]["lower_quantile"])),
        "upper": float(np.quantile(res, cfg["interval"]["upper_quantile"])),
    }

    best = {"val_mae": np.inf}
    for name, params, est in candidate_grid(cols):
        t0 = time.time()
        est.fit(Xtr, ytr)
        p = est.predict(Xva)
        r = {"model": name, "params": params, "fit_seconds": round(time.time() - t0, 2),
             **{f"val_{k}": v for k, v in metrics(yva, p).items()}}
        results.append(r)
        print(f"{name:18s} {json.dumps(params):70s} MAE={r['val_mae']:.3f} RMSE={r['val_rmse']:.3f}")
        if r["val_mae"] < best["val_mae"]:
            best = {**r, "estimator": est, "val_pred": p}

    # bandingkan juga dengan baseline: bila baseline lebih baik, baseline yang dipakai
    base_mae = results[0]["val_mae"]
    use_baseline = base_mae <= best["val_mae"]
    if use_baseline:
        final, val_pred, best_name, best_params = base, base.predict(Xva), results[0]["model"], results[0]["params"]
    else:
        final, val_pred, best_name, best_params = best["estimator"], best["val_pred"], best["model"], best["params"]

    resid = yva - val_pred
    q_lo = float(np.quantile(resid, cfg["interval"]["lower_quantile"]))
    q_hi = float(np.quantile(resid, cfg["interval"]["upper_quantile"]))
    coverage_val = float(np.mean((yva >= val_pred + q_lo) & (yva <= val_pred + q_hi)))

    # ---- TEST: dijalankan SEKALI untuk model terpilih (dan baseline sbg pembanding)
    p_te = final.predict(Xte)
    test_metrics = metrics(yte, p_te)
    test_coverage = float(np.mean((yte >= p_te + q_lo) & (yte <= p_te + q_hi)))
    baseline_test = metrics(yte, base.predict(Xte))

    trained_at = datetime.now(timezone.utc)
    version = f"{MODEL_VERSION_PREFIX}-{trained_at:%Y%m%d%H%M%S}{'-synthetic' if is_synthetic else ''}"

    # nilai default antrean bila FS tidak mengirim queue_size: median per store & jam (train)
    q_default = tr.groupby(["store_id", "hour_local"])["queue_15m"].median()
    ratio = float(tr["queue_10m"].sum() / max(1, tr["queue_15m"].sum()))
    metadata = {
        "model_version": version,
        "trained_at": trained_at.isoformat(),
        "is_synthetic": is_synthetic,
        "synthetic_warning": (
            "Metrik dihitung terhadap label SINTETIS dari aturan di config; tidak mewakili "
            "akurasi dunia nyata. Model kemungkinan besar hanya mempelajari ulang aturan pembuatnya."
        ) if is_synthetic else None,
        "label_source": cfg["label"]["source"],
        "label_config": cfg["label"],
        "selected_model": {"name": best_name, "params": best_params},
        "feature_columns": cols,
        "macro_categories": macros,
        "unknown_macro": cfg["unknown_macro"],
        "busy_hours_local": busy,
        "quantity_caps": caps,
        "store_offsets_hours": offsets,
        "default_offset_hours": cfg["timezone"]["default_offset_hours"],
        "queue_default_15m": {f"{s}|{h}": float(v) for (s, h), v in q_default.items()},
        "queue_10_to_15_ratio": ratio,
        "interval": {"lower_residual": q_lo, "upper_residual": q_hi,
                     "quantiles": [cfg["interval"]["lower_quantile"], cfg["interval"]["upper_quantile"]],
                     "coverage_validation": round(coverage_val, 4), "coverage_test": round(test_coverage, 4)},
        "label_bounds": [cfg["label"]["min_minutes"], cfg["label"]["max_minutes"]],
        "split": {
            "train": [str(tr["ordered_at"].min()), str(tr["ordered_at"].max()), int(len(tr))],
            "validation": [str(va["ordered_at"].min()), str(va["ordered_at"].max()), int(len(va))],
            "test": [str(te["ordered_at"].min()), str(te["ordered_at"].max()), int(len(te))],
        },
        "validation_results": results,
        "test_metrics": test_metrics,
        "baseline_test_metrics": baseline_test,
        "item_match_rate_pct": macro_rep["match_rate_rows_pct"],
    }

    mdir = resolve(cfg["paths"]["models_dir"])
    mdir.mkdir(parents=True, exist_ok=True)
    joblib.dump(final, mdir / "model.joblib")
    base.save(mdir / "baseline.json")
    (mdir / "menu_mapping.json").write_text(json.dumps(mapping, indent=2, ensure_ascii=False))
    (mdir / "metadata.json").write_text(json.dumps(metadata, indent=2, ensure_ascii=False, default=str))
    write_report(metadata, resolve(cfg["paths"]["reports_dir"]) / "model_comparison.md")
    return metadata


def write_report(meta: dict, path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = ["# Perbandingan model (validasi)", ""]
    if meta["is_synthetic"]:
        lines += [f"> **PERINGATAN:** {meta['synthetic_warning']}", ""]
    lines += ["| Model | Parameter | MAE val (menit) | RMSE val (menit) | Waktu fit (s) |", "|---|---|---|---|---|"]
    for r in meta["validation_results"]:
        lines.append(f"| {r['model']} | `{json.dumps(r['params'])}` | {r['val_mae']:.3f} | {r['val_rmse']:.3f} | {r['fit_seconds']} |")
    sm = meta["selected_model"]
    lines += ["", f"**Model terpilih:** {sm['name']} `{json.dumps(sm['params'])}`", "",
              f"**Test (sekali):** MAE {meta['test_metrics']['mae']:.3f}, RMSE {meta['test_metrics']['rmse']:.3f} "
              f"(baseline di test: MAE {meta['baseline_test_metrics']['mae']:.3f}, RMSE {meta['baseline_test_metrics']['rmse']:.3f})",
              "", f"**Rentang:** residual kuantil {meta['interval']['quantiles']} = "
              f"[{meta['interval']['lower_residual']:.2f}, {meta['interval']['upper_residual']:.2f}] menit; "
              f"cakupan validasi {meta['interval']['coverage_validation']:.1%}, test {meta['interval']['coverage_test']:.1%}"]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    meta = run()
    print("terpilih:", meta["selected_model"], "test:", meta["test_metrics"], "versi:", meta["model_version"])
    # Model antrean untuk /predict-queue (artefak terpisah di models/queue/)
    from .train_queue import run as run_queue

    qmeta = run_queue()
    print("antrean:", qmeta["selected"], "test:", qmeta["test_metrics"], "versi:", qmeta["model_version"])
