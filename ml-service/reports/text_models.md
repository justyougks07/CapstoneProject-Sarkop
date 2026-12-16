# Model teks: intent chatbot dan sentimen ulasan

## Klasifikasi intent

Data: kalimat buatan, bukan chat pelanggan asli. Jumlah per kelas (latih): di_luar_konteks 130, info_usaha 91, keluhan 90, pemesanan 90, sapaan 76, status_pesanan 82, tanya_produk 95.

| Konfigurasi | Macro-F1 validasi | Akurasi validasi |
|---|---|---|
| ComplementNB, tanpa augmentasi | 0.798 | 0.797 |
| ComplementNB, dengan augmentasi | 0.797 | 0.795 |
| LogisticRegression C=3, tanpa augmentasi | 0.839 | 0.838 |
| LogisticRegression C=3, dengan augmentasi | 0.835 | 0.833 |
| **LogisticRegression C=30, tanpa augmentasi** | 0.848 | 0.847 |
| LogisticRegression C=30, dengan augmentasi | 0.839 | 0.836 |

**Data uji terpisah (n=84):** macro-F1 0.952, akurasi 0.952.

| Kelas | Precision | Recall | F1 | n |
|---|---|---|---|---|
| di_luar_konteks | 0.917 | 0.917 | 0.917 | 12 |
| info_usaha | 1.000 | 1.000 | 1.000 | 12 |
| keluhan | 0.909 | 0.833 | 0.870 | 12 |
| pemesanan | 1.000 | 0.917 | 0.957 | 12 |
| sapaan | 0.923 | 1.000 | 0.960 | 12 |
| status_pesanan | 0.923 | 1.000 | 0.960 | 12 |
| tanya_produk | 1.000 | 1.000 | 1.000 | 12 |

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
