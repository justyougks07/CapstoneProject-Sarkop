# Model teks: intent chatbot owner dan sentimen ulasan

## Klasifikasi intent

Data: kalimat buatan, bukan pertanyaan owner asli. Jumlah per kelas (latih): belum_tersedia 81, di_luar_konteks 130, ide_paket 62, istilah 70, jam_ramai 64, metode_bayar 58, perbandingan_cabang 60, performa_menu 77, ringkasan_omzet 68, sapaan 66, tren_omzet 64.

| Konfigurasi | Macro-F1 validasi | Akurasi validasi |
|---|---|---|
| ComplementNB, tanpa augmentasi | 0.795 | 0.791 |
| ComplementNB, dengan augmentasi | 0.804 | 0.801 |
| LogisticRegression C=10 tanpa bobot, tanpa augmentasi | 0.848 | 0.839 |
| LogisticRegression C=10 tanpa bobot, dengan augmentasi | 0.846 | 0.838 |
| LogisticRegression C=10 berbobot kelas, tanpa augmentasi | 0.860 | 0.854 |
| LogisticRegression C=10 berbobot kelas, dengan augmentasi | 0.854 | 0.846 |
| LogisticRegression C=30 berbobot kelas, tanpa augmentasi | 0.861 | 0.854 |
| **LogisticRegression C=30 berbobot kelas, dengan augmentasi** | 0.865 | 0.858 |

**Data uji terpisah (n=92):** macro-F1 0.935, akurasi 0.935.

| Kelas | Precision | Recall | F1 | n |
|---|---|---|---|---|
| belum_tersedia | 1.000 | 0.750 | 0.857 | 8 |
| di_luar_konteks | 0.917 | 0.917 | 0.917 | 12 |
| ide_paket | 0.889 | 1.000 | 0.941 | 8 |
| istilah | 1.000 | 0.875 | 0.933 | 8 |
| jam_ramai | 0.875 | 0.875 | 0.875 | 8 |
| metode_bayar | 1.000 | 1.000 | 1.000 | 8 |
| perbandingan_cabang | 1.000 | 1.000 | 1.000 | 8 |
| performa_menu | 0.778 | 0.875 | 0.824 | 8 |
| ringkasan_omzet | 1.000 | 1.000 | 1.000 | 8 |
| sapaan | 0.889 | 1.000 | 0.941 | 8 |
| tren_omzet | 1.000 | 1.000 | 1.000 | 8 |

## Sentimen ulasan

Data: SmSA (IndoNLU), ulasan publik, bukan ulasan Sarkop. Jumlah per kelas (latih): positif 6406, netral 1145, negatif 3430.

| Konfigurasi | Macro-F1 validasi | Akurasi validasi |
|---|---|---|
| ComplementNB | 0.801 | 0.847 |
| **LogisticRegression tanpa bobot** | 0.851 | 0.882 |
| LogisticRegression berbobot kelas | 0.848 | 0.880 |

**Data uji terpisah (n=500):** macro-F1 0.751, akurasi 0.810.

| Kelas | Precision | Recall | F1 | n |
|---|---|---|---|---|
| negatif | 0.750 | 0.956 | 0.841 | 204 |
| netral | 0.804 | 0.420 | 0.552 | 88 |
| positif | 0.892 | 0.832 | 0.861 | 208 |
