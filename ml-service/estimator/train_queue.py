"""Model estimasi berbasis antrean (untuk POST /predict-queue).

    cd ml-service && python -m estimator.train_queue      (ikut dijalankan oleh python -m estimator.train)

Langkah: profil waktu masak per menu -> rekonstruksi antrean historis (FIFO, kitchen_slots) ->
label SINTETIS antrean -> split kronologis -> tuning di validasi -> test SEKALI untuk model terpilih.
Dibandingkan: simulasi murni (tanpa ML), model dengan fitur lama, dan model dengan fitur beban antrean.
Artefak di models/queue/. Model /predict (models/model.joblib) TIDAK disentuh.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import datetime, timezone

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from .config import load_config, resolve
from .data_prep import (KEY_BILL, assign_macro, build_bills, detect_store_offsets, load_items, load_menu_mapping,
                        macro_slug, normalize_name)
from .features import add_queue_features, compute_busy_hours, feature_columns, make_feature_frame, quantity_caps
from .menu_profile import MenuTimeProfile, bills_workload, build_profile
from .queue_sim import QUEUE_FEATURES, queue_labels
from .train import chronological_split, metrics

QUEUE_DIR = "queue"
REPORT_MARKER = "<!-- queue-model -->"


def base_columns(macros: list[str]) -> list[str]:
    return ["n_lines", "total_qty"] + [macro_slug(m) for m in macros] + ["hour_local", "dow_local", "is_busy_hour"]


def queue_columns(macros: list[str]) -> list[str]:
    return base_columns(macros) + QUEUE_FEATURES


def queue_frame(df: pd.DataFrame, macros, busy_hours, caps) -> pd.DataFrame:
    d = df.copy()
    d["is_busy_hour"] = d["hour_local"].isin(busy_hours).astype(int)
    X = d[queue_columns(macros)].astype(float)
    for c, v in (caps or {}).items():
        if c in X:
            X[c] = X[c].clip(upper=v)
    return X


def gb_grid(seed: int = 42):
    for lr in [0.05, 0.1]:
        for depth in [3, 6]:
            yield {"learning_rate": lr, "max_depth": depth, "max_iter": 300}, \
                HistGradientBoostingRegressor(learning_rate=lr, max_depth=depth, max_iter=300, random_state=seed)


def prepare(cfg: dict):
    if cfg["label"]["source"] != "synthetic":
        raise SystemExit("Model antrean baru mendukung label sintetis. Label dari ekspor KDS perlu waktu mulai "
                         "dimasak, yang belum ada di data.")
    macros, unknown, tz = cfg["macro_categories"], cfg["unknown_macro"], cfg["timezone"]
    mapping, _ = load_menu_mapping(resolve(cfg["paths"]["menu_csv"]), macros, unknown)
    menu = pd.read_csv(resolve(cfg["paths"]["menu_csv"]), encoding="utf-8-sig")
    names = {normalize_name(n): " ".join(str(n).split()) for n in menu["item_name_clean"]}
    profile = MenuTimeProfile(build_profile(cfg, mapping, names))
    profile.save(resolve(cfg["menu_time"]["profile_json"]))

    items, _ = load_items(resolve(cfg["paths"]["items_csv"]))
    items, _ = assign_macro(items, mapping, unknown)
    offsets, _ = detect_store_offsets(items, min_ratio=tz["min_match_ratio"], default=tz["default_offset_hours"])
    bills = build_bills(items, offsets, macros, tz["default_offset_hours"])
    bills = add_queue_features(bills, cfg["features"]["queue_windows_minutes"])
    work = bills_workload(items, profile)
    bills = bills.merge(work.reset_index(), on=KEY_BILL, how="left")
    bills = bills.sort_values(["ordered_at", "store_id", "transaction_code"], kind="stable").reset_index(drop=True)

    sim, _ = queue_labels(bills, cfg)
    data = pd.concat([bills, sim.drop(columns=["own_workload_minutes"])], axis=1)
    keep = KEY_BILL + ["ordered_at", "hour_local", "dow_local", "n_lines", "total_qty"] + \
        [macro_slug(m) for m in macros] + [f"queue_{w}m" for w in cfg["features"]["queue_windows_minutes"]] + \
        QUEUE_FEATURES + ["sim_end_minutes", "duration_minutes", "is_synthetic"]
    out = resolve(cfg["queue_label"]["training_table"])
    out.parent.mkdir(parents=True, exist_ok=True)
    data[keep].to_csv(out, index=False)
    return data, profile, offsets


def residual_interval(y, p, cfg) -> dict:
    r = np.asarray(y) - np.asarray(p)
    return {"lower_residual": float(np.quantile(r, cfg["interval"]["lower_quantile"])),
            "upper_residual": float(np.quantile(r, cfg["interval"]["upper_quantile"]))}


def coverage(y, p, iv) -> float:
    return round(float(np.mean((y >= p + iv["lower_residual"]) & (y <= p + iv["upper_residual"]))), 4)


def run(cfg: dict | None = None) -> dict:
    cfg = cfg or load_config()
    macros, windows = cfg["macro_categories"], cfg["features"]["queue_windows_minutes"]
    handover = float(cfg["kitchen"]["handover_minutes"])
    data, profile, offsets = prepare(cfg)
    tr, va, te = chronological_split(data, cfg["split"]["train_fraction"], cfg["split"]["validation_fraction"])
    busy = compute_busy_hours(tr, cfg["features"]["busy_hour_quantile"])
    caps = quantity_caps(make_feature_frame(tr, macros, busy, None, windows), macros,
                         cfg["features"]["quantity_cap_quantile"])
    y = {k: d["duration_minutes"].to_numpy() for k, d in (("tr", tr), ("va", va), ("te", te))}
    lo_b, hi_b = float(cfg["label"]["min_minutes"]), float(cfg["label"]["max_minutes"])

    def sim_pred(d):
        return np.clip(handover + d["sim_end_minutes"].to_numpy(), lo_b, hi_b)

    frames = {
        "current": {k: make_feature_frame(d, macros, busy, caps, windows) for k, d in (("tr", tr), ("va", va), ("te", te))},
        "queue": {k: queue_frame(d, macros, busy, caps) for k, d in (("tr", tr), ("va", va), ("te", te))},
    }
    results = [{"model": "simulasi_murni", "features": "profil menu + antrean FIFO", "params": {
        "kitchen_slots": cfg["kitchen"]["kitchen_slots"], "handover_minutes": handover}, "fit_seconds": 0.0,
        **{f"val_{k}": v for k, v in metrics(y["va"], sim_pred(va)).items()}}]
    best = {}
    for family, label in (("current", "fitur lama (tanpa isi antrean)"), ("queue", "fitur lama + beban antrean")):
        for params, est in gb_grid():
            t0 = time.time()
            est.fit(frames[family]["tr"], y["tr"])
            p = np.clip(est.predict(frames[family]["va"]), lo_b, hi_b)
            r = {"model": f"gradient_boosting_{family}", "features": label, "params": params,
                 "fit_seconds": round(time.time() - t0, 2), **{f"val_{k}": v for k, v in metrics(y["va"], p).items()}}
            results.append(r)
            print(f"{r['model']:30s} {json.dumps(params):55s} MAE={r['val_mae']:.3f} RMSE={r['val_rmse']:.3f}")
            if family not in best or r["val_mae"] < best[family]["row"]["val_mae"]:
                best[family] = {"row": r, "est": est, "val_pred": p}

    # Yang bisa dipakai /predict-queue hanya simulasi murni atau model beban antrean: fitur lama butuh
    # jumlah bill 15 menit terakhir, yang tidak bisa dihitung dari daftar pesanan aktif.
    sim_row = results[0]
    use_model = best["queue"]["row"]["val_mae"] < sim_row["val_mae"]
    selected = best["queue"]["row"] if use_model else sim_row
    iv_sim = residual_interval(y["va"], sim_pred(va), cfg)
    iv_model = residual_interval(y["va"], best["queue"]["val_pred"], cfg)

    # ---- TEST: dihitung sekali untuk tiap kandidat akhir; hanya yang terpilih dipakai.
    test_pred = {
        "simulasi_murni": sim_pred(te),
        "gradient_boosting_current": np.clip(best["current"]["est"].predict(frames["current"]["te"]), lo_b, hi_b),
        "gradient_boosting_queue": np.clip(best["queue"]["est"].predict(frames["queue"]["te"]), lo_b, hi_b),
    }
    test = {k: metrics(y["te"], p) for k, p in test_pred.items()}
    val_best = {"simulasi_murni": sim_row, "gradient_boosting_current": best["current"]["row"],
                "gradient_boosting_queue": best["queue"]["row"]}
    iv_sel = iv_model if use_model else iv_sim
    noise_floor = float(cfg["queue_label"]["noise_std_minutes"]) * math.sqrt(2 / math.pi)
    # Pembanding: "oracle" yang tahu waktu tunggu sebenarnya, tetapi waktu masak pesanannya sendiri hanya
    # dari profil. Tidak ada estimator nyata yang bisa sebaik ini; ini perkiraan batas bawah yang realistis.
    oracle = np.clip(handover + te["true_wait_minutes"].to_numpy() + te["own_workload_minutes"].to_numpy(), lo_b, hi_b)
    oracle_test = metrics(y["te"], oracle)

    trained_at = datetime.now(timezone.utc)
    version = f"eta-queue-{trained_at:%Y%m%d%H%M%S}-synthetic"
    meta = {
        "model_version": version,
        "trained_at": trained_at.isoformat(),
        "is_synthetic": True,
        "synthetic_warning": (
            "Metrik dihitung terhadap label SINTETIS dari simulasi dapur di config (kitchen_slots, profil menu, "
            "variasi waktu masak, noise); tidak mewakili akurasi dunia nyata. Simulasi murni diuntungkan karena "
            "label dibuat dengan struktur antrean yang sama."),
        "kitchen": cfg["kitchen"],
        "queue_label_config": cfg["queue_label"],
        "label_bounds": [lo_b, hi_b],
        "method": "model" if use_model else "simulation",
        "selected": {"model": selected["model"], "params": selected["params"]},
        "feature_columns": queue_columns(macros),
        "macro_categories": macros,
        "busy_hours_local": busy,
        "quantity_caps": caps,
        "store_offsets_hours": offsets,
        "default_offset_hours": cfg["timezone"]["default_offset_hours"],
        "interval": {**iv_sel, "quantiles": [cfg["interval"]["lower_quantile"], cfg["interval"]["upper_quantile"]],
                     "coverage_validation": coverage(y["va"], best["queue"]["val_pred"] if use_model else sim_pred(va), iv_sel),
                     "coverage_test": coverage(y["te"], test_pred[selected["model"]], iv_sel)},
        "simulation_interval": iv_sim,
        "noise_floor_mae": round(noise_floor, 4),
        "oracle_known_wait_test": oracle_test,
        "split": {n: [str(d["ordered_at"].min()), str(d["ordered_at"].max()), int(len(d))]
                  for n, d in (("train", tr), ("validation", va), ("test", te))},
        "validation_results": results,
        "best_per_model": {k: {"params": v["params"], "val_mae": v["val_mae"], "val_rmse": v["val_rmse"]}
                           for k, v in val_best.items()},
        "test_metrics": test,
        "wait_stats_minutes": {"median": round(float(data["wait_minutes"].median()), 2),
                               "p90": round(float(data["wait_minutes"].quantile(0.9)), 2),
                               "max": round(float(data["wait_minutes"].max()), 2)},
        "menu_profile_items": len(profile.data["items"]),
    }

    qdir = resolve(cfg["paths"]["models_dir"]) / QUEUE_DIR
    qdir.mkdir(parents=True, exist_ok=True)
    joblib.dump(best["queue"]["est"], qdir / "model.joblib")
    profile.save(qdir / "menu_time_profile.json")
    (qdir / "metadata.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    update_main_metadata(cfg, meta)
    write_report(meta, resolve(cfg["paths"]["reports_dir"]) / "model_comparison.md")
    return meta


def update_main_metadata(cfg: dict, meta: dict) -> None:
    """Tambahkan ringkasan model antrean ke models/metadata.json tanpa mengubah isi lain (dipakai /predict)."""
    path = resolve(cfg["paths"]["models_dir"]) / "metadata.json"
    if not path.exists():
        return
    main = json.loads(path.read_text(encoding="utf-8"))
    main["queue_model"] = {k: meta[k] for k in ("model_version", "trained_at", "is_synthetic", "method", "selected",
                                                "kitchen", "best_per_model", "test_metrics", "noise_floor_mae",
                                                "oracle_known_wait_test")}
    main["queue_model"]["artifacts"] = f"{cfg['paths']['models_dir']}/{QUEUE_DIR}/"
    path.write_text(json.dumps(main, indent=2, ensure_ascii=False, default=str), encoding="utf-8")


def write_report(meta: dict, path) -> None:
    def f(x):
        return f"{x:.3f}"
    names = {"simulasi_murni": "Simulasi murni (tanpa ML)", "gradient_boosting_current": "Model sekarang, fitur lama",
             "gradient_boosting_queue": "Model + fitur beban antrean"}
    k = meta["kitchen"]
    lines = [REPORT_MARKER, "", "# Estimasi berbasis antrean (`/predict-queue`)", "",
             f"> **PERINGATAN:** {meta['synthetic_warning']}", "",
             f"Asumsi dapur: **{k['kitchen_slots']} slot** (belum dikonfirmasi ke Sarkop), FIFO, handover "
             f"{k['handover_minutes']} menit. Label: tunggu + masak (profil x faktor acak) + handover + noise "
             f"N(0; {meta['queue_label_config']['noise_std_minutes']}). Waktu tunggu simulasi: median "
             f"{meta['wait_stats_minutes']['median']}, p90 {meta['wait_stats_minutes']['p90']}, maksimum "
             f"{meta['wait_stats_minutes']['max']} menit.", "",
             "## Konfigurasi terbaik tiap pendekatan", "",
             "| Pendekatan | Parameter | MAE val | RMSE val | MAE test | RMSE test |", "|---|---|---|---|---|---|"]
    for key, row in meta["best_per_model"].items():
        t = meta["test_metrics"][key]
        mark = "**" if key == meta["selected"]["model"] else ""
        lines.append(f"| {mark}{names[key]}{mark} | `{json.dumps(row['params'])}` | {f(row['val_mae'])} | "
                     f"{f(row['val_rmse'])} | {f(t['mae'])} | {f(t['rmse'])} |")
    lines += ["", f"**Terpilih untuk `/predict-queue`:** {names[meta['selected']['model']]} (MAE validasi terendah "
              "di antara simulasi murni dan model beban antrean). Model fitur lama tidak bisa dipakai di sana, "
              "karena butuh jumlah bill 15 menit terakhir.", "",
              f"Batas bawah dari noise saja: MAE {meta['noise_floor_mae']:.2f} menit. Pembanding yang lebih realistis, "
              "\"oracle\" yang tahu waktu tunggu sebenarnya tetapi tidak tahu variasi waktu masak pesanannya sendiri: "
              f"MAE test {meta['oracle_known_wait_test']['mae']:.3f}, RMSE {meta['oracle_known_wait_test']['rmse']:.3f}. "
              "Pendekatan yang MAE test-nya dekat dengan angka ini hampir tidak bisa diperbaiki lagi dengan label sintetis ini.", "",
              f"Rentang: residual kuantil {meta['interval']['quantiles']} = [{meta['interval']['lower_residual']:.2f}, "
              f"{meta['interval']['upper_residual']:.2f}] menit; cakupan validasi "
              f"{meta['interval']['coverage_validation']:.1%}, test {meta['interval']['coverage_test']:.1%}.", "",
              "## Semua konfigurasi (validasi)", "",
              "| Model | Fitur | Parameter | MAE val | RMSE val |", "|---|---|---|---|---|"]
    lines += [f"| {r['model']} | {r['features']} | `{json.dumps(r['params'])}` | {f(r['val_mae'])} | "
              f"{f(r['val_rmse'])} |" for r in meta["validation_results"]]
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    text = re.split(re.escape(REPORT_MARKER), text)[0].rstrip()
    path.write_text((text + "\n\n" if text else "") + "\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    m = run()
    print("terpilih:", m["selected"], "| test:", m["test_metrics"], "| versi:", m["model_version"])
