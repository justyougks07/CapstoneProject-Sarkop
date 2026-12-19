# Kontrak Data & API Terpadu — Ekosistem UMKM Sarkop (Tim A26-CS080)

> **Status:** **FINAL / DISEPAKATI** (Versi `1.0.0`)  
> **Tanggal Finalisasi:** 20 Desember 2026  
> **Pihak Terkait:** AI Full-Stack (`main`), Data Science (`dashboard`), Next-Gen AI (`leo` / `ml-service`)  
> **Dokumen Terkait:**
> - Kebijakan RLS & Supabase: [`docs/staging-policies.md`](./staging-policies.md)
> - Kamus Data Analitik (DS): [`dashboard/docs/kamus_data.md`](https://github.com/justyougks07/CapstoneProject-Sarkop/blob/dashboard/docs/kamus_data.md)
> - Spesifikasi `ml-service` (Gen AI): [`leo/ml-service/docs/api-contract.md`](https://github.com/justyougks07/CapstoneProject-Sarkop/blob/leo/ml-service/docs/api-contract.md)

Dokumen ini menjadi acuan resmi format data bersama (Supabase PostgreSQL) serta kontrak REST API lintas learning path untuk **Kitchen Display System (KDS)**, **Customer Display**, **Dashboard Analitik**, dan **Layanan Gen AI (`ml-service`)**.

---

## 1. Kontrak Skema Data Bersama (Supabase Core — FS, DS, Gen AI)

Seluruh layanan membaca data transaksi POS Kasir Pintar dari proyek Supabase yang sama dengan aturan kunci identitas berikut:

| Aturan | Spesifikasi Disepakati |
| :--- | :--- |
| **Identitas Bill** | Kunci gabungan `(store_id, transaction_code)` — wajib menyertakan `store_id` karena `transaction_code` dapat berulang antar cabang. |
| **Identitas Item** | Kunci gabungan `(store_id, transaction_code, line_number)` — `line_number = 0` valid dan tidak boleh dianggap kosong. |
| **Kuantitas Bersih** | `net_quantity = max(0, quantity - returned_quantity)`. Item dengan `net_quantity <= 0` atau `status = 'cancelled'` dilewati. |
| **Zona Waktu** | Semua *timestamp* disimpan dalam ISO 8601 berzona waktu (UTC/offset). Konversi tampilan lokal mengikuti kolom `time_zone` pada tabel `public.stores`. |

### Tabel Bersama & Hak Akses
| Tabel | Peran Full-Stack (KDS / Customer Display) | Peran Data Science | Peran Gen AI (`ml-service`) |
| :--- | :--- | :--- | :--- |
| `public.stores` | `SELECT` — daftar cabang aktif & `time_zone` | `SELECT` — dimensi cabang | Referensi offset zona waktu per `store_id` |
| `public.pos_transactions` | `SELECT` — header bill (`receipt_number`, `business_date`, `occurred_at`, `customer_name`, `table_number`) | `SELECT` — agregasi omzet, AOV, rush hour | Sumber `ordered_at` & hitung `queue_size` |
| `public.pos_transaction_items` | `SELECT` + `UPDATE (status, done_at)` khusus akun checker (`authenticated`, dibatasi RLS) | `SELECT` — analisis menu, kategori, *market basket* | Sumber `item_name`, `quantity`, `done_at` (untuk pelatihan label asli) |
| `public.pos_item_status_events` | `SELECT` + `INSERT` event transisi per unit (`from_status`, `to_status`, `changed_at`) | `SELECT` (opsional) — analisis durasi tahap dapur | Sumber durasi riil per tahap bila tersedia |

### Matriks Transisi Status Item (`pos_transaction_items.status`)
- Tahap standar: `pending` (atau `ongoing`) → `preparing` → `cooking` → `ready` → `done`.
- Status bill **tidak disimpan di kolom tabel**, melainkan dihitung secara deterministik:
  - **`Dalam Proses`**: masih ada item aktif selain `done`, **atau** semua item aktif sudah `done` namun selisih `now - max(done_at)` masih `< 10 detik`.
  - **`Selesai`**: seluruh item aktif berstatus `done` dan `now - max(done_at) >= 10 detik`.

---

## 2. Kontrak REST API — Layanan Gen AI (`ml-service`, FastAPI)

- **Format:** `application/json; charset=utf-8`, waktu wajib ISO 8601 dengan zona waktu.
- **Dokumentasi OpenAPI / Swagger:** `GET /docs` dan `GET /openapi.json`.
- **Autentikasi:** Jika `SERVICE_API_KEY` diaktifkan pada server, endpoint `/predict`, `/chat`, dan `/sentiment` wajib menyertakan header `X-API-Key` dari sisi server/backend (*dilarang* mengekspos `SERVICE_API_KEY` ke variabel `VITE_*` di browser). Endpoint `/health`, `/model-info`, dan `/docs` bersifat terbuka.
- **Penanda Data Sintetis:** Selama model dilatih memakai label durasi sintetis, respons menyertakan `is_synthetic: true`.

### 2.1. `POST /predict` (Estimasi Waktu Pesanan)
**Request Body:**
```json
{
  "store_id": "f5fc6b5f-6ecf-4f2b-9258-df4ec23dd07e",
  "ordered_at": "2026-12-14T12:30:00Z",
  "items": [
    { "item_name": "Nasi Beef Shortplate", "quantity": 2 },
    { "item_name": "Earl Grey (Dilmah)", "quantity": 1 }
  ],
  "queue_size": 4,
  "include_message": true
}
```

| Field | Tipe | Wajib | Aturan |
| :--- | :--- | :-: | :--- |
| `store_id` | `string` | Ya | 1–64 karakter, sesuai `store_id` pada Supabase Core. |
| `ordered_at` | `string` | Ya | ISO 8601 berzona waktu dari `pos_transactions.occurred_at`. |
| `items` | `array` | Ya | 1–100 elemen (`item_name`: 1–200 karakter, `quantity`: `> 0` & `<= 100` memakai *net quantity*). |
| `queue_size` | `integer` | Tidak | `0–500`, jumlah bill lain pada `store_id` yang sama dalam 15 menit sebelum `ordered_at`. |
| `include_message` | `boolean` | Tidak | Default `false`. Bila `true`, menyertakan pesan pelanggan (Gemini + *fallback template*). |

**Response `200 OK`:**
```json
{
  "estimate_minutes": 12,
  "range_min": 10,
  "range_max": 14,
  "method": "model",
  "model_version": "eta-20261215055918-synthetic",
  "is_synthetic": true,
  "warnings": [],
  "customer_message": {
    "text": "Terima kasih sudah menunggu! Pesanan Anda diperkirakan siap sekitar 10-14 menit sejak dipesan.",
    "source": "template",
    "fallback_reason": "not_configured"
  }
}
```

### 2.2. Endpoint Pendukung `ml-service`
| Endpoint | Fungsi | Catatan Respons |
| :--- | :--- | :--- |
| `GET /health` | Pemeriksaan kesehatan layanan | Selalu `200 OK` dengan `status`: `ok` \| `degraded` \| `unavailable`. |
| `GET /model-info` | Metadata & metrik model aktif | `200 OK` (versi, MAE/RMSE, fitur, `is_synthetic`); `503 MODEL_UNAVAILABLE` bila artefak kosong. |
| `POST /chat` | Chatbot intent + RAG (`{"message": "..."}`, 1–500 karakter) | Mengembalikan `reply`, `intent`, `confidence`, `action`, `source`, `references`, `forwarded`. |
| `POST /sentiment` | Klasifikasi sentimen ulasan (`{"text": "..."}`, 1–2000 karakter) | Mengembalikan `label` (`positif`/`netral`/`negatif`), `confidence`, dan `scores`. |

### 2.3. Format Error Standar (`ml-service`)
```json
{
  "error": {
    "code": "INVALID_INPUT",
    "message": "Input tidak valid.",
    "details": [{ "field": "items.0.quantity", "issue": "Input should be greater than 0" }]
  }
}
```
| HTTP | `code` | Kondisi |
| :-: | :--- | :--- |
| `401` | `UNAUTHORIZED` | Header `X-API-Key` tidak ada atau tidak cocok (saat `SERVICE_API_KEY` aktif). |
| `404` | `NOT_FOUND` | Endpoint tidak ditemukan. |
| `405` | `METHOD_NOT_ALLOWED` | Metode HTTP tidak diizinkan. |
| `422` | `INVALID_INPUT` | Payload tidak valid, field wajib kosong, `ordered_at` tanpa zona waktu, atau `quantity <= 0`. |
| `503` | `MODEL_UNAVAILABLE` | Model utama dan *fallback* tidak tersedia. |
| `500` | `INTERNAL_ERROR` | Kesalahan internal server (tanpa mengekspos *stack trace*). |

### 2.4. Keputusan Final Kesepakatan Full-Stack ↔ Gen AI (Menutup 5 Poin Draft)
1. **Perhitungan `queue_size`:** Dihitung oleh pihak **Full-Stack** dari daftar `pos_transactions` yang sudah dimuat (jumlah bill lain pada `store_id` yang sama yang masuk dalam rentang 15 menit sebelum `ordered_at`).
2. **Pemanggilan & Keamanan `/predict`:** Saat layanan aktif secara online dan memerlukan `SERVICE_API_KEY`, panggilan `/predict` wajib melalui *server/backend proxy* (bukan langsung mengekspos API key di browser); `CORS_ALLOW_ORIGINS` dikonfigurasi hanya untuk domain produksi aplikasi dan `localhost` pengembangan.
3. **Frekuensi Pemanggilan `/predict`:** Dipanggil **1 kali per bill** saat bill pertama kali masuk (*cached* berdasarkan kunci `(store_id, transaction_code)`), tidak di-polling berulang setiap detik.
4. **Penanganan `warnings`:** Array `warnings` hanya digunakan untuk *logging/debugging* internal pengembang dan **tidak ditampilkan** pada layar pelanggan.
5. **Ruang Lingkup `/chat` dan `/sentiment`:** Tidak ditempatkan pada layar operasional dapur KDS maupun Customer Display agar tampilan dapur tetap fokus; fitur percakapan/asisten AI digunakan pada **Dashboard Analitik / kanal eksternal (Telegram)**.

---

## 3. Kontrak REST API — Layanan Analitik Bisnis (Data Science, FastAPI)

Layanan *read-only* pada branch `dashboard` (`api/main.py`, siap deploy via `render.yaml`) yang menyajikan agregat data POS bersih tanpa mengekspos kredensial Supabase secara langsung.

- **Parameter Filter Umum (opsional):** `store` (nama cabang), `start` (`YYYY-MM-DD`), `end` (`YYYY-MM-DD`).

| Method & Endpoint | Fungsi |
| :--- | :--- |
| `GET /health` | Status kesehatan layanan API analitik. |
| `GET /meta` | Waktu pembaruan terakhir & cakupan tanggal dataset. |
| `GET /kpi` | Ringkasan omzet kotor, jumlah transaksi, total porsi, dan AOV. |
| `GET /rush-hour` | Distribusi beban pesanan per jam pada 5 shift operasional. |
| `GET /daily-sales` | Tren omzet harian / mingguan. |
| `GET /stores` | Perbandingan performa 2 cabang & hari tersibuk. |
| `GET /top-menu` | Daftar menu paling laris dan paling jarang laku. |
| `GET /menu-pairs` | Pasangan menu yang sering dibeli bersamaan (`limit`: 1–100, default 10). |
| `GET /payments` | Distribusi metode pembayaran. |
| `POST /snapshot` | *(Internal)* Menerima pembaruan snapshot dari Dashboard Streamlit menggunakan header `X-Push-Token`. |
