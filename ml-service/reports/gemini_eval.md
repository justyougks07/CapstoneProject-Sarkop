# Evaluasi pesan generatif

- Sumber: **Gemini asli**
- Model Gemini: `gemini-3.5-flash-lite`
- Waktu evaluasi (UTC): 2026-12-20T03:03:42+00:00
- Model estimasi: `eta-20261218093915-synthetic` (label **sintetis**, menit belum mewakili dapur nyata)
- Seed skenario: 42

| Ukuran | Nilai |
|---|---|
| Permintaan pesan | 20 |
| Panggilan ke Gemini | 20 |
| Sumber `gemini` | 19 |
| Sumber `template` | 1 |
| Latensi p50 | 1379 ms |
| Latensi p95 | 1560 ms |
| Output ditolak validasi | 1 |
| Pesan unik | 19 dari 19 (rasio 1.0) |

Latensi dihitung dari 20 permintaan yang benar-benar memanggil Gemini. Keberagaman dihitung dari pesan Gemini yang lolos, setelah angka rentang disamakan.

## Alasan memakai template

| fallback_reason | Jumlah |
|---|---|
| `invalid_output` | 1 |

## Alasan output ditolak validasi

| Alasan | Jumlah |
|---|---|
| `terlalu_panjang` | 1 |

## Contoh pesan yang lolos

1. _antrean sepi, siang, camilan dan minuman_: Selamat siang! Pesanan camilan dan minuman Anda sedang kami siapkan dengan teliti, perkiraan selesainya sekitar 6-11 menit sejak dipesan.
2. _antrean sangat ramai, siang, camilan saja_: Suasana siang ini sangat padat, pesanan rokuba cokelat keju susu bakar Anda sedang diracik dengan teliti dan diperkirakan selesai sekitar 9-14 menit sejak dipesan.
3. _antrean sepi, malam, makanan berat dan minuman_: Selamat malam, pesanan makanan berat dan minuman Anda sedang kami siapkan di dapur. Perkiraan waktu pengerjaannya adalah sekitar 10-15 menit sejak dipesan.
4. _antrean ramai, sore, makanan berat dan minuman_: Selamat sore, suasana sore ini cukup ramai dan hangat. Pesanan indomie kuah rasa kaldu ayam single serta nutrisari cocopandan Anda kami perkirakan siap sekitar 11-16 menit sejak dipesan.
5. _antrean sangat ramai, pagi, camilan saja_: Selamat pagi! Rokuba bluberi susu pesanan Anda sedang kami proses di tengah padatnya pagi ini, dengan perkiraan pengerjaan sekitar 9-14 menit sejak dipesan.
