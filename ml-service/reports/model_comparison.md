# Perbandingan model (validasi)

> **PERINGATAN:** Metrik dihitung terhadap label SINTETIS dari aturan di config; tidak mewakili akurasi dunia nyata. Model kemungkinan besar hanya mempelajari ulang aturan pembuatnya.

| Model | Parameter | MAE val (menit) | RMSE val (menit) | Waktu fit (s) |
|---|---|---|---|---|
| baseline_median_macro_combo | `{"min_count": 5}` | 1.747 | 2.272 | 0.0 |
| ridge | `{"alpha": 0.1}` | 1.557 | 1.988 | 0.05 |
| ridge | `{"alpha": 1.0}` | 1.557 | 1.988 | 0.02 |
| ridge | `{"alpha": 10.0}` | 1.556 | 1.984 | 0.02 |
| ridge | `{"alpha": 100.0}` | 1.555 | 1.973 | 0.02 |
| random_forest | `{"n_estimators": 150, "max_depth": 6, "min_samples_leaf": 1}` | 1.255 | 1.570 | 0.71 |
| random_forest | `{"n_estimators": 150, "max_depth": 6, "min_samples_leaf": 10}` | 1.253 | 1.567 | 0.68 |
| random_forest | `{"n_estimators": 150, "max_depth": 12, "min_samples_leaf": 1}` | 1.257 | 1.572 | 1.1 |
| random_forest | `{"n_estimators": 150, "max_depth": 12, "min_samples_leaf": 10}` | 1.242 | 1.555 | 0.95 |
| random_forest | `{"n_estimators": 150, "max_depth": null, "min_samples_leaf": 1}` | 1.330 | 1.669 | 1.93 |
| random_forest | `{"n_estimators": 150, "max_depth": null, "min_samples_leaf": 10}` | 1.245 | 1.560 | 1.1 |
| gradient_boosting | `{"learning_rate": 0.05, "max_depth": 3, "max_iter": 300}` | 1.240 | 1.543 | 0.25 |
| gradient_boosting | `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}` | 1.229 | 1.532 | 0.24 |
| gradient_boosting | `{"learning_rate": 0.1, "max_depth": 3, "max_iter": 300}` | 1.239 | 1.544 | 0.11 |
| gradient_boosting | `{"learning_rate": 0.1, "max_depth": 6, "max_iter": 300}` | 1.230 | 1.534 | 0.11 |

**Model terpilih:** gradient_boosting `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}`

**Test (sekali):** MAE 1.190, RMSE 1.502 (baseline di test: MAE 1.943, RMSE 2.578)

**Rentang:** residual kuantil [0.1, 0.9] = [-1.91, 2.01] menit; cakupan validasi 80.0%, test 81.1%
