# Perbandingan model (validasi)

> **PERINGATAN:** Metrik dihitung terhadap label SINTETIS dari aturan di config; tidak mewakili akurasi dunia nyata. Model kemungkinan besar hanya mempelajari ulang aturan pembuatnya.

| Model | Parameter | MAE val (menit) | RMSE val (menit) | Waktu fit (s) |
|---|---|---|---|---|
| baseline_median_macro_combo | `{"min_count": 5}` | 1.747 | 2.272 | 0.0 |
| ridge | `{"alpha": 0.1}` | 1.557 | 1.988 | 0.24 |
| ridge | `{"alpha": 1.0}` | 1.557 | 1.988 | 0.02 |
| ridge | `{"alpha": 10.0}` | 1.556 | 1.984 | 0.02 |
| ridge | `{"alpha": 100.0}` | 1.555 | 1.973 | 0.02 |
| random_forest | `{"n_estimators": 150, "max_depth": 6, "min_samples_leaf": 1}` | 1.255 | 1.570 | 0.88 |
| random_forest | `{"n_estimators": 150, "max_depth": 6, "min_samples_leaf": 10}` | 1.253 | 1.567 | 0.92 |
| random_forest | `{"n_estimators": 150, "max_depth": 12, "min_samples_leaf": 1}` | 1.257 | 1.572 | 1.64 |
| random_forest | `{"n_estimators": 150, "max_depth": 12, "min_samples_leaf": 10}` | 1.242 | 1.555 | 1.37 |
| random_forest | `{"n_estimators": 150, "max_depth": null, "min_samples_leaf": 1}` | 1.330 | 1.669 | 2.39 |
| random_forest | `{"n_estimators": 150, "max_depth": null, "min_samples_leaf": 10}` | 1.245 | 1.560 | 1.39 |
| gradient_boosting | `{"learning_rate": 0.05, "max_depth": 3, "max_iter": 300}` | 1.240 | 1.543 | 0.16 |
| gradient_boosting | `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}` | 1.229 | 1.532 | 0.17 |
| gradient_boosting | `{"learning_rate": 0.1, "max_depth": 3, "max_iter": 300}` | 1.239 | 1.544 | 0.08 |
| gradient_boosting | `{"learning_rate": 0.1, "max_depth": 6, "max_iter": 300}` | 1.230 | 1.534 | 0.1 |

**Model terpilih:** gradient_boosting `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}`

**Test (sekali):** MAE 1.190, RMSE 1.502 (baseline di test: MAE 1.943, RMSE 2.578)

**Rentang:** residual kuantil [0.1, 0.9] = [-1.91, 2.01] menit; cakupan validasi 80.0%, test 81.1%

<!-- queue-model -->

# Estimasi berbasis antrean (`/predict-queue`)

> **PERINGATAN:** Metrik dihitung terhadap label SINTETIS dari simulasi dapur di config (kitchen_slots, profil menu, variasi waktu masak, noise); tidak mewakili akurasi dunia nyata. Simulasi murni diuntungkan karena label dibuat dengan struktur antrean yang sama.

Asumsi dapur: **5 slot** (belum dikonfirmasi ke Sarkop), FIFO, handover 2 menit. Label: tunggu + masak (profil x faktor acak) + handover + noise N(0; 1.0). Waktu tunggu simulasi: median 0.0, p90 0.93, maksimum 24.34 menit.

## Konfigurasi terbaik tiap pendekatan

| Pendekatan | Parameter | MAE val | RMSE val | MAE test | RMSE test |
|---|---|---|---|---|---|
| Simulasi murni (tanpa ML) | `{"kitchen_slots": 5, "handover_minutes": 2.0}` | 1.636 | 2.111 | 1.666 | 2.149 |
| Model sekarang, fitur lama | `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}` | 1.702 | 2.230 | 1.958 | 2.701 |
| **Model + fitur beban antrean** | `{"learning_rate": 0.05, "max_depth": 3, "max_iter": 300}` | 1.630 | 2.108 | 1.717 | 2.271 |

**Terpilih untuk `/predict-queue`:** Model + fitur beban antrean (MAE validasi terendah di antara simulasi murni dan model beban antrean). Model fitur lama tidak bisa dipakai di sana, karena butuh jumlah bill 15 menit terakhir.

Batas bawah dari noise saja: MAE 0.80 menit. Pembanding yang lebih realistis, "oracle" yang tahu waktu tunggu sebenarnya tetapi tidak tahu variasi waktu masak pesanannya sendiri: MAE test 1.592, RMSE 2.058. Pendekatan yang MAE test-nya dekat dengan angka ini hampir tidak bisa diperbaiki lagi dengan label sintetis ini.

Rentang: residual kuantil [0.1, 0.9] = [-2.43, 2.82] menit; cakupan validasi 80.0%, test 78.2%.

## Semua konfigurasi (validasi)

| Model | Fitur | Parameter | MAE val | RMSE val |
|---|---|---|---|---|
| simulasi_murni | profil menu + antrean FIFO | `{"kitchen_slots": 5, "handover_minutes": 2.0}` | 1.636 | 2.111 |
| gradient_boosting_current | fitur lama (tanpa isi antrean) | `{"learning_rate": 0.05, "max_depth": 3, "max_iter": 300}` | 1.708 | 2.237 |
| gradient_boosting_current | fitur lama (tanpa isi antrean) | `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}` | 1.702 | 2.230 |
| gradient_boosting_current | fitur lama (tanpa isi antrean) | `{"learning_rate": 0.1, "max_depth": 3, "max_iter": 300}` | 1.709 | 2.236 |
| gradient_boosting_current | fitur lama (tanpa isi antrean) | `{"learning_rate": 0.1, "max_depth": 6, "max_iter": 300}` | 1.705 | 2.233 |
| gradient_boosting_queue | fitur lama + beban antrean | `{"learning_rate": 0.05, "max_depth": 3, "max_iter": 300}` | 1.630 | 2.108 |
| gradient_boosting_queue | fitur lama + beban antrean | `{"learning_rate": 0.05, "max_depth": 6, "max_iter": 300}` | 1.633 | 2.108 |
| gradient_boosting_queue | fitur lama + beban antrean | `{"learning_rate": 0.1, "max_depth": 3, "max_iter": 300}` | 1.631 | 2.109 |
| gradient_boosting_queue | fitur lama + beban antrean | `{"learning_rate": 0.1, "max_depth": 6, "max_iter": 300}` | 1.636 | 2.112 |
